import { ScryObject } from './scryObject'
import { RunManager } from './models'
import type { GodotContext } from './godot'
import type { RawCombatReplay } from './readers'
import type { MultiplayerCheckpointContext } from './seatProbe'
import { checkpointSchema, checkpointEnums } from './nativeCheckpointSchema'

/** Pinned SerializableRun gameplay projection. Never read arbitrary objects;
 * all traversed members are from the game's generated serialization metadata.
 * Map drawing content is presentation-only and intentionally not collected.
 * Non-null unsupported converter values fail, rather than inventing fields.
 */
class ExactDecimal { constructor(readonly token:string){} }
type Value = null | boolean | number | bigint | string | ExactDecimal | Value[] | {[key:string]:Value}
/** Private proof of a source-defined omission, not an unreadable native value. */
export const OMITTED_LOCALIZATION_VARIABLE=Symbol('omitted-localization-variable')
const MAX_NODES = 150_000
const MAX_LIST = 8_192
const MAX_DEPTH = 48
const MAX_BYTES = 16 * 1024 * 1024

class CheckpointReadError extends Error {
  constructor(readonly field: string) { super('Checkpoint field is incomplete') }
}
const fail = (field:string):never => { throw new CheckpointReadError(field) }
const int = (v:unknown, lo:number,hi:number):v is number => typeof v==='number' && Number.isInteger(v) && v>=lo && v<=hi
const wrap = (value:unknown,path:string):ScryObject =>
  value !== null && typeof value==='object' && typeof (value as {get?:unknown}).get==='function'
    ? new ScryObject(value) : fail(path)

function nativeMember(obj:ScryObject, name:string, auto:boolean, nullable:boolean,path:string):unknown {
  let value:unknown
  try { value=obj.unsafe(name) } catch { value=undefined }
  // An explicit null in a nullable field is data, not a read error. A
  // required auto-property may have only its exact backing member exposed.
  if (value===undefined || (value===null && !nullable)) {
    if (auto) try { value=obj.unsafe('<'+name+'>k__BackingField') } catch { /* fail below */ }
    if (value===undefined) fail(path)
  }
  return value
}
function exactLong(raw:unknown, unsigned:boolean,path:string):bigint {
  if (typeof raw==='number' && !Number.isSafeInteger(raw)) fail(path)
  if (typeof raw!=='string' && typeof raw!=='bigint' && typeof raw!=='number') fail(path)
  if (typeof raw==='string' && !/^-?(?:0|[1-9][0-9]{0,19})$/.test(raw)) fail(path)
  const v=BigInt(raw as string|number|bigint)
  if (unsigned ? v<0n || v>0xffffffffffffffffn : v<-(1n<<63n)||v>=(1n<<63n)) fail(path)
  return v
}
function enumValue(type:string, raw:unknown,path:string):string {
  const values=checkpointEnums[type]
  const n=typeof raw==='object' && raw!==null ? wrap(raw,path).unsafe('value__') : raw
  if (!values || !int(n,0,values.length-1)) return fail(path)
  return values[n]!
}
function text(raw:unknown,path:string):string {
  if (typeof raw!=='string' || raw.length>1_000_000) fail(path)
  return raw as string
}
function splitDictionary(type:string,path:string):[string,string]{
  const args=type.slice(11,-1)
  let nesting=0
  for(let i=0;i<args.length;i++){
    if(args[i]==='<')nesting++
    else if(args[i]==='>')nesting--
    else if(args[i]===','&&nesting===0)return [args.slice(0,i).trim(),args.slice(i+1).trim()]
  }
  return fail(path)
}
function readList(raw:unknown,path:string, readItem:(v:unknown,i:number)=>Value):Value[]{
  const obj=wrap(raw,path)
  const size=obj.unsafe('_size'),version=obj.unsafe('_version')
  if(!int(size,0,MAX_LIST)||!int(version,-0x80000000,0x7fffffff))return fail(path)
  const array=obj.array('_items',{nullable:true})
  if((size>0&&!array)||(array&&array.length<size))return fail(path)
  const list:Value[]=[]
  for(let i=0;i<size;i++)list.push(readItem(array?.at(i),i))
  if(obj.unsafe('_size')!==size||obj.unsafe('_version')!==version)fail(path)
  return list
}
function readArray(raw:unknown,path:string,readItem:(v:unknown,i:number)=>Value):Value[]{
  if(!raw||typeof raw!=='object')return fail(path)
  const arr=raw as {length:unknown; at?:(i:number)=>unknown}
  if(!int(arr.length,0,MAX_LIST)||typeof arr.at!=='function')return fail(path)
  const len=arr.length,out:Value[]=[]
  for(let i=0;i<len;i++)out.push(readItem(arr.at(i),i))
  if(arr.length!==len)fail(path)
  return out
}
function readDictionary(raw:unknown,path:string, readKey:(v:unknown,i:number)=>string,
  readValue:(v:unknown,i:number)=>Value|typeof OMITTED_LOCALIZATION_VARIABLE):Record<string,Value>{
  // .NET 9 Dictionary.Entry.next >= -1 marks a live entry. This matters
  // especially for value-type RNG records: null-value heuristics lose entries.
  const obj=wrap(raw,path)
  const used=obj.unsafe('_count'),free=obj.unsafe('_freeCount'),version=obj.unsafe('_version')
  if(!int(used,0,MAX_LIST)||!int(free,0,used)||!int(version,-0x80000000,0x7fffffff))return fail(path)
  const entries=obj.array('_entries',{nullable:true})
  if((used>0&&!entries)||(entries&&entries.length<used))return fail(path)
  const result:Record<string,Value>=Object.create(null)
  const seen=new Set<string>()
  let holes=0,live=0
  for(let i=0;i<used;i++){
    const slot=wrap(entries?.at(i),path+'['+i+']')
    const next=slot.unsafe('next')
    if(!int(next,-MAX_LIST-3,used-1))return fail(path)
    if(next < -1){holes++;continue}
    const key=readKey(slot.unsafe('key'),i)
    if(seen.has(key))return fail(path)
    seen.add(key)
    const value=readValue(slot.unsafe('value'),i);live++
    if(value!==OMITTED_LOCALIZATION_VARIABLE)result[key]=value
  }
  if(holes!==free||live!==used-free||obj.unsafe('_count')!==used||obj.unsafe('_freeCount')!==free||
     obj.unsafe('_version')!==version)return fail(path)
  return result
}
function nullableValue(raw:unknown,path:string):unknown{
  if(raw===null)return null
  if(typeof raw!=='object'||raw===undefined)return raw
  const obj=wrap(raw,path)
  let present:unknown
  try{present=obj.unsafe('hasValue')}catch{return raw}
  if(present===undefined)return raw
  if(present===false)return null
  if(present!==true)return fail(path)
  const value=obj.unsafe('value')
  if(value===undefined||value===null)return fail(path)
  return value
}
function exactJson(value:Value):string{
  if(value instanceof ExactDecimal)return value.token
  if(typeof value==='bigint')return value.toString()
  if(Array.isArray(value))return '['+value.map(exactJson).join(',')+']'
  if(value!==null&&typeof value==='object')return '{'+Object.keys(value).map(k=>JSON.stringify(k)+':'+exactJson(value[k]!)).join(',')+'}'
  return JSON.stringify(value)
}

