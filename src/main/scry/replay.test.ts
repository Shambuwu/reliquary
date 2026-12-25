import { replayRecordedSeats, type ReplayHost } from '../headless/multiplayerReplay'
import assert from 'node:assert/strict';
import { readCombatReplay } from './readers';
import { CombatReplayAccumulator } from './combatReplayAccumulator';
import type { GodotContext } from './godot';

class FakeArray<T> {
  constructor(public values: T[]) {}
  get length(): number { return this.values.length; }
  at(index: number): T | undefined { return this.values[index]; }
}

class FakeObject {
  constructor(
    private readonly properties: Record<string, unknown> = {},
    private readonly fields: Record<string, unknown> = {},
    private readonly className = 'FakeObject',
    private readonly address: string = className
  ) {}

  get(key: string): unknown {
    if (Object.prototype.hasOwnProperty.call(this.properties, key)) {
      return this.properties[key];
    }
    return this.getFieldValue(key);
  }

  getFieldValue(key: string): unknown {
    if (Object.prototype.hasOwnProperty.call(this.fields, key)) {
      return this.fields[key];
    }
    throw new Error('No such field: ' + key);
  }

  getClassName(): string { return this.className; }
  getBaseAddress(): string { return this.address; }
}

class FakeList extends FakeObject {
  constructor(private values: unknown[], private revision = 1) {
    super({}, {}, 'System.Collections.Generic.List', 'list');
  }

  override get(key: string): unknown {
    if (key === '_size') return this.values.length;
    if (key === '_version') return this.revision;
    if (key === '_items') return new FakeArray(this.values);
    return super.get(key);
  }

  append(value: unknown): void {
    this.values.push(value);
    this.revision++;
  }

  replace(index: number, value: unknown): void {
    this.values[index] = value;
    this.revision++;
  }

  bumpRevision(): void { this.revision++; }
}

function modelId(entry: string): FakeObject {
  return new FakeObject({ Entry: entry }, {}, 'ModelId');
}

function netCard(index: number): FakeObject {
  return new FakeObject({ CombatCardIndex: index }, {}, 'NetCombatCard');
}

function netAction(type: string, fields: Record<string, unknown>): FakeObject {
  return new FakeObject({}, fields, type);
}

function gameActionEvent(action: FakeObject, playerId = 123): FakeObject {
  return new FakeObject({}, { eventType: 1, playerId, action }, 'CombatReplayEvent');
}

function hookEvent(hookId: number, gameActionType: number): FakeObject {
  return new FakeObject({}, {
    eventType: 2,
    playerId: 123,
    hookId,
    gameActionType
  }, 'CombatReplayEvent');
}

function resumeEvent(actionId: number): FakeObject {
  return new FakeObject({}, {
    eventType: 3,
    actionId
  }, 'CombatReplayEvent');
}

function choiceEvent(choiceId: number, indexes: number[], combatCardIndexes: number[]): FakeObject {
  return new FakeObject({}, {
    eventType: 4,
    playerId: 123,
    choiceId,
    playerChoiceResult: new FakeObject({}, {
      type: 6,
      indexes: new FakeList(indexes),
      combatCards: new FakeList(combatCardIndexes.map(netCard))
    }, 'NetPlayerChoiceResult')
  }, 'CombatReplayEvent');
}

function makeReplay(address: string, events: FakeList, players = ['123']): FakeObject {
  return new FakeObject({}, {
    _replay: new FakeObject({}, {
      version: 'v0.113.1',
      gitCommit: 'd09d48e5',
      modelIdHash: 123,
      serializableRun: new FakeObject({
        StartTime: 123456,
        CurrentActIndex: 1,
        Players: new FakeList(players.map(NetId => new FakeObject({NetId}, {}, 'SerializablePlayer'))),
        PreFinishedRoom: null
      }, {}, 'SerializableRun'),
      choiceIds: new FakeList([2, 4]),
      nextActionId: 10,
      nextChecksumId: 12,
      nextHookId: 14,
      rewardIds: new FakeList([]),
      events,
      checksumData: new FakeList([])
    }, 'CombatReplay', address)
  }, 'CombatReplayWriter');
}

function contextWithReplay(replay: FakeObject | null): GodotContext {
  const writer = replay ?? new FakeObject({}, { _replay: null }, 'CombatReplayWriter');
  const manager = new FakeObject({ CombatReplayWriter: writer, _startTime: 123456 }, {}, 'RunManager');
  const klass = new FakeObject({ Instance: manager }, {}, 'RunManagerType');
  return {
    getClass: () => klass as never
  } as unknown as GodotContext;
}

