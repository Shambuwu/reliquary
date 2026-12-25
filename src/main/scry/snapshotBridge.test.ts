import assert from 'node:assert/strict'
import { projectNativeCheckpoint, projectImmutableCheckpoint, OMITTED_LOCALIZATION_VARIABLE } from './nativeCheckpoint'
import { replayEvent } from './readers'
import { CombatReplayEventModel } from './models'
import { fullFixture } from './nativeCheckpoint.test'
import { decodeSnapshotReply, matchSnapshotCandidate, snapshotNode, SnapshotCaptureBudget, SnapshotBridge } from './snapshotBridge'
import { parseCheckpointJson } from '../headless/parseCheckpointJson'
import { twoSeatCheckpoint } from '../headless/twoSeatCheckpoint'
import type { RawCombatReplay } from './readers'
import type { CoopObjectContext } from './seatProbe'

function node(type:string,fields:Record<string,unknown>){return {$type:type,$fields:fields}}
function encode(v:any):any{
  if(typeof v==='bigint')return v.toString()
  if(v===null||typeof v!=='object')return v
  if(v.values&&typeof v.getClassName==='function')return node(v.getClassName(),Object.fromEntries(
    Object.entries(v.values).map(([k,x])=>[k,encode(x)])))
  if(typeof v.at==='function'&&typeof v.length==='number')return {$array:Array.from({length:v.length},(_,i)=>encode(v.at(i)))}
  throw Error('Unsupported fixture node')
}
function raw(token:string,count:number,events:number):RawCombatReplay{
  return {status:'recording',replayToken:token,version:'v0.115.0',gitCommit:'5b7e59a8',
    modelIdHash:42,checkpointPresent:true,headerComplete:true,checkpointStartTime:77,checkpointActIndex:0,
    checkpointPlayerCount:count,checkpointHasPreFinishedRoom:false,runStartTime:77,
    choiceIds:Array(count).fill(0),rewardIds:Array(count).fill(0),nextActionId:1,nextChecksumId:9,nextHookId:2,
    eventCount:events,eventsFrom:0,events:[],deltaComplete:false,replayReset:true,checksumCount:1,
    diag:'native 64-bit replay owner unreadable'}
}
function observed(r:RawCombatReplay,p: any,addresses:string[]):CoopObjectContext{
  return {replayToken:r.replayToken!,eventCount:r.eventCount,
    localAddress:addresses[p.liveOrder.indexOf(p.localSeat)]!,
    live:addresses.map((address,i)=>{const m=p.metrics[p.liveOrder[i]];return {address,currentHp:m.currentHp,
      maxHp:m.maxHp,block:m.block,energy:m.energy,maxEnergy:m.maxEnergy,stars:m.stars}})}
}
function proofReply(r:RawCombatReplay,roster:string[],checkpoint:unknown,events:unknown[]){
  const p={localId:roster[1],saveOwner:'guest',savedRoster:roster,localSeat:1,liveOrder:[1,0],
    replayToken:r.replayToken,eventCount:r.eventCount,metrics:[{seat:0,currentHp:52,maxHp:80,block:0,energy:3,maxEnergy:3,stars:0},
      {seat:1,currentHp:19,maxHp:80,block:2,energy:2,maxEnergy:3,stars:0}],checksums:[{id:9,checksum:0xffffffff}]}
  return {status:'observed',replayToken:r.replayToken,eventCount:r.eventCount,version:r.version,commit:r.gitCommit,
    runStartTime:r.runStartTime,actIndex:r.checkpointActIndex,playerCount:r.checkpointPlayerCount,
    modelIdHash:r.modelIdHash,nextActionId:r.nextActionId,nextHookId:r.nextHookId,nextChecksumId:r.nextChecksumId,
    choiceIds:r.choiceIds,rewardIds:r.rewardIds,checksumCount:r.checksumCount,
    checkpointAddress:'12345',liveAddresses:['111','222'],proof:p,checkpoint,events}
}
export function runSnapshotBridgeTests(){
  const budget=new SnapshotCaptureBudget()
  assert.ok(budget.canStart('combat','state-1',0))
  budget.started(0);budget.settled('combat','state-1',1700,'checkpoint:AncientChoiceHistoryEntry.TextKey:field')
  assert.equal(budget.canStart('combat','state-2',5000),false,'immutable failures do not retry even on a new observation')
  assert.equal(budget.blockedReason('combat','state-2'),'checkpoint:AncientChoiceHistoryEntry.TextKey:field')
  assert.equal(budget.canStart('next-combat','state-1',6000),false,'global cooldown survives reset')
  assert.ok(budget.canStart('next-combat','state-1',22000))
  budget.started(22000);budget.settled('next-combat','state-1',23500,'projection-or-fence')
  assert.equal(budget.canStart('next-combat','state-1',40000),false)
  assert.ok(budget.canStart('next-combat','state-1',43500))
  budget.started(43500);budget.settled('next-combat','state-1',45000,'projection-or-fence')
  assert.equal(budget.canStart('next-combat','state-1',45001),false,'bounded retry for unchanged observation')
  assert.equal(budget.blockedReason('next-combat','state-1'),'projection-or-fence')
  assert.equal(budget.canStart('next-combat','state-2',60000),false,'new observation cannot bypass global cooldown')
  assert.ok(budget.canStart('next-combat','state-2',65000),'new observation resumes after transient failures')
  budget.started(65000);budget.settled('next-combat','state-2',66500,null)
  assert.equal(budget.canStart('next-combat','state-3',72999),false)
  assert.ok(budget.canStart('next-combat','state-3',73000))
  budget.started(73000);budget.settled('next-combat','state-3',85000,'capture-timeout-or-size')
  assert.equal(budget.canStart('next-combat','state-4',200000),false,'timeout remains encounter-wide')
  assert.ok(budget.canStart('third-combat','state-1',200000))

  const {run,p1,p2}=fullFixture()
  const roster=[String(p1.values.NetId),String(p2.values.NetId)]
  const r=raw('0x1234',2,1)
  const event=node('MegaCrit.Sts2.Core.Multiplayer.Replay.CombatReplayEvent',{eventType:1,playerId:roster[1],
    action:node('MegaCrit.Sts2.Core.GameActions.NetPlayCardAction',{card:node('NetCombatCard',{CombatCardIndex:2}),
      modelId:node('ModelId',{Entry:'STRIKE'}),targetId:3})})
  const reply=proofReply(r,roster,encode(run),[event])
  const projected=projectNativeCheckpoint(snapshotNode(reply.checkpoint))
  assert.equal(projected.status,'observed',projected.status==='incomplete'?projected.field:'')
  assert.deepEqual(projectImmutableCheckpoint(snapshotNode(reply.checkpoint)),projected,'immutable and native projections must match byte-for-byte')
  assert.equal(projectImmutableCheckpoint(snapshotNode(node('bad',{}))).status,'incomplete')
  assert.ok(replayEvent(new CombatReplayEventModel(snapshotNode(event)),0).complete)
  const result=decodeSnapshotReply(r,reply,null)
  assert.ok(result)
  assert.equal(result!.candidate.proof.source,'snapshot')
  assert.equal(result!.candidate.proof.localId,roster[1])
  assert.equal(result!.candidate.replay.events[0]!.playerId,roster[1])
  const decoded=parseCheckpointJson(result!.candidate.checkpoint.json)
  assert.equal(decoded.players[0].net_id,roster[0])
  assert.equal(decoded.rng.rngs.up_front.s0,'18446744073709551615')
  const obj=observed(r,reply.proof,reply.liveAddresses)
  const pausedBridge=new SnapshotBridge()
  let reads=0,kills=0
  pausedBridge.readNativeWhenIdle(()=>reads++)
  assert.equal(reads,1)
  ;(pausedBridge as any).child={kill:()=>{kills++}}
  for(let i=0;i<16;i++)pausedBridge.readNativeWhenIdle(()=>reads++)
  assert.equal(reads,1,'no native polls while a four-second synthetic capture is active')
  pausedBridge.pauseCapture()
  assert.equal(kills,1)
  assert.equal(pausedBridge.captureInFlight,true,'kill request is not process exit')
  pausedBridge.readNativeWhenIdle(()=>reads++)
  assert.equal(reads,1)
  ;(pausedBridge as any).child=null
  pausedBridge.readNativeWhenIdle(()=>reads++)
  assert.equal(reads,2,'fresh native observation resumes after close')
  pausedBridge.pauseCapture()
  assert.equal(pausedBridge.observe(r,obj,1,'fixture',0,false),null)
  assert.equal(pausedBridge.observe(r,obj,1,'fixture',1500,false),null)
  assert.equal(pausedBridge.stage,null,'no snapshot starts while co-op replay is busy')
  assert.ok(matchSnapshotCandidate(r,obj,result!.candidate))
  assert.equal(matchSnapshotCandidate({...r,eventCount:2},obj,result!.candidate),null)
  assert.equal(matchSnapshotCandidate({...r,checksumCount:2},obj,result!.candidate),null)
  assert.equal(matchSnapshotCandidate(r,{...obj,localAddress:'222'},result!.candidate),null)
  const otherMetric={...obj,live:obj.live.map((m,i)=>i===1?{...m,block:m.block+1}:m)}
  assert.equal(matchSnapshotCandidate(r,otherMetric,result!.candidate),null)
  assert.equal(matchSnapshotCandidate(r,{...obj,live:obj.live.map((m,i)=>i===1?{...m,address:'333'}:m)},result!.candidate),null)
  assert.equal(decodeSnapshotReply(r,{...reply,proof:{...reply.proof,localId:Number(roster[1])}},null),null)
  assert.equal(decodeSnapshotReply(r,{...reply,events:[node('fake',{eventType:1,playerId:'5',action:node('bad',{})})]},null),null)
  assert.equal(decodeSnapshotReply(r,{...reply,checkpoint:null},null),null)
  assert.ok(decodeSnapshotReply(r,{...reply,checkpoint:null},result!.saved))
  assert.equal(decodeSnapshotReply(r,{...reply,checkpoint:null,checkpointAddress:'12346'},result!.saved),null)
  assert.equal(decodeSnapshotReply(r,{...reply,modelIdHash:43},null),null)
  assert.throws(()=>snapshotNode({$type:'arbitrary',group:'invalid'}))
  assert.equal(snapshotNode(node('Reliquary.Projected.OmittedLocalizationVariable',{})),OMITTED_LOCALIZATION_VARIABLE)
  assert.throws(()=>snapshotNode(node('Reliquary.Projected.OmittedLocalizationVariable',{unexpected:true})))
  console.log('Private snapshot reply: lossless checkpoint/event decoder, exact independent live pointer and metrics, stale/invalid rejection, immutable checkpoint cache passed.')
}

