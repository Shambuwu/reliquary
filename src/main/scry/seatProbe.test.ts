import assert from 'node:assert/strict'
import type { GodotContext } from './godot'
import { findLocalPlayer, NRun, readPlayers } from './models'
import { readNGameState, type RawCombatReplay } from './readers'
import { readSeatProbe, SeatProbeGate, readMultiplayerCheckpointContext } from './seatProbe'
import { routeSeatProbe } from './seatProbeLog'

let address = 0
class Native {
  private readonly address = 'fixture-pointer-' + ++address
  constructor(public fields: Record<string, unknown>, private name = 'Fixture') {}
  get(key: string) { return this.fields[key] }
  getClassName() { return this.name }
  getBaseAddress() { return this.address }
}

function list(values: (Native | null)[]) {
  return new Native({_size: values.length, _version: 1, _items: {
    length: values.length, at: (index: number) => values[index]
  }})
}

function fixture() {
  const host = 76561198000000001n
  const guest = 76561198000000000n
  const local = new Native({NetId: guest})
  const player = (NetId: unknown, Entry: string) => new Native({
    NetId, Character: new Native({Id: new Native({Entry})}),
    Creature: new Native({_currentHp: Entry === 'SILENT' ? 23 : 55, _maxHp: 70, _block: 2}),
    PlayerCombatState: new Native({_energy: Entry === 'SILENT' ? 1 : 3, _stars: 0}), MaxEnergy: 3
  })
  const live = [player(String(host), 'DEFECT'), player(guest, 'SILENT')]
  const liveRoster = list(live)
  const checkpoint = new Native({StartTime: 1, Players: list([
    new Native({'<NetId>k__BackingField': guest}), new Native({NetId: String(host)})
  ])})
  const entries = [
    new Native({eventType: 1, playerId: host, action: new Native({
      potionIndex: 0, targetId: null, targetPlayerId: guest, enqueuedInCombat: true
    }, 'NetUsePotionAction')}),
    new Native({eventType: 4, playerId: guest, choiceId: 0,
      playerChoiceResult: new Native({type: 5, playerId: host})}),
    new Native({eventType: 2, playerId: 9n, hookId: 0, gameActionType: 0})
  ]
  const eventList = list(entries)
  const replay = new Native({serializableRun: checkpoint, events: eventList, checksumData:list([new Native({checksumData:new Native({id:9,checksum:0xffffffff})})]), version: 'v0.115.0', gitCommit: '5b7e59a8'})
  const manager = new Native({_startTime: 1, NetService:new Native({},'MegaCrit.Sts2.Core.Multiplayer.NetHostGameService'), CombatReplayWriter: new Native({_replay: replay})})
  const run = new Native({
    _state: new Native({_players: liveRoster}), _roomContainer: null,
    GlobalUi: new Native({Overlays: new Native({_overlays: list([])})})
  }, NRun.ClassName)
  const game = new Native({RootSceneContainer: new Native({_currentScene: run})})
  const context = {getClass(name: string) {
    if (name.endsWith('.NGame')) return new Native({Instance: game})
    if (name.endsWith('.RunManager')) return new Native({Instance: manager})
    return local
  }} as unknown as GodotContext
  const raw: Pick<RawCombatReplay, 'version' | 'gitCommit' | 'headerComplete' | 'replayToken' |
    'runStartTime' | 'checkpointStartTime' | 'eventCount' | 'checkpointPlayerCount' | 'nextChecksumId' | 'checksumCount'> = {
    version: 'v0.115.0', gitCommit: '5b7e59a8', headerComplete: true, replayToken: replay.getBaseAddress(),
    runStartTime: 1, checkpointStartTime: 1, eventCount: entries.length, checkpointPlayerCount: 2, nextChecksumId:9,checksumCount:1
  }
  return {context, raw, host, guest, local, manager, live, liveRoster, run: new NRun(run), checkpoint, eventList, entries}
}

