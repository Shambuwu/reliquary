import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { CombatReplayEventModel } from './models'
import { projectImmutableCheckpoint, OMITTED_LOCALIZATION_VARIABLE, type GuestNativeCheckpoint } from './nativeCheckpoint'
import { replayEvent, type RawCombatReplay } from './readers'
import { exactObjectAddress, type CoopObjectContext, type MultiplayerCheckpointContext } from './seatProbe'

type Obj = Record<string, unknown>
const object = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v)
const integer = (v: unknown, min=0, max=0x7fffffff): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v>=min && v<=max
const exactId = (v: unknown): v is string => {
  if(typeof v!=='string'||!/^(?:0|[1-9][0-9]{0,19})$/.test(v))return false
  try{return BigInt(v)<=0xffffffffffffffffn}catch{return false}
}
const same = (a: unknown,b: unknown) => JSON.stringify(a)===JSON.stringify(b)
const MAX_CAPTURE_BYTES=32*1024*1024

/** Immutable typed fields returned by the snapshot bridge. Reuse the same
 * Scry-compatible native projector and replay decoders instead of copying
 * their schema, nullable or action-union semantics into a second TS parser.
 * This module is used only by the forked reader (no main bundle imports). */
export function snapshotNode(v:unknown):unknown {
  if(v===null||typeof v==='string'||typeof v==='boolean'||
    (typeof v==='number'&&Number.isFinite(v)))return v
  if(!object(v))throw new Error('Invalid snapshot node')
  if(Object.hasOwn(v,'$array')){
    const cells=v.$array
    if(!Array.isArray(cells)||cells.length>16384)throw new Error('Invalid snapshot array')
    return {get length(){return cells.length},at(i:number){return integer(i,0,cells.length-1)?snapshotNode(cells[i]):undefined}}
  }
  const type=v.$type,fields=v.$fields
  if(typeof type!=='string'||type.length>1024||!object(fields))throw new Error('Invalid snapshot object')
  if(type==='Reliquary.Projected.OmittedLocalizationVariable'){
    if(Object.keys(fields).length!==0)throw new Error('Invalid localization omission')
    return OMITTED_LOCALIZATION_VARIABLE
  }
  return {
    getClassName:()=>type,
    get(key:string){if(!Object.hasOwn(fields,key))throw new Error('Missing snapshot field');return snapshotNode(fields[key])}
  }
}

interface SavedCapture { headerKey:string; address:string; roster:string[]; json:string }
interface Candidate {
  headerKey:string
  replay:RawCombatReplay
  checkpoint:GuestNativeCheckpoint
  proof:MultiplayerCheckpointContext
  liveAddresses:string[]
}
interface Accepted { replay:RawCombatReplay; checkpoint:GuestNativeCheckpoint; proof:MultiplayerCheckpointContext }
const headerKey=(r:RawCombatReplay)=>JSON.stringify([r.replayToken,r.version,r.gitCommit,r.modelIdHash,r.runStartTime,
  r.checkpointActIndex,r.checkpointPlayerCount,r.checkpointHasPreFinishedRoom,r.nextActionId,r.nextHookId,
  r.nextChecksumId,r.choiceIds,r.rewardIds])

/** Validate the private result against the request-bound, independently
 * observed native header. Later admission also requires the current live
 * object fence and every team metric to agree. No data leaves this process
 * except the existing private replay/checkpoint tap. */
