import type { GodotContext } from './godot'
import { LocalContext, NGame, NRun, RunManager, Player, findLocalPlayer } from './models'
import { List, ScryObject } from './scryObject'
import { replayEvent, type RawCombatReplay } from './readers'
import { exactNetId, readPlayerNetId } from './playerNetId'
import { supportsMapProbe } from './mapProbe'

const MAX_SEATS = 4
const MAX_EVENTS = 16
const KINDS = ['game-action', 'hook-action', 'resume-action', 'player-choice', 'unknown'] as const
const ACTIONS = ['NetPlayCardAction', 'NetUsePotionAction', 'NetDiscardPotionGameAction',
  'NetEndPlayerTurnAction', 'NetUndoEndPlayerTurnAction', 'NetReadyToBeginEnemyTurnAction'] as const
export type Seat = number | 'unknown'
export type SeatEvent = { index: number; kind: typeof KINDS[number]; owner: Seat; target: Seat | null;
  choiceTarget: Seat | null; action: typeof ACTIONS[number] | null; choiceType: number | null }
export type SeatObservation =
  | { status: 'unavailable' | 'malformed' }
  | { status: 'multiplayer'; localSeat: number; liveOrder: number[]; events: SeatEvent[]; truncated: boolean }

export type MultiplayerReadStage = 'replay-header' | 'local-identity' | 'roster-identity' |
  'team-metrics' | 'checksums' | 'network-role' | 'reading' | 'changed' |
  'snapshot-capture' | 'snapshot-unavailable' | 'snapshot-rejected'
class MalformedSeatProof extends Error {
  constructor(readonly stage: MultiplayerReadStage = 'reading') { super('Co-op evidence incomplete') }
}

function roster(list: List<ScryObject>) {
  const { length, version } = list
  if (!Number.isInteger(length) || length < 1 || length > MAX_SEATS ||
      !Number.isInteger(version) || typeof list.items.length !== 'number' || list.items.length < length) {
    throw new MalformedSeatProof()
  }
  const ids: string[] = []
  for (let i = 0; i < length; i++) {
    const player = list.at(i)
    if (!player) throw new MalformedSeatProof()
    const id = readPlayerNetId(key => player.unsafe(key))
    if (typeof id !== 'string' || ids.includes(id)) throw new MalformedSeatProof('roster-identity')
    ids.push(id)
  }
  if (list.version !== version || list.field('_size') !== length) throw new MalformedSeatProof('changed')
  return { address: address(list), version, ids }
}

