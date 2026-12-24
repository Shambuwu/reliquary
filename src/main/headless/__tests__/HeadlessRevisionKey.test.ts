import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { CombatReplayAccumulator, isImmutableReplayPrefix } from '../../scry/combatReplayAccumulator'
import type { RawSnapshot } from '../../scry/readerProtocol'
import type { RawCombatReplay, RawCombatReplayEvent } from '../../scry/readers'
import type { LiveRunSaveResult } from '../../scry/currentRunSaveReader'
import { HeadlessRevisionKey, type HeadlessRevisionCheckpoint } from '../HeadlessRevisionKey'
import { buildHeadlessLiveState } from '../LiveCombatState'
import { snapshot } from './LiveCombatState.test'

function replayEvent(index: number, picked = index % 3): RawCombatReplayEvent {
  return {
    index, kind: 'player-choice', actionType: null, playerId: '1',
    modelId: null, cardIndex: null, targetId: null, targetPlayerId: null,
    potionIndex: null, enqueuedInCombat: null, potionSlotIndex: null,
    wasEnqueuedInCombat: null, combatRound: Math.floor(index / 10) + 1,
    hookId: null, gameActionType: null, actionId: null,
    choiceId: index, choiceType: 6, choicePlayerId: '1',
    choiceIndexes: [picked], choiceCombatCardIndexes: null,
    choiceDeckCardIndexes: null, choiceCanonicalCardIds: null, complete: true
  }
}

function delta(events: RawCombatReplayEvent[], count = events.length, from = 0, reset = true): RawCombatReplay {
  return {
    status: 'recording', replayToken: 'fixture-token', version: 'v0.115.0',
    gitCommit: '5b7e59a8', modelIdHash: 123,
    checkpointPresent: true, headerComplete: true, checkpointStartTime: 12345,
    checkpointActIndex: 0, checkpointPlayerCount: 1, checkpointHasPreFinishedRoom: false,
    runStartTime: 12345, choiceIds: [1], nextActionId: 15, nextChecksumId: 20,
    nextHookId: 10, rewardIds: [2], eventCount: count, eventsFrom: from, events,
    deltaComplete: true, replayReset: reset, checksumCount: 0, diag: null
  }
}
function checkpoint(count: number) {
  const acc = new CombatReplayAccumulator()
  const rawDelta = delta(Array.from({ length: count }, (_, i) => replayEvent(i)))
  const replay = acc.apply(rawDelta).state
  const raw = snapshot()
  raw.combatReplay = delta([], count, count, false)
  const save: LiveRunSaveResult = {
    status: 'matched', startTime: 12345, actIndex: 0, playerCount: 1,
    hasPreFinishedRoom: false, saveJson: '{"fixture":"local","start_time":12345}',
    sizeBytes: 39, mtimeMs: 100, diag: null
  }
  return { acc, replay, save, raw }
}