export function runSeatProbeTests() {
  const f = fixture()
  assert.equal(Number(f.host), Number(f.guest), 'precision collision in the legacy representation')
  assert.equal(findLocalPlayer(f.context, f.run)?.getCharacterId(), 'SILENT')
  assert.equal(readPlayers(f.context, f.run)?.count, 2)
  assert.deepEqual(readPlayers(f.context, f.run)?.otherCharacterIds, ['DEFECT'])
  assert.equal(readNGameState(f.context)?.characterId, 'SILENT')
  f.local.fields.NetId = new Native({hasValue: true, value: String(f.guest)})
  assert.equal(readNGameState(f.context)?.characterId, 'SILENT')
  const proof = readMultiplayerCheckpointContext(f.context,f.raw)
  assert.deepEqual(proof, { localId:String(f.guest), saveOwner:'host', savedRoster:[String(f.guest),String(f.host)],
    localSeat:0, liveOrder:[1,0], replayToken:f.raw.replayToken, eventCount:f.raw.eventCount,checksums:[{id:9,checksum:0xffffffff}],
    metrics:[{seat:0,currentHp:23,maxHp:70,block:2,energy:1,maxEnergy:3,stars:0},
      {seat:1,currentHp:55,maxHp:70,block:2,energy:3,maxEnergy:3,stars:0}] })
  const guestSeatOne = fixture()
  guestSeatOne.checkpoint.fields.Players = list([new Native({NetId:guestSeatOne.host}),new Native({NetId:guestSeatOne.guest})])
  guestSeatOne.manager.fields.NetService = new Native({},'MegaCrit.Sts2.Core.Multiplayer.NetClientGameService')
  assert.equal(readMultiplayerCheckpointContext(guestSeatOne.context,guestSeatOne.raw)?.localSeat,1)
  assert.equal(readMultiplayerCheckpointContext(guestSeatOne.context,guestSeatOne.raw)?.saveOwner,'guest')
  const contradictory=fixture()
  contradictory.manager.fields.NetService=new Native({Type:3},'MegaCrit.Sts2.Core.Multiplayer.NetHostGameService')
  assert.equal(readMultiplayerCheckpointContext(contradictory.context,contradictory.raw)?.saveOwner,'unknown')
  const unknownClass=fixture()
  unknownClass.manager.fields.NetService=new Native({Type:2},'FixtureService')
  assert.equal(readMultiplayerCheckpointContext(unknownClass.context,unknownClass.raw)?.saveOwner,'unknown')
  const backingRole=fixture()
  backingRole.manager.fields['<NetService>k__BackingField']=new Native({},'MegaCrit.Sts2.Core.Multiplayer.NetHostGameService')
  delete backingRole.manager.fields.NetService
  assert.equal(readMultiplayerCheckpointContext(backingRole.context,backingRole.raw)?.saveOwner,'host')
  for(const count of [3,4]){
    const team=fixture()
    const ids=[team.host,team.guest,9007199254740993n,18446744073709551615n].slice(0,count)
    for(let i=2;i<count;i++){
      team.live.push(new Native({NetId:ids[i],Character:new Native({Id:new Native({Entry:'SILENT'})}),
        Creature:new Native({_currentHp:12+i,_maxHp:70,_block:i}),
        PlayerCombatState:new Native({_energy:i,_stars:0}),MaxEnergy:3}))
    }
    const teamList=list(team.live)
    Object.assign(team.liveRoster.fields,teamList.fields)
    // Unique local seat is the last player even with same-class teammates.
    team.local.fields.NetId=ids[count-1]
    team.manager.fields.NetService=new Native({},'MegaCrit.Sts2.Core.Multiplayer.NetClientGameService')
    team.checkpoint.fields.Players=list(ids.map(NetId=>new Native({NetId})))
    const multi=readMultiplayerCheckpointContext(team.context,{...team.raw,checkpointPlayerCount:count})
    assert.equal(multi?.localSeat,count-1)
    assert.equal(multi?.metrics.length,count)
    assert.equal(multi?.savedRoster[count-1],String(ids[count-1]))
    assert.equal(multi?.metrics[count-1]?.currentHp,12+count-1)
    team.manager.fields.NetService=new Native({},'MegaCrit.Sts2.Core.Multiplayer.NetHostGameService')
    assert.equal(readMultiplayerCheckpointContext(team.context,{...team.raw,checkpointPlayerCount:count})?.saveOwner,'host')
  }
  assert.equal(readMultiplayerCheckpointContext(f.context,{...f.raw,eventCount:f.raw.eventCount+1}),null)
  assert.equal(readMultiplayerCheckpointContext(f.context,{...f.raw,gitCommit:'not-pinned'}),null)
  const missingMetrics=fixture()
  missingMetrics.live[0].fields.Creature=null
  assert.equal(readMultiplayerCheckpointContext(missingMetrics.context,missingMetrics.raw),null)
  const changingMetrics=fixture()
  let block=0
  Object.defineProperty((changingMetrics.live[0].fields.Creature as Native).fields, '_block', {get:()=>block++})
  assert.equal(readMultiplayerCheckpointContext(changingMetrics.context,changingMetrics.raw),null)
  const observed = readSeatProbe(f.context, f.raw)
  assert.deepEqual(observed, {
    status: 'multiplayer', localSeat: 0, liveOrder: [1, 0], truncated: false,
    events: [
      {index: 0, kind: 'game-action', action: 'NetUsePotionAction', owner: 1, target: 0, choiceTarget: null, choiceType: null},
      {index: 1, kind: 'player-choice', action: null, owner: 0, target: null, choiceTarget: 1, choiceType: 5},
      {index: 2, kind: 'hook-action', action: null, owner: 'unknown', target: null, choiceTarget: null, choiceType: null}
    ]
  })
  const logs: string[] = []
  const record = (line: string) => { logs.push(line) }
  routeSeatProbe(false, observed, record)
  assert.equal(logs.length, 0)
  routeSeatProbe(true, observed, record)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /^\[seat-probe\] /)
  assert.doesNotMatch(logs[0], /76561198|fixture-pointer|playerId|NetId/)
  assert.equal(observed.status, 'multiplayer')
  if (observed.status !== 'multiplayer') throw new Error('Missing seat proof')
  const extraFields = {
    ...observed, rawId: String(f.guest), toJSON: () => ({rawId: String(f.guest)}),
    events: observed.events.map(event => ({...event, rawId: String(f.host)}))
  }
  routeSeatProbe(true, extraFields, record)
  assert.equal(logs[1], logs[0], 'constructs a new whitelist-only payload')
  for (const malformed of [
    {...observed, localSeat: 100},
    {...observed, events: Array.from({length: 17}, () => observed.events[0])},
    {...observed, events: [{...observed.events[0], owner: Number(f.host)}]}
  ]) {
    routeSeatProbe(true, malformed, record)
    assert.equal(logs.at(-1), '[seat-probe] {"status":"malformed"}')
  }

  for (const failedLocal of [Number(f.guest), null, 8n, '-1', '18446744073709551616',
    new Native({hasValue: true, value: null}), new Native({value: f.guest})]) {
    const invalid = fixture()
    invalid.local.fields.NetId = failedLocal
    assert.equal(findLocalPlayer(invalid.context, invalid.run), null)
    assert.equal(readNGameState(invalid.context)?.characterId, null)
    assert.equal(readNGameState(invalid.context)?.playerCount, 2)
  }
  for (const missingOrDuplicate of [null, new Native({}), f.live[1]]) {
    const invalid = fixture()
    // The local match is encountered first, before the bad second slot.
    invalid.liveRoster.fields._items = list([invalid.live[1], missingOrDuplicate]).fields._items
    assert.equal(findLocalPlayer(invalid.context, invalid.run), null)
    assert.equal(readPlayers(invalid.context, invalid.run)?.local, null)
  }
  const torn = fixture()
  let version = 0
  Object.defineProperty(torn.liveRoster.fields, '_version', {get: () => ++version})
  assert.equal(findLocalPlayer(torn.context, torn.run), null)
  const backingOnly = fixture()
  backingOnly.live[1].fields['<NetId>k__BackingField'] = backingOnly.guest
  delete backingOnly.live[1].fields.NetId
  assert.equal(findLocalPlayer(backingOnly.context, backingOnly.run)?.getCharacterId(), 'SILENT')
  backingOnly.live[1].fields.NetId = Number(backingOnly.guest)
  assert.equal(findLocalPlayer(backingOnly.context, backingOnly.run), null, 'Never replace an observed malformed ID with a backing value')
  // The actual game initializes NTopBar._player with LocalContext.GetMe.
  // The native bridge may return SteamID64 as imprecise Number; this must
  // not hide the pictured player's deck or substitute a teammate's deck.
  const withTopBar = (x: ReturnType<typeof fixture>, player: Native) => {
    const global = x.run.obj.fields.GlobalUi as Native
    global.fields.TopBar = new Native({_player: player}, 'MegaCrit.Sts2.Core.Nodes.CommonUi.NTopBar')
    return global.fields.TopBar as Native
  }
  const roundedRoster = fixture()
  roundedRoster.local.fields.NetId = Number(roundedRoster.guest)
  roundedRoster.live[0].fields.NetId = Number(roundedRoster.host)
  roundedRoster.live[1].fields.NetId = Number(roundedRoster.guest)
  assert.equal(findLocalPlayer(roundedRoster.context,roundedRoster.run),null)
  withTopBar(roundedRoster,roundedRoster.live[1])
  assert.equal(findLocalPlayer(roundedRoster.context,roundedRoster.run)?.getCharacterId(),'SILENT')
  assert.deepEqual(readPlayers(roundedRoster.context,roundedRoster.run)?.otherCharacterIds,['DEFECT'])
  assert.equal(readNGameState(roundedRoster.context)?.characterId,'SILENT')
  const stages: string[]=[]
  assert.equal(readMultiplayerCheckpointContext(roundedRoster.context,roundedRoster.raw,stage=>stages.push(stage)),null,
    'an exact local UI object is not proof of the entire numeric replay roster')
  assert.deepEqual(stages,['local-identity'])
  const roundedPeer = fixture()
  roundedPeer.live[0].fields.NetId=Number(roundedPeer.host)
  withTopBar(roundedPeer,roundedPeer.live[1])
  stages.length=0
  assert.equal(readMultiplayerCheckpointContext(roundedPeer.context,roundedPeer.raw,stage=>stages.push(stage)),null)
  assert.deepEqual(stages,['roster-identity'])
  const missingLocal = fixture()
  missingLocal.local.fields.NetId=undefined
  missingLocal.local.fields['<NetId>k__BackingField']=new Native({hasValue:true,value:missingLocal.guest})
  assert.equal(findLocalPlayer(missingLocal.context,missingLocal.run)?.getCharacterId(),'SILENT')
  delete missingLocal.local.fields['<NetId>k__BackingField']
  withTopBar(missingLocal,missingLocal.live[1])
  assert.equal(readMultiplayerCheckpointContext(missingLocal.context,missingLocal.raw)?.localId,String(missingLocal.guest))
  const conflicting = fixture()
  withTopBar(conflicting,conflicting.live[0])
  assert.equal(findLocalPlayer(conflicting.context,conflicting.run),null)
  assert.equal(readMultiplayerCheckpointContext(conflicting.context,conflicting.raw),null)
  const duplicateAddress = fixture()
  duplicateAddress.local.fields.NetId=undefined
  withTopBar(duplicateAddress,duplicateAddress.live[1])
  duplicateAddress.liveRoster.fields._items=list([duplicateAddress.live[1],duplicateAddress.live[1]]).fields._items
  assert.equal(findLocalPlayer(duplicateAddress.context,duplicateAddress.run),null)
  const foreign = fixture()
  withTopBar(foreign,new Native({NetId:foreign.guest}))
  assert.equal(findLocalPlayer(foreign.context,foreign.run),null)
  const tornUi = fixture()
  tornUi.local.fields.NetId=undefined
  const topBar=withTopBar(tornUi,tornUi.live[1])
  let topBarReads=0
  Object.defineProperty(topBar.fields,'_player',{get:()=>++topBarReads===1?tornUi.live[1]:tornUi.live[0]})
  assert.equal(findLocalPlayer(tornUi.context,tornUi.run),null)
  for(const count of [3,4]){
    const team=fixture()
    team.local.fields.NetId=Number(team.guest)
    for(let i=2;i<count;i++)team.live.push(new Native({NetId:Number(team.guest),Character:new Native({Id:new Native({Entry:'SILENT'})})}))
    team.live.forEach(player=>player.fields.NetId=Number(team.guest))
    Object.assign(team.liveRoster.fields,list(team.live).fields)
    withTopBar(team,team.live[count-1])
    assert.equal(findLocalPlayer(team.context,team.run)?.baseAddress,team.live[count-1].getBaseAddress())
  }

  const oversized = fixture()
  oversized.liveRoster.fields._size = 1000000
  assert.equal(findLocalPlayer(oversized.context, oversized.run), null)
  const throwing = fixture()
  Object.defineProperty(throwing.live[0].fields, 'NetId', {get: () => { throw new Error('native read failed') }})
  assert.equal(readPlayers(throwing.context, throwing.run)?.local, null)

  const solo = fixture()
  solo.live[1].fields.NetId = 0
  Object.assign(solo.liveRoster.fields, list([solo.live[1]]).fields)
  for (const [id, expected] of [[0, 'SILENT'], [null, 'SILENT'],
    [new Native({hasValue: false, value: 7}), 'SILENT'],
    [1, null], [Number(f.guest), null], [{}, null]]) {
    solo.local.fields.NetId = id
    assert.equal(readNGameState(solo.context)?.characterId, expected)
  }

  const rounded = fixture()
  ;(rounded.entries[1].fields.playerChoiceResult as Native).fields.playerId = Number(rounded.host)
  const choice = readSeatProbe(rounded.context, rounded.raw)
  assert.equal(choice.status === 'multiplayer' && choice.events[1].choiceTarget, 'unknown')

  for (const mutate of [
    (x: typeof f) => { x.live[0].fields.NetId = x.guest },
    (x: typeof f) => { x.local.fields.NetId = 8n },
    (x: typeof f) => { x.local.fields.NetId = Number(x.guest) },
    (x: typeof f) => {
      let reads = 0
      Object.defineProperty(x.live[0].fields, 'NetId', {get: () => ++reads === 1 ? x.host : x.guest})
    },
    (x: typeof f) => {
      let reads = 0
      Object.defineProperty(x.eventList.fields, '_version', {get: () => ++reads})
    }
  ]) {
    const invalid = fixture()
    mutate(invalid)
    assert.equal(readSeatProbe(invalid.context, invalid.raw).status, 'malformed')
  }
  assert.equal(readSeatProbe(f.context, {...f.raw, gitCommit: 'unsupported'}).status, 'unavailable')

  const many = fixture()
  many.entries.push(...Array.from({length: 16}, () => many.entries[0]))
  many.eventList.fields._size = many.raw.eventCount = many.entries.length
  ;(many.eventList.fields._items as {length: number}).length = many.entries.length
  const tail = readSeatProbe(many.context, many.raw)
  assert.ok(tail.status === 'multiplayer' && tail.truncated)
  assert.equal(tail.events.length, 16)
  assert.equal(tail.events[0].index, 3)

  const gate = new SeatProbeGate()
  assert.equal(gate.shouldSample(false, true, 'first', 0), false)
  assert.equal(gate.shouldSample(true, false, 'first', 0), false)
  assert.equal(gate.shouldSample(true, true, 'first', 0), true)
  assert.equal(gate.shouldSample(true, true, 'first', 749), false)
  for (let sample = 1; sample < 8; sample++) assert.equal(gate.shouldSample(true, true, 'first', sample * 750), true)
  assert.equal(gate.shouldSample(true, true, 'first', 6000), false)
  assert.equal(gate.shouldSample(true, true, 'second', 6000), true)
  console.log('Seat probe and production player resolution: exact UInt64, incomplete/torn rosters, solo fallback and whitelist logging passed.')
}