/** Actual Windows PSS result from the production C# GameSnapshot.Read on
 * the test's own source-shaped synthetic process; no game/files involved. */
export function runWindowsSnapshotIntegration(reply: any){
  const r=raw(reply.replayToken,3,6)
  const projected=projectNativeCheckpoint(snapshotNode(reply.checkpoint))
  assert.equal(projected.status,'observed',projected.status==='incomplete'?projected.field:'')
  assert.ok(Array.isArray(reply.events) && replayEvent(new CombatReplayEventModel(snapshotNode(reply.events[0])),0).complete)
  const result=decodeSnapshotReply(r,reply,null)
  assert.ok(result,'production typed snapshot reply must pass the existing checkpoint and replay decoder')
  const candidate=result!.candidate
  assert.equal(candidate.proof.localId,'76561198000000001')
  assert.equal(candidate.proof.localSeat,1)
  assert.equal(candidate.proof.savedRoster[0],'76561198000000000')
  assert.equal(candidate.proof.savedRoster[2],'18446744073709551615')
  assert.equal(candidate.replay.events[0]!.cardIndex,2)
  assert.equal(candidate.replay.events[1]!.targetPlayerId,'76561198000000001')
  assert.equal(candidate.replay.events[2]!.choicePlayerId,'76561198000000000')
  assert.equal(candidate.replay.events[3]!.choiceCombatCardIndexes?.[0],2)
  assert.equal(candidate.replay.events[4]!.hookId,2)
  assert.equal(candidate.replay.events[5]!.actionId,4)
  const parsed=parseCheckpointJson(candidate.checkpoint.json)
  assert.equal(parsed.players[2].net_id,'18446744073709551615')
  assert.equal(parsed.players[0].rng.seed,'9007199254740993')
  assert.ok(twoSeatCheckpoint(candidate.checkpoint.json,candidate.replay,candidate.proof.savedRoster,candidate.proof.localId,42))
  // The host consumes the untouched JSON; the metadata parser only retains
  // roster/RNG tokens. Check the original history token independently.
  assert.match(candidate.checkpoint.json,/"player_id":76561198000000001(?:[,}])/)
  assert.match(candidate.checkpoint.json,/"TextKey":"PRECISE_SCISSORS"/)
  const projectedRaw=JSON.parse(candidate.checkpoint.json)
  const vars=projectedRaw.map_point_history[0][0].player_stats[0].event_choices[0].variables
  assert.deepEqual(Object.keys(vars).sort(),['amount','baseDynamic','derivedString','flag','nullableString','plain','stringDynamic'].sort())
  assert.equal(vars.baseDynamic.type,'BaseDynamic');assert.equal(vars.baseDynamic.decimal_value,-4.25)
  assert.equal(vars.derivedString.type,'DynamicString');assert.equal(vars.derivedString.string_value,'derived-label')
  assert.equal(vars.nullableString.string_value,null)
  assert.equal(vars.amount.decimal_value,1.23)
  assert.equal(parsed.visited_map_coords[0].col,2)
  assert.ok(matchSnapshotCandidate(r,observed(r,reply.proof,reply.liveAddresses),candidate))
  console.log('WINDOWS_COOP_SNAPSHOT_INTEGRATION: PASS actual C# typed game graph → private TS replay/checkpoint admission.')
}