function address(object: ScryObject): string {
  const value = object.baseAddress
  if ((typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') || !value) {
    throw new MalformedSeatProof()
  }
  return String(value)
}

type ReplaySeatFence = Pick<RawCombatReplay, 'version' | 'gitCommit' | 'headerComplete' |
  'replayToken' | 'runStartTime' | 'checkpointStartTime' | 'eventCount' | 'checkpointPlayerCount'> &
  Partial<Pick<RawCombatReplay, 'checksumCount' | 'nextChecksumId'>>

const uint32 = (value:unknown):number|null => {
  const n=typeof value==='bigint'?Number(value):value
  return typeof n==='number'&&Number.isInteger(n)&&n>=0&&n<=0xffffffff?n:null
}
function sampleChecksums(replay:ScryObject,delta:ReplaySeatFence){
  const list=new List(replay.object('checksumData'),ScryObject)
  const count=list.length,version=list.version
  if(!Number.isInteger(count)||count<0||count>16384||!Number.isInteger(version)||
     count!==delta.checksumCount||uint32(delta.nextChecksumId)===null)throw new MalformedSeatProof('checksums')
  const result:{id:number;checksum:number}[]=[]
  for(let i=0;i<count;i++){
    const item=list.at(i)
    if(!item)throw new MalformedSeatProof('checksums')
    const data=new ScryObject(item.object('checksumData'))
    const id=uint32(data.unsafe('id')),checksum=uint32(data.unsafe('checksum'))
    if(id===null||checksum===null||id!==delta.nextChecksumId!+i)throw new MalformedSeatProof('checksums')
    result.push({id,checksum})
  }
  if(list.version!==version||list.field('_size')!==count)throw new MalformedSeatProof('checksums')
  return result
}

/** The exact v0.115 host/client classes have a computed Type getter
 * (not a stored field). Use their pinned CLR class identities even when that
 * getter is unavailable to Scry. Any observed conflicting role rejects. */
function readSaveOwner(manager:ScryObject): 'host'|'guest'|'unknown' {
  try {
    let raw:unknown
    try { raw=manager.unsafe('NetService') } catch { /* try exact AutoProperty backing field */ }
    if(raw===undefined||raw===null) raw=manager.unsafe('<NetService>k__BackingField')
    if(raw===null||typeof raw!=='object')return 'unknown'
    const service=new ScryObject(raw)
    const role=service.className==='MegaCrit.Sts2.Core.Multiplayer.NetHostGameService'?'host':
      service.className==='MegaCrit.Sts2.Core.Multiplayer.NetClientGameService'?'guest':'unknown'
    if(role==='unknown')return role
    let type:unknown
    try{type=service.unsafe('Type')}catch{return role}
    if(type===null||type===undefined)return role
    if(typeof type==='object')type=new ScryObject(type).unsafe('value__')
    return type===(role==='host'?2:3)?role:'unknown'
  }catch{return 'unknown'}
}

function sampleSeatContext(context: GodotContext, delta: ReplaySeatFence, includeMetrics = false) {
  const scene = NGame.getInstance(context).getCurrentScene()
  if (scene?.className !== NRun.ClassName) return null
  const state = (scene as NRun)._state
  const manager = RunManager.getInstance(context)
  const replay = manager?.CombatReplayWriter?.Replay
  const checkpoint = replay?.Checkpoint
  if (!state || !manager || !replay || !checkpoint) return null
  if (manager._startTime !== delta.runStartTime ||
      checkpoint.number('StartTime', true) !== delta.checkpointStartTime ||
      replay.Version !== delta.version || replay.GitCommit !== delta.gitCommit) {
    throw new MalformedSeatProof()
  }
  const contextId = LocalContext.NetId(context)
  // The actual top-bar player reference can recover a missing nullable local
  // ID, but the replay still requires an exact serialized roster identity.
  const localPlayer = findLocalPlayer(context, scene as NRun)
  const local = localPlayer?.NetId
  if (typeof local !== 'string') {
    if (contextId === null && !localPlayer) return null
    throw new MalformedSeatProof('local-identity')
  }
  if (typeof contextId === 'string' && contextId !== local) throw new MalformedSeatProof('local-identity')
  const saveOwner = includeMetrics ? readSaveOwner(manager) : 'unknown'
  const eventList = replay.Events
  const eventVersion = eventList.version
  if (!Number.isInteger(eventVersion) || !Number.isSafeInteger(eventList.length) || eventList.length < 0) {
    throw new MalformedSeatProof()
  }
  const liveList = new List(state.object('_players'), ScryObject)
  const live = roster(liveList)
  const saved = roster(new List(checkpoint.object('Players'), ScryObject))
  const metrics = includeMetrics ? live.ids.map((id, i) => {
    const raw = liveList.at(i)
    if (!raw) throw new MalformedSeatProof('team-metrics')
    const player = new Player(raw.obj)
    if (player.NetId !== id) throw new MalformedSeatProof('team-metrics')
    const creature = player.Creature
    const pcs = player.PlayerCombatState
    if (!pcs) throw new MalformedSeatProof('team-metrics')
    const row = { seat: saved.ids.indexOf(id), currentHp: creature._currentHp,
      maxHp: creature._maxHp, block: creature._block, energy: pcs._energy,
      maxEnergy: player.MaxEnergy, stars: pcs.Stars }
    if (row.seat < 0 || !Object.values(row).every(v => Number.isInteger(v) && v >= 0 && v <= 0x7fffffff) ||
      row.currentHp > row.maxHp) throw new MalformedSeatProof('team-metrics')
    return row
  }).sort((a,b) => a.seat-b.seat) : null
  return {
    eventList, local,
    fence: [address(state),address(replay),address(checkpoint),address(eventList),eventList.length,eventVersion],
    live, saved, metrics, saveOwner, checksums:includeMetrics?sampleChecksums(replay,delta):null
  }
}

/** Private in-memory proof for headless replay. Never forward to the renderer,
 * recorder, console or telemetry. Raw UInt64 strings are used exclusively to
 * bind the real saved roster and local actor; metrics are in saved seat order. */
export interface MultiplayerCheckpointContext {
  source?: 'snapshot'
  localId: string
  saveOwner: 'host' | 'guest' | 'unknown'
  savedRoster: string[]
  liveOrder: number[]
  localSeat: number
  replayToken: string
  eventCount: number
  checksums: {id:number;checksum:number}[]
  metrics: {seat:number; currentHp:number; maxHp:number; block:number; energy:number; maxEnergy:number; stars:number}[]
}

export function readMultiplayerCheckpointContext(context: GodotContext, delta: ReplaySeatFence,
    unavailable: (stage: MultiplayerReadStage) => void = () => {}): MultiplayerCheckpointContext | null {
  const no = (stage: MultiplayerReadStage): null => { unavailable(stage); return null }
  if (delta.version !== 'v0.115.0' || delta.gitCommit !== '5b7e59a8' ||
      !delta.headerComplete || !delta.replayToken || delta.runStartTime === null ||
      delta.runStartTime !== delta.checkpointStartTime || delta.checkpointPlayerCount === null ||
      delta.checkpointPlayerCount < 2 || delta.checkpointPlayerCount > MAX_SEATS) return no('replay-header')
  try {
    const first = sampleSeatContext(context, delta, true)
    if (!first || !first.metrics || !first.checksums || first.fence[1] !== delta.replayToken ||
        first.eventList.length !== delta.eventCount || first.saved.ids.length !== delta.checkpointPlayerCount ||
        first.live.ids.length !== first.saved.ids.length || !first.saved.ids.includes(first.local) ||
        first.live.ids.some(id => !first.saved.ids.includes(id))) return no('reading')
    const second = sampleSeatContext(context, delta, true)
    if (!second || JSON.stringify([first.local,first.fence,first.live,first.saved,first.metrics,first.saveOwner,first.checksums]) !==
        JSON.stringify([second.local,second.fence,second.live,second.saved,second.metrics,second.saveOwner,second.checksums])) return no('changed')
    if (first.saveOwner==='unknown') unavailable('network-role')
    return {localId:first.local, saveOwner:first.saveOwner, savedRoster:first.saved.ids.slice(), localSeat:first.saved.ids.indexOf(first.local),
      liveOrder:first.live.ids.map(id=>first.saved.ids.indexOf(id)), replayToken:delta.replayToken,
      eventCount:delta.eventCount, metrics:first.metrics,checksums:first.checksums}
  } catch (error) { return no(error instanceof MalformedSeatProof ? error.stage : 'reading') }
}

/** Read only the pinned schema, entirely inside the reader. The one return
 * type contains no identifiers, addresses, model names, paths or raw payloads. */
export function readSeatProbe(context: GodotContext, delta: Pick<RawCombatReplay,
  'version' | 'gitCommit' | 'headerComplete' | 'replayToken' |
  'runStartTime' | 'checkpointStartTime' | 'eventCount' | 'checkpointPlayerCount'>): SeatObservation {
  if (!delta.version || !delta.gitCommit || !supportsMapProbe({version:delta.version,commit:delta.gitCommit}) ||
      !delta.headerComplete || !delta.replayToken ||
      delta.runStartTime === null || delta.runStartTime !== delta.checkpointStartTime) return {status:'unavailable'}
  try {
    const first = sampleSeatContext(context, delta)
    if (!first) return {status:'unavailable'}
    const {local, live, saved, eventList} = first
    if (first.fence[1] !== delta.replayToken || eventList.length !== delta.eventCount ||
        saved.ids.length !== delta.checkpointPlayerCount || live.ids.length !== saved.ids.length ||
        saved.ids.length < 2 || !saved.ids.includes(local) || live.ids.some(id => !saved.ids.includes(id))) {
      return {status:'malformed'}
    }
    const seat = (id: string | null): Seat => {
      const ordinal = id === null ? -1 : saved.ids.indexOf(id)
      return ordinal < 0 ? 'unknown' : ordinal
    }
    const events: SeatEvent[] = []
    const firstIndex = Math.max(0, eventList.length - MAX_EVENTS)
    for (let index = firstIndex; index < eventList.length; index++) {
      const nativeEvent = eventList.at(index)
      if (!nativeEvent) throw new MalformedSeatProof()
      const event = replayEvent(nativeEvent, index)
      // Require a fresh lossless scalar for this choice arm. The shared
      // decoder's diagnostic string can originate from a rounded Number.
      const choice = event.choiceType === 5 ? nativeEvent.readChoiceResult().choice : null
      let choiceId: string | null = null
      if (choice?.ChoiceType === 5) {
        try { choiceId = exactNetId(choice.field('playerId', true)) ?? null } catch { /* unavailable target */ }
      }
      const target = event.targetPlayerId !== null ? seat(event.targetPlayerId)
        : event.targetId !== null || (event.kind === 'game-action' && !event.complete) ? 'unknown' : null
      const choiceTarget = event.choiceType === 5 ? seat(choiceId === event.choicePlayerId ? choiceId : null)
        : event.kind === 'player-choice' && event.choiceType === null ? 'unknown' : null
      events.push({
        index:event.index, kind:KINDS.find(kind => kind === event.kind) ?? 'unknown',
        owner:seat(event.playerId),
        target, choiceTarget,
        action:ACTIONS.find(action => action === event.actionType) ?? null,
        choiceType:Number.isInteger(event.choiceType) && event.choiceType! >= 1 && event.choiceType! <= 6 ? event.choiceType : null
      })
    }
    const second = sampleSeatContext(context, delta)
    if (!second || JSON.stringify([local,first.fence,live,saved]) !==
      JSON.stringify([second.local,second.fence,second.live,second.saved])) return {status:'malformed'}
    return {status:'multiplayer',localSeat:saved.ids.indexOf(local),liveOrder:live.ids.map(id => saved.ids.indexOf(id)),
      events,truncated:firstIndex > 0}
  } catch (error) {
    return {status:error instanceof MalformedSeatProof ? 'malformed' : 'unavailable'}
  }
}

export class SeatProbeGate {
  private token: string | null = null
  private samples = 0
  private total = 0
  private next = 0

  shouldSample(enabled: boolean, candidate: boolean, token: string | null, now: number): boolean {
    if (!enabled || !candidate || !token || now < this.next || this.total >= 32) return false
    if (this.token !== token) {
      this.token = token
      this.samples = 0
    }
    if (this.samples >= 8) return false
    this.samples++
    this.total++
    this.next = now + 750
    return true
  }
}

/** Private independent roster observation for a lossless diagnostic snapshot.
 * Uses the actual live Player object identities and game-selected local
 * top-bar player, not rounded numeric NetIds. Never export to raw/journal
 * or renderer. A later PSS snapshot must match every pointer and metric.
 */
export interface CoopObjectContext {
  replayToken: string
  eventCount: number
  localAddress: string
  live: Array<{ address: string; currentHp: number; maxHp: number; block: number;
    energy: number; maxEnergy: number; stars: number }>
}

export function exactObjectAddress(value: unknown): string | null {
  try {
    if(typeof value==='number' && (!Number.isSafeInteger(value)||value<=0))return null
    if(typeof value!=='string'&&typeof value!=='number'&&typeof value!=='bigint')return null
    if(typeof value==='string'&&!/^(?:0x[0-9a-f]{1,16}|[0-9]{1,20}|[0-9a-f]{1,16})$/i.test(value))return null
    // An unprefixed hexadecimal address containing A-F is unambiguous.
    // Digit-only strings are decimal; never guess an alternate value.
    const normalized=typeof value==='string'&&!/^0x/i.test(value)&&/[a-f]/i.test(value)?'0x'+value:value
    const n=BigInt(normalized)
    return n>0n&&n<=0xffffffffffffffffn?n.toString():null
  }catch{return null}
}

export function readCoopObjectContext(context: GodotContext, delta: ReplaySeatFence): CoopObjectContext | null {
  if(delta.version!=='v0.115.0'||delta.gitCommit!=='5b7e59a8'||!delta.headerComplete||
     !delta.replayToken||delta.checkpointPlayerCount===null||delta.checkpointPlayerCount<2||delta.checkpointPlayerCount>4) return null
  const sample=()=>{
    const scene=NGame.getInstance(context).getCurrentScene()
    if(scene?.className!==NRun.ClassName)throw new MalformedSeatProof()
    const run=scene as NRun, state=run._state, local=findLocalPlayer(context,run)
    if(!state||!local)throw new MalformedSeatProof('local-identity')
    const localAddress=exactObjectAddress(local.baseAddress),list=state._players
    if(!localAddress||list.length!==delta.checkpointPlayerCount||!Number.isInteger(list.version))
      throw new MalformedSeatProof('local-identity')
    const version=list.version,live:CoopObjectContext['live']=[]
    for(const player of list){
      if(!player)throw new MalformedSeatProof()
      const a=exactObjectAddress(player.baseAddress),creature=player.Creature,pcs=player.PlayerCombatState
      if(!a||live.some(row=>row.address===a)||!pcs)throw new MalformedSeatProof('team-metrics')
      const row={address:a,currentHp:creature._currentHp,maxHp:creature._maxHp,block:creature._block,
        energy:pcs._energy,maxEnergy:player.MaxEnergy,stars:pcs.Stars}
      if(![row.currentHp,row.maxHp,row.block,row.energy,row.maxEnergy,row.stars].every(n=>Number.isInteger(n)&&n>=0&&n<=0x7fffffff)||
         row.currentHp>row.maxHp)throw new MalformedSeatProof('team-metrics')
      live.push(row)
    }
    if(!live.some(row=>row.address===localAddress)||live.length!==list.length||
       list.version!==version||list.field('_size')!==list.length)throw new MalformedSeatProof('changed')
    const manager=RunManager.getInstance(context),replay=manager?.CombatReplayWriter?.Replay
    if(!manager||!replay||String(replay.baseAddress)!==delta.replayToken||
       replay.Events.length!==delta.eventCount||manager._startTime!==delta.runStartTime||
       replay.Version!==delta.version||replay.GitCommit!==delta.gitCommit)throw new MalformedSeatProof('changed')
    return {replayToken:delta.replayToken!,eventCount:delta.eventCount,localAddress,live,
      fence:[exactObjectAddress(state.baseAddress),exactObjectAddress(list.baseAddress),version]}
  }
  try{
    const first=sample(),second=sample()
    if(first.fence.some(v=>v===null)||JSON.stringify(first)!==JSON.stringify(second))return null
    const {fence:_,...proof}=first
    return proof
  }catch{return null}
}