// .NET 9 Decimal holds flags, a high 32-bit word and a low 64-bit word.
// Keep its exact decimal token rather than round through a JS float.
function decimal(raw:unknown,path:string):ExactDecimal{
  const obj=wrap(raw,path)
  const flags=obj.unsafe('_flags'), high=obj.unsafe('_hi32'),low=exactLong(obj.unsafe('_lo64'),true,path)
  if(!int(flags,-0x80000000,0x7fffffff)||!int(high,0,0xffffffff))return fail(path)
  const bits=flags>>>0
  const scale=(bits>>>16)&0xff
  if((bits&0x7f00ffff)!==0||scale>28)return fail(path)
  const coeff=(BigInt(high)<<64n)|low
  const digits=coeff.toString().padStart(scale+1,'0')
  const token=(bits>>>31&&coeff!==0n?'-':'')+(scale?digits.slice(0,-scale)+'.'+digits.slice(-scale):digits)
  return new ExactDecimal(token)
}

function locVariable(raw:unknown,path:string):Value|typeof OMITTED_LOCALIZATION_VARIABLE {
  // The actual game JSON converter skips explicit nulls and typed omissions.
  if(raw===null||raw===OMITTED_LOCALIZATION_VARIABLE)return OMITTED_LOCALIZATION_VARIABLE
  // SerializableDynamicVar's dedicated serializer uses PascalCase enum
  // names and exact decimal numbers, plus zero/false for unused fields.
  const row:Record<string,Value>={type:'None',decimal_value:0,bool_value:false,string_value:null}
  if(typeof raw==='string'){row.type='String';row.string_value=raw;return row}
  if(typeof raw==='boolean'){row.type='Bool';row.bool_value=raw;return row}
  const obj=wrap(raw,path)
  switch(obj.className){
    case 'System.Decimal':
      row.type='Decimal';row.decimal_value=decimal(raw,path);return row
    case 'MegaCrit.Sts2.Core.Localization.DynamicVars.DynamicVar':
      row.type='BaseDynamic';row.decimal_value=decimal(obj.unsafe('_baseValue'),path);return row
    case 'MegaCrit.Sts2.Core.Localization.DynamicVars.StringVar':
      {const value=nativeMember(obj,'StringValue',true,true,path);row.type='DynamicString';row.string_value=value===null?null:text(value,path);return row}
    // Do not infer the CLR original type of a raw JS number or a subclass.
    default:return fail(path)
  }
}
function locMember(obj:ScryObject,member:string,path:string):unknown{
  // LocString primary-constructor captures are not auto-properties.
  const backing=member==='LocTable'?'<locTable>P':member==='LocEntryKey'?'<locEntryKey>P':null
  try{
    const raw=obj.unsafe(member)
    if(raw!==undefined&&raw!==null)return raw
  }catch{ /* source-pinned captured field fallback */ }
  if(backing)try{const raw=obj.unsafe(backing);if(raw!==undefined&&raw!==null)return raw}catch{}
  return fail(path)
}