export function decodeSnapshotReply(raw:RawCombatReplay,response:unknown,saved:SavedCapture|null):
  {candidate:Candidate;saved:SavedCapture}|null {
  try {
    if(!object(response)||response.status!=='observed'||raw.status!=='recording'||!raw.headerComplete||
       raw.version!=='v0.115.0'||raw.gitCommit!=='5b7e59a8'||raw.replayToken===null||raw.checkpointPlayerCount===null||
       raw.checkpointPlayerCount<2||raw.checkpointPlayerCount>4||raw.checkpointHasPreFinishedRoom!==false||
       response.replayToken!==raw.replayToken||response.eventCount!==raw.eventCount||response.version!==raw.version||
       response.commit!==raw.gitCommit||response.modelIdHash!==raw.modelIdHash||response.runStartTime!==raw.runStartTime||
       raw.runStartTime!==raw.checkpointStartTime||response.actIndex!==raw.checkpointActIndex||
       response.playerCount!==raw.checkpointPlayerCount||response.checksumCount!==raw.checksumCount||
       response.nextActionId!==raw.nextActionId||response.nextHookId!==raw.nextHookId||
       response.nextChecksumId!==raw.nextChecksumId||!same(response.choiceIds,raw.choiceIds)||!same(response.rewardIds,raw.rewardIds))
      return null
    const p=response.proof,addresses=response.liveAddresses
    const count=raw.checkpointPlayerCount
    if(!object(p)||!exactId(p.localId)||(p.saveOwner!=='host'&&p.saveOwner!=='guest')||
       !Array.isArray(p.savedRoster)||p.savedRoster.length!==count||!p.savedRoster.every(exactId)||
       new Set(p.savedRoster).size!==count||!integer(p.localSeat,0,count-1)||p.savedRoster[p.localSeat]!==p.localId||
       !Array.isArray(p.liveOrder)||p.liveOrder.length!==count||new Set(p.liveOrder).size!==count||
       !p.liveOrder.every(seat=>integer(seat,0,count-1))||
       !Array.isArray(addresses)||addresses.length!==count||new Set(addresses).size!==count||
       !addresses.every(a=>typeof a==='string'&&exactObjectAddress(a)===a)||
       p.replayToken!==raw.replayToken||p.eventCount!==raw.eventCount||!Array.isArray(p.metrics)||p.metrics.length!==count||
       !Array.isArray(p.checksums)||p.checksums.length!==raw.checksumCount||raw.nextChecksumId===null)return null
    const metrics:MultiplayerCheckpointContext['metrics']=[]
    for(let i=0;i<count;i++){
      const m=p.metrics[i]
      if(!object(m)||m.seat!==i||![m.currentHp,m.maxHp,m.block,m.energy,m.maxEnergy,m.stars].every(x=>integer(x))||
         (m.currentHp as number)>(m.maxHp as number))return null
      metrics.push({seat:i,currentHp:m.currentHp as number,maxHp:m.maxHp as number,block:m.block as number,
        energy:m.energy as number,maxEnergy:m.maxEnergy as number,stars:m.stars as number})
    }
    const checksums:MultiplayerCheckpointContext['checksums']=[]
    for(let i=0;i<p.checksums.length;i++){
      const c=p.checksums[i]
      if(!object(c)||!integer(c.id,0,0xffffffff)||c.id!==raw.nextChecksumId+i||!integer(c.checksum,0,0xffffffff))return null
      checksums.push({id:c.id,checksum:c.checksum})
    }
    if(!Array.isArray(response.events)||response.events.length!==raw.eventCount||raw.eventCount>16384)return null
    const roster=p.savedRoster as string[]
    const events=response.events.map((row,i)=>replayEvent(new CombatReplayEventModel(snapshotNode(row)),i))
    if(events.some(ev=>!ev.complete||ev.kind==='unknown'||
      (ev.kind!=='resume-action'&&!roster.includes(ev.playerId!))||
      (ev.targetPlayerId!==null&&!roster.includes(ev.targetPlayerId))||
      (ev.choicePlayerId!==null&&!roster.includes(ev.choicePlayerId))))return null
    const addr=exactObjectAddress(response.checkpointAddress)
    if(!addr)return null
    const key=headerKey(raw)
    let checkpointJson:string
    if(response.checkpoint===null){
      if(!saved||saved.headerKey!==key||saved.address!==addr||!same(saved.roster,p.savedRoster))return null
      checkpointJson=saved.json
    }else{
      const projection=projectImmutableCheckpoint(snapshotNode(response.checkpoint))
      if(projection.status!=='observed')return null
      checkpointJson=projection.json
    }
    const cached={headerKey:key,address:addr,roster:p.savedRoster.slice(),json:checkpointJson}
    const proof:MultiplayerCheckpointContext={source:'snapshot',localId:p.localId,saveOwner:p.saveOwner,
      savedRoster:p.savedRoster.slice(),liveOrder:p.liveOrder.slice(),localSeat:p.localSeat,
      replayToken:raw.replayToken,eventCount:raw.eventCount,metrics,checksums}
    return {saved:cached,candidate:{headerKey:key,liveAddresses:addresses.slice(),proof,
      replay:{...raw,eventsFrom:0,events,deltaComplete:true,replayReset:true,diag:null},
      checkpoint:{origin:'snapshot-checkpoint',replayToken:raw.replayToken,startTime:raw.checkpointStartTime!,
        eventCount:raw.eventCount,json:checkpointJson}}}
  }catch{return null}
}