export function runCombatReplayTests(): void {
  // A complete first delta preserves the exact event ordering and payloads.
  const play = netAction('MegaCrit.Sts2.Core.GameActions.NetPlayCardAction', {
    modelId: modelId('STRIKE'),
    card: netCard(17),
    targetId: 3
  });
  const events = new FakeList([
    gameActionEvent(play),
    hookEvent(22, 4),
    resumeEvent(7),
    choiceEvent(91, [1, 3], [17, 18])
  ]);
  const replay = makeReplay('replay-1', events);

  // Feed the production reader's event schema to an isolated two-seat host double.
  {
    const other = '18446744073709551615'
    const saved = ['123', other]
    const observed = readCombatReplay(contextWithReplay(makeReplay('mp-events', new FakeList([
      gameActionEvent(play),
      new FakeObject({eventType:1, playerId:BigInt(other), action:netAction('NetUsePotionAction',
        {potionIndex:0,targetId:0,targetPlayerId:123,enqueuedInCombat:true})}),
      new FakeObject({eventType:4, playerId:BigInt(other), choiceId:0,
        playerChoiceResult:new FakeObject({type:6,indexes:new FakeList([0])})}),
      resumeEvent(0)
    ]), saved)))
    assert.ok(observed.deltaComplete, observed.diag ?? '')
    const raw = {...observed, choiceIds:[2,0]}
    const expected = raw.events.map((e,i) => ({...e,
      playerId:['1','1001','1001',null][i], targetPlayerId:i===1?'1':null}))
    const trace:string[] = []
    function fixture(): ReplayHost<number> {
      let index = 0
      return {
        seats:saved.map((saved,i)=>({saved,restored:i?'1001':'1'})),
        counters:{nextActionId:10,nextChecksumId:12,nextHookId:14,choiceIds:[2,0],rewardIds:[]},
        boundary() {
          const rows = [{event:expected[index], handle:index}]
          if (index===4) return {kind:'prompt',owner:'1',choiceId:2,rows:[]}
          if (index===3) return {kind:'engine',event:expected[index]}
          if (index===2) return {kind:'prompt',owner:'1001',choiceId:0,rows}
          return {kind:'actions',rows}
        },
        local:h=>trace.push('host-'+h),
        client:seat=>({sendAction:h=>trace.push('client-'+seat+'-'+h),
          sendChoice:(id,h)=>trace.push('choice-'+seat+'-'+id+'-'+h)}),
        emitted:()=>expected[index++]
      }
    }
    const run = (host=fixture(), input=raw, local=other) =>
      replayRecordedSeats(input,saved,[other,'123'],local,host)
    assert.deepEqual(run(), {localSeat:1, consumed:4, stop:'remote-prompt'})
    assert.deepEqual(trace,['host-0','client-1-1','choice-1-0-2'])
    assert.equal(run(fixture(),raw,'123').stop,'local-prompt')
    trace.length=0
    for (const patch of [{playerId:'999'}, {playerId:null}, {targetPlayerId:'42'},
      {playerId:'18446744073709551616'}, {index:0}, {complete:false}]) {
      assert.throws(()=>run(fixture(),{...raw,events:raw.events.map((e,i)=>i===1?{...e,...patch}:e)}))
    }
    assert.throws(()=>run(fixture(),raw,'42'))
    assert.throws(()=>run(fixture(),{...raw,nextHookId:99}))
    assert.throws(()=>replayRecordedSeats(raw,saved,['123','123'],other,fixture()))
    assert.throws(()=>run({...fixture(),seats:fixture().seats.slice().reverse()}))
    assert.deepEqual(trace,[])
    for (const patch of [{targetPlayerId:other},{playerId:'123'},{targetId:1}]) {
      assert.throws(()=>run(fixture(),{...raw,events:raw.events.map((e,i)=>i===1?{...e,...patch}:e)}))
    }
    const preserved = fixture()
    preserved.seats = saved.map(saved=>({saved, restored:saved}))
    const before = expected.slice()
    expected.splice(0, expected.length, ...raw.events)
    // A restored roster alone cannot justify a prompt for a synthetic owner.
    assert.throws(()=>run(preserved))
    expected.splice(0, expected.length, ...before)
    const waiting = fixture()
    const readBoundary = waiting.boundary
    waiting.boundary = () => {
      const b = readBoundary()
      return b.kind==='prompt' ? {...b, choiceId:99} : b
    }
    assert.throws(()=>run(waiting))
    assert.throws(()=>run({...fixture(), emitted:()=>expected[1]}))
    assert.throws(()=>run({...fixture(), boundary:()=>({kind:'actions',rows:[0,1].map(handle=>({handle,event:expected[0]}))})}))
  }

  const first = readCombatReplay(contextWithReplay(replay));
  assert.equal(first.status, 'recording', first.diag ?? undefined);
  assert.equal(first.replayReset, true);
  assert.equal(first.deltaComplete, true, first.diag ?? undefined);
  assert.equal(first.eventsFrom, 0);
  assert.equal(first.eventCount, 4);
  assert.deepEqual(first.events.map((event) => event.kind), [
    'game-action', 'hook-action', 'resume-action', 'player-choice'
  ]);
  assert.equal(first.events[0].actionType, 'NetPlayCardAction');
  assert.equal(first.events[0].modelId, 'STRIKE');
  assert.equal(first.events[0].cardIndex, 17);
  assert.equal(first.events[0].targetId, 3);
  assert.equal(first.events[0].playerId, '123');
  assert.equal(first.events[1].hookId, 22);
  assert.equal(first.events[1].gameActionType, 4);
  assert.equal(first.events[2].actionId, 7);
  assert.equal(first.events[3].choiceId, 91);
  assert.equal(first.events[3].choiceType, 6);
  assert.deepEqual(first.events[3].choiceIndexes, [1, 3]);
  assert.equal(first.events[3].choiceCombatCardIndexes, null); // only the active union arm is read
  assert.equal(first.headerComplete, true);
  assert.equal(first.checkpointPresent, true);
  assert.equal(first.checkpointStartTime, 123456);
  assert.equal(first.checkpointActIndex, 1);
  assert.equal(first.checkpointPlayerCount, 1);
  assert.equal(first.checkpointHasPreFinishedRoom, false);
  assert.equal(first.runStartTime, 123456);
  assert.deepEqual(first.choiceIds, [2, 4]);
  assert.equal(first.nextActionId, 10);
  assert.equal(first.nextChecksumId, 12);
  assert.equal(first.nextHookId, 14);
  assert.equal(first.modelIdHash, 123);

  // The next poll includes only the newly appended absolute event index.
  events.append(gameActionEvent(netAction('NetEndPlayerTurnAction', { turnNumber: 2 })));
  const appended = readCombatReplay(contextWithReplay(replay));
  assert.equal(appended.replayReset, false);
  assert.equal(appended.deltaComplete, true, appended.diag ?? undefined);
  assert.equal(appended.eventsFrom, 4);
  assert.equal(appended.eventCount, 5);
  assert.equal(appended.events.length, 1);
  assert.equal(appended.events[0].index, 4);
  assert.equal(appended.events[0].combatRound, 2);

  // A later card play is appended as a new ordered event, including nullable
  // target IDs for non-target cards. Player ID 0 is valid, not an absent owner.
  events.append(gameActionEvent(netAction('MegaCrit.Sts2.Core.GameActions.NetPlayCardAction', {
    modelId: modelId('DEFEND'),
    card: netCard(21),
    targetId: null
  }), 0));
  const laterPlay = readCombatReplay(contextWithReplay(replay));
  assert.equal(laterPlay.deltaComplete, true, laterPlay.diag ?? undefined);
  assert.equal(laterPlay.eventsFrom, 5);
  assert.equal(laterPlay.eventCount, 6);
  assert.equal(laterPlay.events.length, 1);
  assert.equal(laterPlay.events[0].actionType, 'NetPlayCardAction');
  assert.equal(laterPlay.events[0].modelId, 'DEFEND');
  assert.equal(laterPlay.events[0].cardIndex, 21);
  assert.equal(laterPlay.events[0].targetId, null);
  assert.equal(laterPlay.events[0].playerId, '0');
  assert.equal(laterPlay.events[0].diagnostic, null);

  // A non-null but malformed target ID must not be silently treated as a valid null target.
  const malformedPlayReplay = makeReplay('replay-malformed-play', new FakeList([
    gameActionEvent(netAction('MegaCrit.Sts2.Core.GameActions.NetPlayCardAction', {
      modelId: modelId('DEFEND'),
      card: netCard(22),
      targetId: 'invalid'
    }))
  ]));
  const malformedPlay = readCombatReplay(contextWithReplay(malformedPlayReplay));
  assert.equal(malformedPlay.deltaComplete, false);
  assert.match(malformedPlay.diag ?? '', /targetId/);

  // The undo variant shares the same v0.115 INetAction field name.
  const undoReplay = makeReplay('replay-undo-end-turn', new FakeList([
    gameActionEvent(netAction('NetUndoEndPlayerTurnAction', { turnNumber: 3 }))
  ]));
  const undo = readCombatReplay(contextWithReplay(undoReplay));
  assert.equal(undo.deltaComplete, true, undo.diag ?? undefined);
  assert.equal(undo.events.length, 1);
  assert.equal(undo.events[0].combatRound, 3);

  // Skill Potion -> option zero -> resume -> play Modded. A torn result
  // must block the delta until the same absolute choice becomes readable.
  const potionEvents = new FakeList([
    ...Array.from({ length: 6 }, (_, index) => hookEvent(index, 1)),
    gameActionEvent(netAction('NetUsePotionAction', {
      potionIndex: 0, targetId: null, targetPlayerId: 0, enqueuedInCombat: true
    }), 0)
  ]);
  const potionContext = contextWithReplay(makeReplay('skill-potion', potionEvents));
  const prefix = readCombatReplay(potionContext);
  assert.equal(prefix.events.length, 7);
  const wrappedChoice = (index: unknown) => new FakeObject({}, {
    eventType: 4, playerId: 0, choiceId: new FakeObject({ hasValue: true, value: 0 }),
    playerChoiceResult: new FakeObject({ hasValue: true, value: new FakeObject({
      type: new FakeObject({ value__: 6 }), indexes: new FakeList([index])
    }) })
  }, 'CombatReplayEvent');
  potionEvents.append(wrappedChoice(null));
  potionEvents.append(resumeEvent(9));
  potionEvents.append(gameActionEvent(netAction('NetPlayCardAction', {
    modelId: modelId('MODDED'), card: netCard(24), targetId: null
  }), 0));
  const torn = readCombatReplay(potionContext);
  assert.equal(torn.deltaComplete, false);
  assert.match(torn.diag ?? '', /event 7 .*choiceType=6.*indexes/);
  assert.equal(torn.events.length, 0);
  potionEvents.replace(7, wrappedChoice(BigInt(0)));
  const potionRetry = readCombatReplay(potionContext);
  assert.equal(potionRetry.deltaComplete, true, potionRetry.diag ?? undefined);
  assert.equal(potionRetry.eventsFrom, 7);
  assert.deepEqual(potionRetry.events.map(event => event.index), [7, 8, 9]);
  assert.deepEqual(potionRetry.events[0].choiceIndexes, [0]);
  assert.equal(potionRetry.events[0].choiceId, 0);
  assert.equal(potionRetry.events[2].modelId, 'MODDED');
  assert.equal(readCombatReplay(potionContext).events.length, 0);
  potionEvents.append(choiceEvent(1, [-1], []));
  assert.deepEqual(readCombatReplay(potionContext).events[0].choiceIndexes, [-1]);
  potionEvents.append(new FakeObject({}, {
    eventType: 4, playerId: 0, choiceId: 2,
    playerChoiceResult: new FakeObject({ type: 2, combatCards: new FakeList([netCard(17), netCard(18)]) })
  }));
  assert.deepEqual(readCombatReplay(potionContext).events[0].choiceCombatCardIndexes, [17, 18]);

  // NetUsePotionAction's exact nullable uint/ulong payloads. Missing is
  // not absent, ID zero is valid, and ulong cannot round through Number.
  const nullablePotion = (hasValue: unknown, value: unknown) =>
    new FakeObject({ hasValue, value }, {}, 'System.Nullable')
  const potionAction = (fields: Record<string, unknown>) => gameActionEvent(netAction('NetUsePotionAction', {
    potionIndex: 0, enqueuedInCombat: true, ...fields
  }))
  const validTargets = [
    { fields: { targetId: nullablePotion(false, 99), targetPlayerId: nullablePotion(false, 999) }, id: null, player: null },
    { fields: { targetId: nullablePotion(true, 0), targetPlayerId: nullablePotion(true, 18446744073709551615n) }, id: 0, player: '18446744073709551615' },
    { fields: { targetId: 7, targetPlayerId: null }, id: 7, player: null },
    { fields: { targetId: null, targetPlayerId: '000123' }, id: null, player: '123' },
    { fields: { targetId: nullablePotion(true, 0n), targetPlayerId: nullablePotion(true, 0) }, id: 0, player: '0' }
  ]
  for (const [i, fixture] of validTargets.entries()) {
    const replay = readCombatReplay(contextWithReplay(makeReplay('potion-target-' + i,
      new FakeList([potionAction(fixture.fields)]))))
    assert.equal(replay.deltaComplete, true, replay.diag ?? undefined)
    assert.equal(replay.events[0].targetId, fixture.id)
    assert.equal(replay.events[0].targetPlayerId, fixture.player)
    assert.equal(new CombatReplayAccumulator().apply(replay).state.complete, true)
  }
  const invalidTargets = [
    { targetPlayerId: null }, { targetId: null },
    { targetId: undefined, targetPlayerId: null },
    { targetId: null, targetPlayerId: undefined },
    { targetId: nullablePotion(true, null), targetPlayerId: null },
    { targetId: nullablePotion(true, undefined), targetPlayerId: null },
    { targetId: nullablePotion(true, nullablePotion(false, 0)), targetPlayerId: null },
    { targetId: nullablePotion(1, 0), targetPlayerId: null },
    { targetId: {}, targetPlayerId: null },
    { targetId: -1, targetPlayerId: null },
    { targetId: 4294967296, targetPlayerId: null },
    { targetId: 1.5, targetPlayerId: null },
    { targetId: '0', targetPlayerId: null },
    { targetId: null, targetPlayerId: 9007199254740992 },
    { targetId: null, targetPlayerId: '18446744073709551616' },
    { targetId: null, targetPlayerId: 'not-an-id' },
    { targetId: null, targetPlayerId: -1n },
    { targetId: null, targetPlayerId: nullablePotion(true, null) },
    { targetId: null, targetPlayerId: nullablePotion('false', 0) }
  ]
  for (const [i, fields] of invalidTargets.entries()) {
    const events = new FakeList([hookEvent(0, 1)])
    const context = contextWithReplay(makeReplay('potion-unreadable-target-' + i, events))
    const accumulator = new CombatReplayAccumulator()
    assert.equal(accumulator.apply(readCombatReplay(context)).state.complete, true)
    events.append(potionAction(fields))
    const blocked = readCombatReplay(context)
    assert.equal(blocked.deltaComplete, false, 'bad target accepted at ' + i)
    assert.match(blocked.diag ?? '', /target(Id|PlayerId)/)
    assert.equal(blocked.events.length, 0)
    assert.equal(accumulator.apply(blocked).state.events.length, 1)
    events.replace(1, potionAction(validTargets[1].fields))
    const retry = readCombatReplay(context)
    assert.equal(retry.deltaComplete, true, retry.diag ?? undefined)
    assert.equal(retry.eventsFrom, 1)
    assert.equal(accumulator.apply(retry).state.events.length, 2)
    assert.equal(readCombatReplay(context).events.length, 0)
  }

  // v0.115 Attack Potion generates three distinct attacks, then chooses by
  // Index (type 6), NOT by CardModel or combat-card ID. The selected card is
  // only added to hand afterwards. Reproduce the reported absolute event 1,
  // choiceId=3 and unreadable result through the real reader + accumulator.
  const attackPotionAction = () => gameActionEvent(netAction('NetUsePotionAction', {
    potionIndex: 0, targetId: 0, targetPlayerId: 123, enqueuedInCombat: true
  }))
  const attackPotionChoice = (result: unknown) => new FakeObject({}, {
    eventType: 4, playerId: 123, choiceId: new FakeObject({ hasValue: true, value: 3 }),
    playerChoiceResult: result
  }, 'CombatReplayEvent')
  const attackPotionResult = (index: number) => new FakeObject({
    hasValue: true,
    value: new FakeObject({}, {
      type: new FakeObject({ value__: 6 }, {}, 'PlayerChoiceType'),
      indexes: new FakeList([index])
    }, 'NetPlayerChoiceResult')
  }, {}, 'System.Nullable')
  // Skill Potion report: the outer read failed before an enum was available.
  // Never infer Index from the preceding action or expose native error text.
  for (const [tag, payload] of [
    ['null', null], ['undefined', undefined], ['scalar', 987654321],
    ['missing-field', new Error('No such property')],
    ['read-error', new Error('secret 987654321')],
    ['no-get', {}]
  ] as const) {
    const event = new FakeObject({eventType:4, playerId:123, choiceId:9,
      playerChoiceResult:payload}, {}, 'CombatReplayEvent')
    const get = event.get.bind(event)
    event.get = key => {
      if (key === 'playerChoiceResult' && payload instanceof Error) throw payload
      return get(key)
    }
    const events = new FakeList([...Array.from({length:8}, (_,i) => resumeEvent(i)),
      attackPotionAction(), event, resumeEvent(10)])
    const delta = readCombatReplay(contextWithReplay(makeReplay('skill-' + tag, events)))
    assert.equal(delta.deltaComplete, false)
    assert.equal(delta.events.length, 0)
    assert.match(delta.diag ?? '', /event 9 .*choiceId=9, choiceType=null/)
    assert.ok(delta.diag?.includes('playerChoiceResult[' + tag + ']'), delta.diag ?? tag)
    assert.doesNotMatch(delta.diag ?? '', /secret|987654321/)
  }
  const attackEvents = new FakeList([attackPotionAction()])
  const attackContext = contextWithReplay(makeReplay('attack-potion-choice-3', attackEvents))
  const attackAccumulator = new CombatReplayAccumulator()
  const attackPrefix = readCombatReplay(attackContext)
  assert.equal(attackPrefix.deltaComplete, true, attackPrefix.diag ?? undefined)
  assert.equal(attackPrefix.events.length, 1)
  assert.equal(attackPrefix.events[0].targetId, 0)
  assert.equal(attackPrefix.events[0].targetPlayerId, '123')
  assert.equal(attackAccumulator.apply(attackPrefix).state.complete, true)
  attackEvents.append(attackPotionChoice(null))
  attackEvents.append(resumeEvent(0))
  attackEvents.append(gameActionEvent(netAction('NetPlayCardAction', {
    modelId: modelId('DEVASTATE'), card: netCard(42), targetId: 1
  })))
  const attackMissing = readCombatReplay(attackContext)
  assert.equal(attackMissing.deltaComplete, false)
  assert.match(attackMissing.diag ?? '', /event 1 .*type=4.*choiceId=3, choiceType=null.*playerChoiceResult/)
  assert.equal(attackMissing.events.length, 0)
  assert.equal(attackAccumulator.apply(attackMissing).state.events.length, 1)
  // A nullable with a readable payload but unreadable enum is distinguished
  // by PR21. The reader still must not guess Index just because of the potion.
  attackEvents.replace(1, attackPotionChoice(new FakeObject({ hasValue: true, value: new FakeObject({
    type: null, indexes: new FakeList([1])
  }) })))
  const attackMissingType = readCombatReplay(attackContext)
  assert.equal(attackMissingType.deltaComplete, false)
  assert.match(attackMissingType.diag ?? '', /event 1 .*choiceId=3, choiceType=null.*playerChoiceResult.type/)
  assert.equal(attackAccumulator.apply(attackMissingType).state.complete, false)
  assert.equal(attackAccumulator.apply(attackMissingType).state.events.length, 1)
  attackEvents.replace(1, attackPotionChoice(attackPotionResult(1)))
  const attackRetry = readCombatReplay(attackContext)
  assert.equal(attackRetry.deltaComplete, true, attackRetry.diag ?? undefined)
  assert.equal(attackRetry.eventsFrom, 1)
  assert.deepEqual(attackRetry.events.map(event => event.index), [1, 2, 3])
  assert.equal(attackRetry.events[0].choiceId, 3)
  assert.equal(attackRetry.events[0].choiceType, 6)
  assert.deepEqual(attackRetry.events[0].choiceIndexes, [1])
  assert.equal(attackRetry.events[0].choiceCombatCardIndexes, null)
  assert.equal(attackRetry.events[0].choiceCanonicalCardIds, null)
  assert.equal(attackRetry.events[2].cardIndex, 42)
  assert.equal(attackAccumulator.apply(attackRetry).state.complete, true)
  assert.equal(readCombatReplay(attackContext).events.length, 0)

  // Either edge candidate and the explicit skip sentinel are also legal
  // Index choices. These synthetic replays do not model RNG or card effects.
  for (const index of [0, 2, -1]) {
    const replay = readCombatReplay(contextWithReplay(makeReplay('attack-potion-option-' + index,
      new FakeList([attackPotionAction(), attackPotionChoice(attackPotionResult(index)), resumeEvent(0)]))))
    assert.equal(replay.deltaComplete, true, replay.diag ?? undefined)
    assert.equal(replay.events[1].choiceId, 3)
    assert.equal(replay.events[1].choiceType, 6)
    assert.deepEqual(replay.events[1].choiceIndexes, [index])
    assert.equal(new CombatReplayAccumulator().apply(replay).state.complete, true)
  }

  // v0.115 replay hookAction has nullable ulong owner, uint hookId and
  // GameActionType enum. Native get() may expose scalar or nested CLR boxes.
  // Simulate the Regent report at absolute event 11, including exact uint64
  // owner, zero hook ID and a torn Nullable<T> that must retry at the same index.
  const nullable = (value: unknown, hasValue = true) => new FakeObject({ hasValue, value }, {}, 'System.Nullable')
  const boxEnum = (value: unknown) => new FakeObject({ value__: value }, {}, 'GameActionType')
  const boxedHook = (hookId: unknown, gameActionType: unknown, playerId: unknown = 123) =>
    new FakeObject({}, { eventType: 2, playerId, hookId, gameActionType }, 'CombatReplayEvent')
  const hookEvents = new FakeList(Array.from({ length: 11 }, (_, i) => hookEvent(i, 1)))
  const hookContext = contextWithReplay(makeReplay('regent-hook-11', hookEvents))
  const hookPrefix = readCombatReplay(hookContext)
  assert.equal(hookPrefix.deltaComplete, true, hookPrefix.diag ?? undefined)
  assert.equal(hookPrefix.events.length, 11)
  const hookAccumulator = new CombatReplayAccumulator()
  assert.equal(hookAccumulator.apply(hookPrefix).state.complete, true)
  hookEvents.append(boxedHook(nullable(0, false), nullable(boxEnum(2))))
  hookEvents.append(resumeEvent(0))
  const badHook = readCombatReplay(hookContext)
  assert.equal(badHook.deltaComplete, false)
  assert.equal(badHook.events.length, 0)
  assert.equal(hookAccumulator.apply(badHook).state.complete, false)
  hookEvents.replace(11, boxedHook(nullable(BigInt(0)), nullable(boxEnum(2)), nullable(BigInt(123))))
  const hookRetry = readCombatReplay(hookContext)
  assert.equal(hookRetry.deltaComplete, true, hookRetry.diag ?? undefined)
  assert.match(badHook.diag ?? '', /event 11 .*type=2.*hookId/)
  assert.equal(hookRetry.eventsFrom, 11)
  assert.deepEqual(hookRetry.events.map(event => event.index), [11,12])
  assert.equal(hookRetry.events[0].hookId, 0)
  assert.equal(hookRetry.events[0].gameActionType, 2)
  assert.equal(hookRetry.events[0].playerId, '123')
  const recoveredHook = hookAccumulator.apply(hookRetry)
  assert.equal(recoveredHook.state.complete, true)
  assert.equal(recoveredHook.state.events.length, 13)
  assert.equal(readCombatReplay(hookContext).events.length, 0)

  // Keep owner IDs lossless. An absent nullable value with a stale value field,
  // malformed or unknown enum, or numbers outside their CLR domains fail closed.
  const wrappedOwner = '18446744073709551615'
  const exactHook = readCombatReplay(contextWithReplay(makeReplay('hook-exact', new FakeList([
    boxedHook(4294967295, boxEnum(4), nullable(BigInt(wrappedOwner))),
    new FakeObject({}, {eventType: 3, actionId: nullable(BigInt(0))}, 'CombatReplayEvent'),
    boxedHook(nullable(0), boxEnum(0), '0')
  ]))))
  assert.equal(exactHook.deltaComplete, true, exactHook.diag ?? undefined)
  assert.equal(exactHook.events[0].playerId, wrappedOwner)
  assert.equal(exactHook.events[0].hookId, 4294967295)
  assert.equal(exactHook.events[1].actionId, 0)
  assert.equal(exactHook.events[2].gameActionType, 0)
  let badIndex=0
  for (const [hook, kind, owner, field] of [
    [-1, 2, 1, 'hookId'], [4294967296, 2, 1, 'hookId'],
    [0, nullable(boxEnum(2), false), 1, 'gameActionType'], [0, 5, 1, 'gameActionType'],
    [0, 2, nullable(1,false), 'playerId'], [0, 2, Number.MAX_SAFE_INTEGER+1, 'playerId'],
    [0, 2, '18446744073709551616', 'playerId'], [0, 2, new FakeObject({ value: 1 }), 'playerId'],
    [0, new FakeObject({hasValue:false,value:2,value__:2}), 1, 'gameActionType']
  ] as const) {
    const bad = readCombatReplay(contextWithReplay(makeReplay('bad-hook-'+badIndex++, new FakeList([
      boxedHook(hook,kind,owner)
    ]))))
    assert.equal(bad.deltaComplete,false,bad.diag ?? undefined)
    assert.equal(bad.events.length,0)
    assert.match(bad.diag ?? '', new RegExp(field))
  }

  // Silent report: Survivor -> manual Defend discard -> resume -> next play.
  // The actual v0.115 event uses nullable NetPlayerChoiceResult (CombatCard,
  // not positional Index). An unreadable type at absolute event 17 must retry
  // the exact event without advancing the prefix, as in the live report.
  const combatChoice = (result: unknown, choiceId: unknown = 0) => new FakeObject({}, {
    eventType: 4, playerId: 123, choiceId, playerChoiceResult: result
  }, 'CombatReplayEvent')
  const combatResult = (cards: FakeList, type: unknown = 2) => new FakeObject({}, {
    type, combatCards: cards
  }, 'NetPlayerChoiceResult')
  const backingCard = (index: unknown) => new FakeObject({}, {
    '<CombatCardIndex>k__BackingField': index
  }, 'NetCombatCard')
  // Exact .115 position. The error strings are present in the shipped
  // Windows binding. Which outcome occurs live remains unknown.
  const structError = new Error('Internal failure while fetching struct field value 987654321')
  const failingField = (key: string, base: FakeObject) => {
    const get = base.get.bind(base)
    base.get = field => {
      if (field === key) throw structError
      return get(field)
    }
    return base
  }
  for (const [event, reason] of [
    [failingField('playerChoiceResult', combatChoice(null)), 'playerChoiceResult[struct-read-error]'],
    [combatChoice(failingField('value', new FakeObject({hasValue:true}))), 'playerChoiceResult.value[struct-read-error]'],
    [combatChoice(nullable(null)), 'playerChoiceResult.value[null]'],
    [combatChoice(null), 'playerChoiceResult[null]']
  ] as const) {
    const prefix = [...Array.from({length:10}, (_,i) => hookEvent(i, 1)),
      gameActionEvent(netAction('NetPlayCardAction', {
        modelId:modelId('SURVIVOR'), card:netCard(12), targetId:null
      }))]
    const events = new FakeList(prefix)
    const context = contextWithReplay(makeReplay('silent-11-' + reason, events))
    const accumulator = new CombatReplayAccumulator()
    assert.equal(accumulator.apply(readCombatReplay(context)).state.events.length, 11)
    events.append(event)
    events.append(resumeEvent(0))
    const failed = readCombatReplay(context)
    assert.match(failed.diag ?? '', /event 11 .*choiceId=0, choiceType=null/)
    assert.ok(failed.diag?.includes(reason), failed.diag ?? reason)
    assert.doesNotMatch(failed.diag ?? '', /987654321/)
    assert.equal(accumulator.apply(failed).state.events.length, 11)
    events.replace(11, combatChoice(nullable(combatResult(new FakeList([backingCard(0)])))))
    assert.equal(accumulator.apply(readCombatReplay(context)).state.events.length, 13)
  }
  const survivorEvents = new FakeList([
    ...Array.from({ length: 16 }, (_, i) => hookEvent(i, 1)),
    gameActionEvent(netAction('NetPlayCardAction', {
      modelId: modelId('SURVIVOR'), card: netCard(12), targetId: null
    }))
  ])
  const survivorContext = contextWithReplay(makeReplay('silent-survivor-17', survivorEvents))
  const survivorAccumulator = new CombatReplayAccumulator()
  const survivorPrefix = readCombatReplay(survivorContext)
  assert.equal(survivorAccumulator.apply(survivorPrefix).state.complete, true)
  survivorEvents.append(combatChoice(nullable(combatResult(new FakeList([backingCard(0)]), null))))
  survivorEvents.append(resumeEvent(0))
  survivorEvents.append(gameActionEvent(netAction('NetPlayCardAction', {
    modelId: modelId('STRIKE_SILENT'), card: backingCard(BigInt(21)), targetId: 7
  })))
  const badSurvivor = readCombatReplay(survivorContext)
  assert.equal(badSurvivor.deltaComplete, false)
  assert.match(badSurvivor.diag ?? '', /event 17 .*type=4.*choiceId=0, choiceType=null.*playerChoiceResult.type/)
  assert.equal(survivorAccumulator.apply(badSurvivor).state.events.length, 17)
  // Survivor requires exactly one choice. Zero is a valid instance ID.
  survivorEvents.replace(17, combatChoice(nullable(combatResult(new FakeList([
    backingCard(BigInt(0))
  ]), boxEnum(2)))))
  const survivorRetry = readCombatReplay(survivorContext)
  assert.equal(survivorRetry.deltaComplete, true, survivorRetry.diag ?? undefined)
  assert.equal(survivorRetry.eventsFrom, 17)
  assert.deepEqual(survivorRetry.events.map(event => event.index), [17, 18, 19])
  assert.deepEqual(survivorRetry.events[0].choiceCombatCardIndexes, [0])
  assert.equal(survivorRetry.events[0].choiceIndexes, null)
  assert.equal(survivorRetry.events[2].cardIndex, 21)
  assert.equal(survivorAccumulator.apply(survivorRetry).state.complete, true)
  assert.equal(readCombatReplay(survivorContext).events.length, 0)

  // Optional Gambling Chip/Gambler's Brew can select nothing. An actual
  // empty CombatCard list is valid, not the same as an absent list. A forced
  // no-event choice is not synthesized here; the reader only reads journal.
  survivorEvents.append(combatChoice(combatResult(new FakeList([])), 1))
  const skipChoice = readCombatReplay(survivorContext)
  assert.equal(skipChoice.deltaComplete, true)
  assert.deepEqual(skipChoice.events[0].choiceCombatCardIndexes, [])
  assert.equal(survivorAccumulator.apply(skipChoice).state.complete, true)

  // Prepared+ / Gambling Chip may choose multiple instances. Two Defends may
  // share a model ID; preserve distinct combat IDs and their selection order.
  survivorEvents.append(combatChoice(combatResult(new FakeList([netCard(16), backingCard(BigInt(0))])), 2))
  const multi = readCombatReplay(survivorContext)
  assert.equal(multi.deltaComplete, true)
  assert.deepEqual(multi.events[0].choiceCombatCardIndexes, [16, 0])
  assert.equal(survivorAccumulator.apply(multi).state.complete, true)

  // An unstable nested list rejects the whole delta even when the outer
  // replay's list did not mutate. A stable retry cannot lose the chosen ID.
  const nested = new FakeList([netCard(11)])
  const getNested = nested.get.bind(nested)
  let mutateNested = true
  nested.get = key => {
    const value = getNested(key)
    if (key === '_items' && mutateNested) {
      mutateNested = false
      nested.bumpRevision()
    }
    return value
  }
  survivorEvents.append(combatChoice(combatResult(nested), 3))
  const badNested = readCombatReplay(survivorContext)
  assert.equal(badNested.deltaComplete, false)
  assert.equal(badNested.events.length, 0)
  assert.match(badNested.diag ?? '', /combatCards/)
  assert.equal(survivorAccumulator.apply(badNested).state.complete, false)
  const stableNested = readCombatReplay(survivorContext)
  assert.equal(stableNested.deltaComplete, true)
  assert.equal(stableNested.eventsFrom, 22)
  assert.deepEqual(stableNested.events[0].choiceCombatCardIndexes, [11])
  assert.equal(survivorAccumulator.apply(stableNested).state.complete, true)

  // UInt16 limits are enforced for the actual serialized NetCombatCard and
  // NetDeckCard. Reject malformed/unreadable wrappers, missing entries,
  // oversized/truncated lists, and unsupported result arms without guessing.
  const choiceMalformed: Array<[unknown, string]> = [
    [null, 'playerChoiceResult'],
    [nullable(combatResult(new FakeList([netCard(0)])), false), 'hasValue=false'],
    [new FakeObject({ hasValue: 1, type: 2, combatCards: new FakeList([]) }), 'hasValue'],
    [nullable(null), 'playerChoiceResult.value'],
    [nullable(combatResult(new FakeList([]), new FakeObject({ value: 2 }))), 'playerChoiceResult.type'],
    [new FakeObject({ type: 2, combatCards: null }), 'combatCards'],
    [combatResult(new FakeList([null])), 'combatCards'],
    [combatResult(new FakeList([netCard(-1)])), 'combatCards'],
    [combatResult(new FakeList([netCard(65536)])), 'combatCards'],
    [combatResult(new FakeList([new FakeObject({ CombatCardIndex: -1 }, { '<CombatCardIndex>k__BackingField': 0 })])), 'combatCards'],
    [combatResult(new FakeList([backingCard('0')])), 'combatCards'],
    [combatResult(new FakeList([backingCard(nullable(0, false))])), 'combatCards'],
    [new FakeObject({ type: 2, combatCards: new FakeObject({ _size: 2, _version: 0, _items: new FakeArray([netCard(0)]) }) }), 'combatCards'],
    [new FakeObject({ type: 2, combatCards: new FakeObject({ _size: -1, _version: 0, _items: new FakeArray([]) }) }), 'combatCards'],
    [new FakeObject({ type: 2, combatCards: new FakeObject({ _size: 4097, _version: 0, _items: new FakeArray([]) }) }), 'combatCards'],
    [new FakeObject({ type: 4, mutableCards: new FakeList([]) }), 'unsupported choice type']
  ]
  for (const [result, field] of choiceMalformed) {
    const bad = readCombatReplay(contextWithReplay(makeReplay('bad-choice-'+badIndex++, new FakeList([
      combatChoice(result)
    ]))))
    assert.equal(bad.deltaComplete, false)
    assert.equal(bad.events.length, 0)
    assert.ok(bad.diag?.includes(field), bad.diag ?? undefined)
  }
  const boundaryChoice = readCombatReplay(contextWithReplay(makeReplay('choice-boundary', new FakeList([
    combatChoice(combatResult(new FakeList([netCard(65535)]))),
    combatChoice(new FakeObject({ type: 3, deckCards: new FakeList([
      new FakeObject({}, { '<DeckIndex>k__BackingField': BigInt(0) }, 'NetDeckCard')
    ]) }), 1)
  ]))))
  assert.equal(boundaryChoice.deltaComplete, true, boundaryChoice.diag ?? undefined)
  assert.deepEqual(boundaryChoice.events[0].choiceCombatCardIndexes, [65535])
  assert.deepEqual(boundaryChoice.events[1].choiceDeckCardIndexes, [0])

  // Unknown event kinds block the cursor. Replacing the unreadable entry later
  // must return it at the same index, rather than silently skipping it.
  const retryEvents = new FakeList([new FakeObject({}, { eventType: 99 }, 'CombatReplayEvent')]);
  const retryReplay = makeReplay('replay-retry', retryEvents);
  const unreadable = readCombatReplay(contextWithReplay(retryReplay));
  assert.equal(unreadable.deltaComplete, false);
  assert.equal(unreadable.events.length, 0);
  assert.match(unreadable.diag ?? '', /replay event 0 .*type=99/);
  retryEvents.replace(0, hookEvent(44, 2));
  const retried = readCombatReplay(contextWithReplay(retryReplay));
  assert.equal(retried.replayReset, true);
  assert.equal(retried.deltaComplete, true, retried.diag ?? undefined);
  assert.equal(retried.eventsFrom, 0);
  assert.equal(retried.events[0].hookId, 44);

  // A concurrent list mutation invalidates the entire delta. A stable retry
  // returns the same event index, proving that no half-read is committed.
  let mutateDuringRead = true;
  const mutatingEvent = new FakeObject({}, { eventType: 2, playerId: 123, hookId: 55, gameActionType: 3 }, 'CombatReplayEvent');
  const originalGetField = mutatingEvent.getFieldValue.bind(mutatingEvent);
  mutatingEvent.getFieldValue = (key: string) => {
    const value = originalGetField(key);
    if (key === 'eventType' && mutateDuringRead) {
      mutateDuringRead = false;
      unstableEvents.bumpRevision();
    }
    return value;
  };
  const unstableEvents = new FakeList([mutatingEvent]);
  const unstableReplay = makeReplay('replay-unstable', unstableEvents);
  const unstable = readCombatReplay(contextWithReplay(unstableReplay));
  assert.equal(unstable.deltaComplete, false);
  assert.equal(unstable.events.length, 0);
  const stable = readCombatReplay(contextWithReplay(unstableReplay));
  assert.equal(stable.deltaComplete, true, stable.diag ?? undefined);
  assert.equal(stable.eventsFrom, 0);
  assert.equal(stable.events[0].hookId, 55);

  // A reader restart can recover an arbitrarily long combat in bounded,
  // ordered batches instead of getting permanently stuck behind a size guard.
  const longEvents = new FakeList(
    Array.from({ length: 2050 }, (_, index) => hookEvent(index, 1))
  );
  const longReplay = makeReplay('replay-long', longEvents);
  const firstBatch = readCombatReplay(contextWithReplay(longReplay));
  assert.equal(firstBatch.deltaComplete, true, firstBatch.diag ?? undefined);
  assert.equal(firstBatch.eventCount, 2050);
  assert.equal(firstBatch.eventsFrom, 0);
  assert.equal(firstBatch.events.length, 2048);
  assert.equal(firstBatch.events[2047].index, 2047);
  const secondBatch = readCombatReplay(contextWithReplay(longReplay));
  assert.equal(secondBatch.deltaComplete, true, secondBatch.diag ?? undefined);
  assert.equal(secondBatch.eventsFrom, 2048);
  assert.equal(secondBatch.events.length, 2);
  assert.equal(secondBatch.events[0].index, 2048);
  assert.equal(secondBatch.events[1].index, 2049);

  // The main-process accumulator checks ordering independently and only
  // marks a long replay ready after every bounded batch has been appended.
  const accumulator = new CombatReplayAccumulator();
  const accumulatedFirst = accumulator.apply(firstBatch);
  assert.equal(accumulatedFirst.state.status, 'recording');
  assert.equal(accumulatedFirst.state.headerComplete, true);
  assert.equal(accumulatedFirst.state.eventsComplete, false);
  assert.equal(accumulatedFirst.state.complete, false);
  assert.equal(accumulatedFirst.state.events.length, 2048);
  const accumulatedSecond = accumulator.apply(secondBatch);
  assert.equal(accumulatedSecond.state.status, 'recording');
  assert.equal(accumulatedSecond.state.eventsComplete, true);
  assert.equal(accumulatedSecond.state.complete, true);
  assert.equal(accumulatedSecond.state.events.length, 2050);
  assert.equal(accumulatedSecond.state.events[2049]?.index, 2049);
  const unavailableDelta = {
    ...secondBatch,
    status: 'unavailable' as const,
    diag: 'temporary Scry read failure'
  };
  const preserved = accumulator.apply(unavailableDelta);
  assert.equal(preserved.state.status, 'unavailable');
  assert.equal(preserved.state.complete, false);
  assert.equal(preserved.state.events.length, 2050);
  const recovered = accumulator.apply({ ...secondBatch, status: 'recording', events: [], eventsFrom: 2050, deltaComplete: true });
  assert.equal(recovered.state.status, 'recording');
  assert.equal(recovered.state.complete, true);
  assert.equal(recovered.state.events.length, 2050);

  const gap = accumulator.apply({
    ...secondBatch,
    eventsFrom: 3,
    events: [hookEvent(88, 1) as never]
  });
  assert.equal(gap.state.status, 'incomplete');
  assert.equal(gap.state.complete, false);
  assert.match(gap.state.diag ?? '', /replay gap/);

  // A full reread of the same replay object must compare actual event payloads,
  // not just token/counts/header. Identical rereads remain deduplicated.
  const resetAccumulator = new CombatReplayAccumulator();
  const initialReset = resetAccumulator.apply(first);
  const sameLengthReplacement = {
    ...first,
    events: first.events.map(event => event.kind === 'player-choice'
      ? { ...event, choiceIndexes: [0] } : event)
  };
  const replaced = resetAccumulator.apply(sameLengthReplacement);
  assert.equal(replaced.changed, true);
  assert.equal(replaced.state.complete, true);
  assert.deepEqual(replaced.state.events[3].choiceIndexes, [0]);
  assert.deepEqual(initialReset.state.events[3].choiceIndexes, [1, 3]);
  const identical = resetAccumulator.apply({
    ...sameLengthReplacement, events: sameLengthReplacement.events.map(event => ({ ...event }))
  });
  assert.equal(identical.changed, false);
  assert.equal(identical.state, replaced.state);
  const metadataOnly = resetAccumulator.apply({
    ...sameLengthReplacement, nextChecksumId: 99
  });
  assert.equal(metadataOnly.changed, true);
  assert.equal(metadataOnly.state.nextChecksumId, 99);

  // Replacing the replay object resets the absolute event cursor.
  const replacementEvents = new FakeList([resumeEvent(99)]);
  const replacement = makeReplay('replay-2', replacementEvents);
  const reset = readCombatReplay(contextWithReplay(replacement));
  assert.equal(reset.replayReset, true);
  assert.equal(reset.eventsFrom, 0);
  assert.equal(reset.events[0].actionId, 99);

  // Writer inactive is an explicit reset, not a stale replay.
  const inactive = readCombatReplay(contextWithReplay(null));
  assert.equal(inactive.status, 'inactive');
  assert.equal(inactive.deltaComplete, true, inactive.diag ?? undefined);
  assert.equal(inactive.replayReset, true);

  // Missing private-field access must fail closed rather than inventing an empty replay.
  const brokenWriter = new FakeObject({}, {}, 'CombatReplayWriter');
  const brokenManager = new FakeObject({ CombatReplayWriter: brokenWriter }, {}, 'RunManager');
  const brokenClass = new FakeObject({ Instance: brokenManager }, {}, 'RunManagerType');
  const unavailable = readCombatReplay({
    getClass: () => brokenClass as never
  } as unknown as GodotContext);
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.deltaComplete, false);
  assert.match(unavailable.diag ?? '', /field/i);
}