function readProjection(root:unknown):string{
  let nodes=0
  function read(type:string,raw:unknown,path:string,depth:number,nullable=false):Value{
    if(++nodes>MAX_NODES||depth>MAX_DEPTH||raw===undefined) return fail(path)
    if(type.endsWith('?')){
      const value=nullableValue(raw,path)
      return value===null?null:read(type.slice(0,-1),value,path,depth+1)
    }
    const primitive=['int','long','ulong','bool','float','double'].includes(type)||!!checkpointEnums[type]
    if(raw===null) return nullable&&!primitive ? null : fail(path)
    if(type==='int')return int(raw,-0x80000000,0x7fffffff)?raw:fail(path)
    if(type==='long'||type==='ulong')return exactLong(raw,type==='ulong',path)
    if(type==='bool')return typeof raw==='boolean'?raw:fail(path)
    if(type==='float'||type==='double')return typeof raw==='number'&&Number.isFinite(raw)?raw:fail(path)
    if(type==='string')return text(raw,path)
    if(checkpointEnums[type])return enumValue(type,raw,path)
    if(type==='ModelId'){
      const id=wrap(raw,path)
      const category=text(nativeMember(id,'Category',true,false,path+'.Category'),path)
      const entry=text(nativeMember(id,'Entry',true,false,path+'.Entry'),path)
      if(!category||!entry||category.includes('.')||entry.includes('.'))return fail(path)
      return category+'.'+entry
    }
    if(type.startsWith('List<'))return readList(raw,path,(v,i)=>read(type.slice(5,-1),v,path+'['+i+']',depth+1))
    if(type.endsWith('[]'))return readArray(raw,path,(v,i)=>read(type.slice(0,-2),v,path+'['+i+']',depth+1))
    if(type.startsWith('Dictionary<')){
      const [key,value]=splitDictionary(type,path)
      return readDictionary(raw,path,(v,i)=>{
        const k=read(key,v,path+'.key['+i+']',depth+1)
        if(typeof k!=='string'&&typeof k!=='bigint'&&typeof k!=='number') return fail(path)
        return String(k)
      },(v,i)=>read(value,v,path+'.value['+i+']',depth+1))
    }
    // DateTimeOffset (daily runs) and nonempty dynamic localization objects
    // are not supported in this projection yet. Do not invent a default.
    const fields=checkpointSchema[type]
    if(!fields)return fail(path)
    const obj=wrap(raw,path)
    const result:Record<string,Value>=Object.create(null)
    for(const [member,key,fieldType,canNull,auto,special] of fields){
      const childPath=path+'.'+member
      if(special==='drawings'){
        // Game RunManager uses MapDrawings only to repopulate presentation
        // drawings; gameplay state, map graph and history are separate fields.
        result[key]=null
        continue
      }
      // Pinned AncientChoiceHistoryEntry.TextKey => Title.LocEntryKey.Split(".")[^2].
      // It has no backing field; use the already projected exact LocString title.
      if(type==='AncientChoiceHistoryEntry'&&member==='TextKey'){
        const title=result.title
        if(!title||typeof title!=='object'||Array.isArray(title)||!('key' in title)||typeof title.key!=='string')return fail(childPath)
        const segments=title.key.split('.')
        if(segments.length<2)return fail(childPath)
        result[key]=segments[segments.length-2]!
        continue
      }
      const value=type==='LocString' ? locMember(obj,member,childPath)
        : nativeMember(obj,member,auto,canNull,childPath)
      if(special==='locvars'){
        // The game omits unsupported CLR types in its JSON converter. Only
        // the typed bridge can prove arbitrary runtime-class assignability;
        // native untyped unknowns still refuse the checkpoint.
        if(value===null){result[key]=null;continue}
        result[key]=readDictionary(value,childPath,(v)=>text(v,childPath),(v,i)=>locVariable(v,childPath+'['+i+']'))
        continue
      }
      result[key]=read(fieldType,value,childPath,depth+1,canNull)
    }
    return result
  }
  const value=read('SerializableRun',root,'SerializableRun',0)
  const json=exactJson(value)
  if(Buffer.byteLength(json)>MAX_BYTES)fail('SerializableRun.size')
  return json
}