export function matchSnapshotCandidate(raw:RawCombatReplay,objects:CoopObjectContext,c:Candidate|null):Accepted|null{
  if(!c||raw.status!=='recording'||!raw.headerComplete||headerKey(raw)!==c.headerKey||
     raw.eventCount!==c.replay.eventCount||raw.checksumCount!==c.replay.checksumCount||
     objects.replayToken!==raw.replayToken||objects.eventCount!==raw.eventCount||
     objects.live.length!==c.liveAddresses.length)return null
  let local=false
  for(let i=0;i<objects.live.length;i++){
    const observed=objects.live[i]!,seat=c.proof.liveOrder[i],metric=c.proof.metrics[seat!]
    if(c.liveAddresses[i]!==observed.address||!metric||
       observed.currentHp!==metric.currentHp||observed.maxHp!==metric.maxHp||
       observed.block!==metric.block||observed.energy!==metric.energy||
       observed.maxEnergy!==metric.maxEnergy||observed.stars!==metric.stars)return null
    if(observed.address===objects.localAddress){
      if(seat!==c.proof.localSeat)return null
      local=true
    }
  }
  return local?{replay:c.replay,checkpoint:c.checkpoint,proof:c.proof}:null
}

/** Global cooldown survives temporary native disconnects, CA toggles and room
 * resets. A deterministic immutable checkpoint failure must never trigger a
 * tight loop of costly process snapshots. Transient failures get one retry
 * per stable observation; a newer valid event/metric fingerprint can recover. */
export class SnapshotCaptureBudget {
  private key:string|null=null
  private observation:string|null=null
  private failures=0
  private fatal:string|null=null
  private transient:string|null=null
  private next=0
  canStart(key:string,observation:string,now:number):boolean {
    if(this.key!==key){this.key=key;this.observation=null;this.fatal=null}
    if(this.observation!==observation){this.observation=observation;this.failures=0;this.transient=null}
    return !this.fatal&&!this.transient&&now>=this.next
  }
  started(now:number){this.next=Math.max(this.next,now+8000)}
  settled(key:string,observation:string,now:number,reason:string|null){
    this.next=Math.max(this.next,now+(reason?20000:5000))
    if(key!==this.key)return
    if(reason?.startsWith('checkpoint:')||reason==='capture-timeout-or-size'){
      this.fatal=reason;return // immutable error/expensive timeout: entire encounter
    }
    if(observation!==this.observation)return
    if(!reason){this.failures=0;this.transient=null;return}
    this.failures++
    if(this.failures>=2)this.transient=reason // only the unchanged observation
  }
  blockedReason(key:string,observation:string){
    if(this.key!==key)return null
    return this.fatal??(this.observation===observation?this.transient:null)
  }
}

/** Start at most one read-only PSS clone on a stable co-op decision, without
 * blocking native polls. Cache the immutable checkpoint for that encounter;
 * newer actions require a fresh exact prefix and matched live roster state.
 * No game data gets logged, no arbitrary process PID outside the game task. */
export class SnapshotBridge {
  constructor(private readonly phase?: (name:string,ms:number)=>void){}
  get captureInFlight(){return this.child!==null}
  readNativeWhenIdle(read:()=>void){if(!this.captureInFlight)read()}