/** Exact pre-change key implementation, used only to reproduce and profile. */
function oldKey({ replay }: HeadlessRevisionCheckpoint, raw: RawSnapshot): string {
  const rawReplay = raw.combatReplay
  const liveState = buildHeadlessLiveState(raw)
  const signature = JSON.stringify({
    replayToken: replay.replayToken,
    replayVersion: replay.version,
    replayCommit: replay.gitCommit,
    replayModelIdHash: replay.modelIdHash,
    replayEventCount: replay.eventCount,
    replayEvents: replay.events,
    replayHeader: {
      nextActionId: replay.nextActionId, nextChecksumId: replay.nextChecksumId,
      nextHookId: replay.nextHookId, choiceIds: replay.choiceIds, rewardIds: replay.rewardIds
    },
    rawReplay: rawReplay ? {
      replayToken: rawReplay.replayToken, eventCount: rawReplay.eventCount,
      deltaComplete: rawReplay.deltaComplete
    } : null,
    liveState: liveState.ok ? liveState.state : { invalid: liveState.reason }
  })
  let hash = 0x811c9dc5
  for (let i=0;i<signature.length;i++) {
    hash ^= signature.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return replay.replayToken + ':' + replay.eventCount + ':' + (hash>>>0).toString(16).padStart(8,'0')
}

export function runHeadlessRevisionKeyTests(): void {
  const {acc,replay,save,raw} = checkpoint(3)
  const keyer = new HeadlessRevisionKey()
  const check = { replay, save }
  const key = keyer.key(check,raw)!
  assert.ok(key)
  assert.equal(keyer.key(null,raw),null)
  assert.equal(keyer.key(check,null),null)
  assert.ok(Object.isFrozen(replay.events) && Object.isFrozen(replay.events[0]) &&
    Object.isFrozen(replay.events[0].choiceIndexes))
  assert.ok(isImmutableReplayPrefix(replay.events))
  // Stable incremental raw polls reuse one immutable array.
  const unchanged = acc.apply(delta([],3,3,false))
  assert.equal(unchanged.changed,false)
  assert.equal(unchanged.state.events,replay.events)
  assert.equal(keyer.key({replay:unchanged.state,save},structuredClone(raw)),key)
  // Instrument actual JSON.stringify at this boundary, not a surrogate model:
  // a warmed immutable prefix never serializes a second time on unchanged polls.
  const stringify = JSON.stringify
  let fullPrefixes = 0
  JSON.stringify = ((value: unknown,...args: any[]) => {
    if (value === replay.events) fullPrefixes++
    return (stringify as (...values:any[])=>string)(value,...args)
  }) as typeof JSON.stringify
  try {
    const freshKeyer=new HeadlessRevisionKey()
    for(let i=0;i<10;i++) assert.equal(freshKeyer.key(check,structuredClone(raw)),key)
    assert.equal(fullPrefixes,1,'immutable event array serialized once across ten polls')
  } finally { JSON.stringify=stringify }
  // Existing readiness/key collision, even with no mutation to the prefix.
  const incomplete = {...replay, status:'incomplete' as const, complete:false, headerComplete:false}
  assert.equal(oldKey({replay:incomplete,save},raw),oldKey(check,raw),'old hash ignored readiness')
  assert.notEqual(keyer.key({replay:incomplete,save},raw),key,'in-flight complete result invalidated')
  assert.notEqual(keyer.key({replay:{...replay,checkpointPlayerCount:2},save},raw),key)
  assert.notEqual(keyer.key({replay,save:{...save,status:'mismatch'}},raw),key)
  const changedSave = {...save,saveJson:save.saveJson!.replace('local','other')}
  assert.equal(oldKey({replay,save:changedSave},raw),oldKey(check,raw),'old key ignored restore bytes')
  assert.notEqual(keyer.key({replay,save:changedSave},raw),key,'same metadata different save invalidates')
  assert.equal(keyer.key({replay,save:{...save}},raw),key,'equivalent save bytes retain revision')
  const reusable={...save}
  assert.equal(keyer.key({replay,save:reusable},raw),key)
  reusable.saveJson=changedSave.saveJson
  assert.notEqual(keyer.key({replay,save:reusable},raw),key,'changed string on reused wrapper is not cached')
  // Mutable raw projections are recalculated; do not cache by raw-object ref.
  const live = structuredClone(raw)
  assert.equal(keyer.key(check,live),key)
  live.enemies!.player!.energy = 2
  assert.notEqual(keyer.key(check,live),key)
  live.enemies!.player!.energy = raw.enemies!.player!.energy
  assert.equal(keyer.key(check,live),key)
  live.pile!.hand.reverse()
  assert.notEqual(keyer.key(check,live),key)
  live.pile!.hand.reverse()
  live.readFailures={pile:true}
  assert.notEqual(keyer.key(check,live),key)
  const tornRaw=structuredClone(raw)
  tornRaw.combatReplay!.headerComplete=false
  assert.notEqual(keyer.key(check,tornRaw),key)
  tornRaw.combatReplay!.headerComplete=true
  tornRaw.combatReplay!.deltaComplete=false
  assert.notEqual(keyer.key(check,tornRaw),key)
  // Reset with identical counts but different payload replaces the prefix;
  // identical reread is semantically stable.
  const reread=acc.apply(delta([replayEvent(0),replayEvent(1),replayEvent(2)]))
  assert.equal(reread.changed,false)
  assert.equal(keyer.key({replay:reread.state,save},raw),key)
  const corrected=acc.apply(delta([replayEvent(0),replayEvent(1,9),replayEvent(2)]))
  assert.equal(corrected.changed,true)
  assert.notEqual(corrected.state.events,replay.events)
  assert.notEqual(keyer.key({replay:corrected.state,save},raw),key)
  const appended=acc.apply(delta([replayEvent(3)],4,3,false))
  const rawAppended=structuredClone(raw)
  rawAppended.combatReplay!.eventCount=4
  const appendKey=keyer.key({replay:appended.state,save},rawAppended)
  assert.notEqual(appendKey,key)
  assert.equal(appendKey,new HeadlessRevisionKey().key({replay:appended.state,save},rawAppended),'incremental prefix equals full fallback when predecessor digest is absent')
  const sameCorrectedPlusAppend = new CombatReplayAccumulator().apply(delta([
    replayEvent(0),replayEvent(1,9),replayEvent(2),replayEvent(3)
  ])).state
  assert.equal(appendKey,keyer.key({replay:sameCorrectedPlusAppend,save},rawAppended),'same payload from separately reset full prefix gives same digest')
  // An empty prefix and a multi-event batch must handle separators exactly.
  const empty=checkpoint(0)
  const appendKeyer=new HeadlessRevisionKey()
  appendKeyer.key({replay:empty.replay,save},empty.raw)
  const extra=[replayEvent(0),{...replayEvent(1),choiceCanonicalCardIds:['UNICODE_☃','quote"','slash\\','\ud800']}]
  const full=empty.acc.apply(delta(extra,2,0,false)).state
  empty.raw.combatReplay!.eventCount=2
  let fullCount=0
  JSON.stringify=((value:unknown,...args:any[])=>{
    if(value===full.events) fullCount++
    return (stringify as (...values:any[])=>string)(value,...args)
  }) as typeof JSON.stringify
  try {
    const actual=appendKeyer.key({replay:full,save},empty.raw)
    assert.equal(fullCount,0,'proven append does not serialize the entire prefix')
    assert.equal(actual,new HeadlessRevisionKey().key({replay:full,save},empty.raw),'multi-event and escaped Unicode payload matches full JSON fallback')
  } finally { JSON.stringify=stringify }
  const currentIdentity=structuredClone(raw)
  currentIdentity.nGame!.characterId='REGENT'
  assert.notEqual(keyer.key(check,currentIdentity),key,'live character change cannot accept a result for a different identity')
  // Do not assume caller-created arrays or shallow-frozen graphs immutable.
  const mutable=structuredClone(replay)
  assert.equal(keyer.key({replay:mutable,save},raw),key)
  mutable.events[0].choiceIndexes![0]=19
  assert.notEqual(keyer.key({replay:mutable,save},raw),key)
  const shallow=structuredClone(replay)
  Object.freeze(shallow.events)
  assert.equal(isImmutableReplayPrefix(shallow.events),false)
  assert.equal(keyer.key({replay:shallow,save},raw),key)
  shallow.events[0].choiceIndexes![0]=19
  assert.notEqual(keyer.key({replay:shallow,save},raw),key)
  const shallowEvent=replayEvent(0)
  Object.freeze(shallowEvent) // its nested list is deliberately NOT frozen yet
  const accepted=new CombatReplayAccumulator().apply(delta([shallowEvent])).state
  assert.ok(isImmutableReplayPrefix(accepted.events) && Object.isFrozen(accepted.events[0].choiceIndexes))
  console.log('Replay key: immutable cache, exact content/reset, readiness, save identity, live projection and mutable fallback passed.')
}

function median(values: number[]) { return values.sort((a,b)=>a-b)[Math.floor(values.length/2)]! }

/** Synthetic, production-entrypoint benchmark. No live-game/FPS claims. */
export function profileHeadlessRevisionKeys(): void {
  const rows=[]
  for (const events of [50, 500, 2500, 10000]) {
    const {acc,replay,save,raw}=checkpoint(events)
    const inputs=Array.from({length:100},(_,i)=>{
      const state=structuredClone(raw)
      state.enemies!.player!.block=i%25
      return state
    })
    const check={replay,save}
    // The pre-change accumulator returned plain mutable arrays. Clone once
    // OUTSIDE the timing so the baseline doesn't pay for frozen object shapes.
    const original={replay:structuredClone(replay),save}
    const keyer=new HeadlessRevisionKey()
    const oldCold=performance.now()
    const warmOld=oldKey(original,inputs[0])
    const oldFirst=performance.now()-oldCold
    const tCold=performance.now()
    const warmNew=keyer.key(check,inputs[0])
    const cold=performance.now()-tCold
    // Warm both algorithms then alternate batches to reduce JIT bias.
    for(const input of inputs.slice(0,8)){oldKey(original,input);keyer.key(check,input)}
    const a:number[]=[];const b:number[]=[]
    function time(fn:(input:RawSnapshot)=>string|null) {
      const t=performance.now()
      let last:string|null=null
      for(const input of inputs) last=fn(input)
      assert.ok(last)
      return (performance.now()-t)/inputs.length
    }
    for(let i=0;i<3;i++){
      if(i%2===0){a.push(time(x=>oldKey(original,x)));b.push(time(x=>keyer.key(check,x)))}
      else {b.push(time(x=>keyer.key(check,x)));a.push(time(x=>oldKey(original,x)))}
    }
    assert.ok(warmOld && warmNew)
    const appendOld:number[]=[]; const appendNew:number[]=[]
    for(let n=0;n<9;n++){
      const index=events+n
      const next=acc.apply(delta([replayEvent(index)],index+1,index,false)).state
      const changed={replay:next,save}
      const oldChanged={replay:structuredClone(next),save}
      const nextRaw=structuredClone(raw)
      nextRaw.combatReplay!.eventCount=index+1
      // Alternate order for newly changed prefixes. Both implementations
      // include the same live projection; accumulator append is outside timing.
      const ms=(fn:()=>string|null)=>{const a=performance.now();assert.ok(fn());return performance.now()-a}
      if(n%2===0){appendOld.push(ms(()=>oldKey(oldChanged,nextRaw)));appendNew.push(ms(()=>keyer.key(changed,nextRaw)))}
      else {appendNew.push(ms(()=>keyer.key(changed,nextRaw)));appendOld.push(ms(()=>oldKey(oldChanged,nextRaw)))}
    }
    rows.push({events,bytes:Buffer.byteLength(JSON.stringify(replay.events)),old_ms:median(a),
      new_ms:median(b),old_first_ms:oldFirst,new_first_ms:cold,old_append_ms:median(appendOld),new_append_ms:median(appendNew)})
  }
  console.log(JSON.stringify({profile:'100 synthetic fresh live projections per batch, 3 batch median; old mutable/new immutable equal-content prefix; 9 changed prefix median (append/clone outside timing)',node:process.version,rows},null,2))
}