/** Two full, bounded reads of the same stable native checkpoint. This is
 * a gameplay projection, not a game-authored file, and cannot by itself
 * prove a restored simulator or a prediction. No native errors/raw fields
 * are exposed to logs or UI. */
export function projectNativeCheckpoint(root:unknown):{status:'observed';json:string}|{status:'incomplete';field:string}{
  try{
    const first=readProjection(root),second=readProjection(root)
    return first===second?{status:'observed',json:first}:{status:'incomplete',field:'SerializableRun.changed'}
  }catch(e){return {status:'incomplete',field:e instanceof CheckpointReadError?e.field:'SerializableRun.unreadable'}}
}

/** The private Windows snapshot bridge has already captured an immutable
 * graph and decoded it into an ordinary JSON tree. Re-reading that same
 * tree does not establish an independent native observation, and doubles
 * projection work during a co-op decision. Only that private caller may
 * use this single-pass projector; live Scry keeps the two-read fence. */
export function projectImmutableCheckpoint(root:unknown):{status:'observed';json:string}|{status:'incomplete';field:string}{
  try {return {status:'observed',json:readProjection(root)}}
  catch(e){return {status:'incomplete',field:e instanceof CheckpointReadError?e.field:'SerializableRun.unreadable'}}
}

export interface GuestNativeCheckpoint {
  origin?: 'snapshot-checkpoint'
  replayToken:string
  startTime:number
  eventCount:number
  json:string
}

/** At most one successful read per immutable replay checkpoint. Retry
 * incomplete/torn data at a bounded cadence; no capture for solo/host polls. */
export class GuestCheckpointGate {
  private token:string|null=null
  private next=0
  private completed=false
  shouldRead(token:string|null,now:number):boolean{
    if(!token){this.token=null;this.completed=false;this.next=0;return false}
    if(this.token!==token){this.token=token;this.completed=false;this.next=0}
    if(this.completed||now<this.next)return false
    this.next=now+3000
    return true
  }
  accept(token:string){if(this.token===token)this.completed=true}
  reset(){this.token=null;this.completed=false;this.next=0}
}

/** Acquire only the MCR's authored checkpoint object, never the mutable live
 * RunState. Require the exact pinned build/roster proof and stable replay
 * identity both before and after the full projection. */
export function readGuestNativeCheckpoint(context:GodotContext, raw:RawCombatReplay,
    proof:MultiplayerCheckpointContext):GuestNativeCheckpoint|null{
  if(proof.saveOwner!=='guest'||raw.version!=='v0.115.0'||raw.gitCommit!=='5b7e59a8'||
    raw.status!=='recording'||!raw.headerComplete||raw.checkpointPlayerCount===null||raw.checkpointPlayerCount<2||raw.checkpointPlayerCount>4||
    raw.checkpointHasPreFinishedRoom!==false||raw.checkpointStartTime===null||
    raw.checkpointStartTime!==raw.runStartTime||raw.replayToken!==proof.replayToken||
    raw.eventCount!==proof.eventCount) return null
  const get=()=>{
    const manager=RunManager.getInstance(context)
    const replay=manager?.CombatReplayWriter?.Replay
    const checkpoint=replay?.Checkpoint
    if(!manager||!replay||!checkpoint||String(replay.baseAddress)!==raw.replayToken||
      replay.Version!==raw.version||replay.GitCommit!==raw.gitCommit||
      manager._startTime!==raw.runStartTime||checkpoint.number('StartTime',true)!==raw.checkpointStartTime||
      replay.Events.length!==raw.eventCount) return null
    return checkpoint
  }
  try{
    const before=get()
    if(!before)return null
    const address=before.baseAddress
    if((typeof address!=='string'&&typeof address!=='number'&&typeof address!=='bigint')||
       !address||String(address)==='0'||/^0x0+$/i.test(String(address)))return null
    const projection=projectNativeCheckpoint(before.obj)
    const after=get()
    if(!after||String(after.baseAddress)!==String(address)||projection.status!=='observed')
      return null
    return {replayToken:proof.replayToken,startTime:raw.checkpointStartTime,
      eventCount:raw.eventCount,json:projection.json}
  }catch{return null}
}