  private timings:Record<string,number>={}
  takeTimings(){const result=this.timings;this.timings={};return result}
  private child:ChildProcessWithoutNullStreams|null=null
  private saved:SavedCapture|null=null
  private candidate:Candidate|null=null
  private stableKey:string|null=null
  private stableSince=0
  private budget=new SnapshotCaptureBudget()
  private generation=0
  private sessionKey:string|null=null
  stage: 'snapshot-capture' | 'snapshot-unavailable' | 'snapshot-rejected' | null = null
  detail: string|null=null
  reset(){
    this.generation++
    this.child?.kill()
    this.saved=null;this.candidate=null
    this.stableKey=null;this.sessionKey=null;this.stage=null;this.detail=null
  }
  pauseCapture(){
    // The previously verified graph/candidate remains usable; no new heavy
    // clone while the main co-op replay worker is actively calculating.
    if(this.child){this.generation++;this.child.kill();if(this.stage==='snapshot-capture')this.stage=null}
  }
  observe(raw:RawCombatReplay,objects:CoopObjectContext,pid:number,gameDir:string,now=Date.now(),allowCapture=true):Accepted|null{
    const session=pid+':'+headerKey(raw)
    if(session!==this.sessionKey){this.reset();this.sessionKey=session}
    const accepted=matchSnapshotCandidate(raw,objects,this.candidate)
    if(accepted){this.stage=null;this.detail=null;return accepted}
    const stable=JSON.stringify([raw.eventCount,raw.checksumCount,objects])
    if(stable!==this.stableKey){this.stableKey=stable;this.stableSince=now;return null}
    if(!allowCapture||this.child||now-this.stableSince<1000)return null
    if(!this.budget.canStart(session,stable,now)){
      const blocked=this.budget.blockedReason(session,stable)
      if(blocked){this.stage='snapshot-rejected';this.detail=blocked}
      return null
    }
    const dotnet=process.env['RELIQUARY_COOP_DOTNET']
    const bridge=process.env['RELIQUARY_COOP_BRIDGE_PATH']
    if(process.platform!=='win32'||!dotnet||!bridge||!existsSync(dotnet)||!existsSync(bridge)){this.stage='snapshot-unavailable';return null}
    this.stage='snapshot-capture';this.detail=null
    this.timings["snapshot-start"]=0
    this.budget.started(now)
    const generation=this.generation
    const cached=this.saved?.headerKey===headerKey(raw)?this.saved:null
    try {
      const child=spawn(dotnet,[bridge],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,DOTNET_CLI_TELEMETRY_OPTOUT:'1'}})
      this.child=child
      const chunks:Buffer[]=[];let size=0,oversized=false
      const timeout=setTimeout(()=>{oversized=true;child.kill()},12_000)
      child.stdout.on('data',(data:Buffer)=>{
        size+=data.length
        if(size>MAX_CAPTURE_BYTES){oversized=true;child.kill();return}
        if(!oversized)chunks.push(data)
      })
      // Never forward native process diagnostics or identifiers.
      let phaseBuffer=''
      const deliveredPhases=new Set<string>()
      child.stderr.on('data',(chunk:Buffer)=>{
        phaseBuffer+=chunk.toString('utf8')
        if(phaseBuffer.length>1024){phaseBuffer='';return}
        const lines=phaseBuffer.split('\n');phaseBuffer=lines.pop()??''
        for(const line of lines){
          const m=/^phase:(snapshot-enter|snapshot-return|clr-ready|graph-complete|snapshot-dispose):([0-9]+(?:\.[0-9]+)?)$/.exec(line.trim())
          if(m&&Number(m[2])<=60000&&generation===this.generation&&!deliveredPhases.has(m[1]!)){
            if(this.phase){this.phase(m[1]!,Number(m[2]));deliveredPhases.add(m[1]!)}
          }
        }
      })
      child.on('error',()=>{oversized=true})
      child.stdin.on('error',()=>{oversized=true})
      child.once('close',code=>{
        clearTimeout(timeout)
        if(this.child===child)this.child=null
        if(generation!==this.generation)return
        if(oversized||code!==0){this.saved=null;this.stage='snapshot-rejected';this.detail=oversized?'capture-timeout-or-size':'bridge-exit';this.budget.settled(session,stable,Date.now(),this.detail);return}
        try{
          const reply:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if(object(reply)&&object(reply.timings)){
            for(const key of ['snapshot-return','clr-ready','graph-complete','snapshot-dispose']){
              const value=reply.timings[key]
              if(!deliveredPhases.has(key)&&typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<60000)this.timings[key]=value
            }
          }
          const decoded=decodeSnapshotReply(raw,reply,cached)
          if(!decoded){
            this.saved=null;this.stage='snapshot-rejected'
            const reason=object(reply)?reply.stage:null
            this.detail=typeof reason==='string'&&reason.length<=120&&/^[a-zA-Z0-9._:-]+$/.test(reason)?reason:'projection-or-fence'
            this.budget.settled(session,stable,Date.now(),this.detail)
            return
          }
          this.saved=decoded.saved;this.candidate=decoded.candidate
          this.budget.settled(session,stable,Date.now(),null)
        }catch{this.saved=null;this.stage='snapshot-rejected';this.detail='invalid-response';this.budget.settled(session,stable,Date.now(),this.detail)}
      })
      child.stdin.end(JSON.stringify({pid,gameDir,replayToken:raw.replayToken,eventCount:raw.eventCount,
        runStartTime:raw.runStartTime,version:raw.version,commit:raw.gitCommit,
        ownerPid:process.pid,includeCheckpoint:cached===null,checkpointAddress:cached?.address??null})+'\n')
    }catch{this.child=null;this.saved=null;this.stage='snapshot-rejected';this.detail='bridge-start';this.budget.settled(session,stable,Date.now(),this.detail)}
    return null
  }
}
