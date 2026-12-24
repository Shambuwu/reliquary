import assert from 'node:assert/strict'
import { checkpointEnums, checkpointSchema } from './nativeCheckpointSchema'
import { GuestCheckpointGate, projectNativeCheckpoint, OMITTED_LOCALIZATION_VARIABLE } from './nativeCheckpoint'
import { parseCheckpointJson } from '../headless/parseCheckpointJson'
import { twoSeatCheckpoint } from '../headless/twoSeatCheckpoint'

class Native {
  constructor(public values:Record<string,unknown>,readonly name='Fixture'){}
  get(key:string){return this.values[key]}
  getClassName(){return this.name}
}
const array=(items:unknown[])=>({length:items.length,at:(i:number)=>items[i]})
const list=(items:unknown[])=>new Native({_size:items.length,_version:1,_items:array(items)})
const dict=(items: [unknown,unknown][], free=0)=>new Native({_count:items.length+free,_freeCount:free,_version:1,
  _entries:array([...items.map(([key,value])=>new Native({key,value,next:-1})),...Array.from({length:free},()=>new Native({key:null,value:null,next:-2}))])})
const model=(category:string,entry:string)=>new Native({Category:category,Entry:entry})
function fixtureDefault(type:string,nullable=false):unknown{
  if(type.endsWith('?'))return null
  if(type==='int'||type==='float'||type==='double')return 0
  if(type==='long'||type==='ulong')return 0n
  if(type==='bool')return false
  if(type==='string')return 'fixture'
  if(checkpointEnums[type])return 0
  if(type==='ModelId')return nullable?null:model('CARD','FIXTURE')
  if(type.startsWith('List<'))return list([])
  if(type.startsWith('Dictionary<'))return dict([])
  if(type.endsWith('[]'))return array([])
  if(nullable)return null
  return fixtureObject(type)
}
function fixtureObject(type:string):Native{
  const fields:Record<string,unknown>={}
  for(const [member,_key,t,nullable,_auto,special] of checkpointSchema[type]!){
    fields[member]=special==='drawings'?new Native({drawingNeverRead:true}):fixtureDefault(t,nullable)
  }
  return new Native(fields)
}
function rng(counter:number){
  return new Native({counter,state0:18446744073709551615n,state1:0n,state2:2n,state3:3n})
}
function makePlayer(id:bigint,hp:number):Native{
  const p=fixtureObject('SerializablePlayer')
  const char=model('CHARACTER','IRONCLAD')
  const card=fixtureObject('SerializableCard')
  card.values.Id=model('CARD','STRIKE')
  card.values.CurrentUpgradeLevel=1
  card.values.FloorAddedToDeck=new Native({hasValue:true,value:4})
  p.values.CharacterId=char
  p.values.NetId=id
  p.values.CurrentHp=hp;p.values.MaxHp=80;p.values.MaxEnergy=3
  p.values.Deck=list([card])
  p.values.Rng=new Native({Seed:9007199254740993n,Rngs:dict([[0,rng(3)],[1,rng(5)]],1)})
  return p
}
export function fullFixture(){
  const run=fixtureObject('SerializableRun')
  run.values.SchemaVersion=17
  run.values.StartTime=77n
  run.values.SaveTime=78n
  run.values.CurrentActIndex=0
  run.values.GameMode=1
  run.values.PlatformType=1
  run.values.SerializableRng=new Native({Seed:'NATIVE',Rngs:dict([[0,rng(9)],[2,rng(12)]])})
  const p1=makePlayer(18446744073709551614n,52)
  const p2=makePlayer(18446744073709551615n,19)
  run.values.Players=list([p1,p2])
  // A small but nonempty history proves nested List traversal, enum names
  // and a normal dictionary localization value (not a guessed number).
  const history=fixtureObject('MapPointHistoryEntry')
  history.values.MapPointType=5
  const room=fixtureObject('MapPointRoomHistoryEntry')
  room.values.RoomType=1;room.values.ModelId=model('ENCOUNTER','TEST')
  history.values.Rooms=list([room])
  const stats=fixtureObject('PlayerMapPointHistoryEntry')
  stats.values.PlayerId=p2.values.NetId
  const option=fixtureObject('EventOptionHistoryEntry')
  option.values.Title=new Native({'<locTable>P':'events','<locEntryKey>P':'test'},'LocString')
  option.values.Variables=dict([['name','hello'],['flag',true],['amount',new Native({_flags:0x20000,_hi32:0,_lo64:123n},'System.Decimal')]])
  const eventField=checkpointSchema.PlayerMapPointHistoryEntry!.find(f=>f[2]==='List<EventOptionHistoryEntry>')![0]
  stats.values[eventField]=list([option])
  const ancient=fixtureObject('AncientChoiceHistoryEntry')
  delete ancient.values.TextKey
  ancient.values.Title=new Native({'<locTable>P':'events','<locEntryKey>P':'NEOW.pages.INITIAL.options.PRECISE_SCISSORS.title'},'LocString')
  ancient.values.WasChosen=true
  stats.values.AncientChoices=list([ancient])
  history.values.PlayerStats=list([stats])
  run.values.MapPointHistory=list([list([history])])
  return {run,p1,p2,option,ancient}
}
export function runNativeCheckpointTests(){
  const {run,p1,p2,option,ancient}=fullFixture()
  const trial=projectNativeCheckpoint(run)
  assert.equal(trial.status,'observed',trial.status==='incomplete'?trial.field:'')
  if(trial.status!=='observed')return
  const parsed=parseCheckpointJson(trial.json)
  assert.equal(parsed.players[1].net_id,'18446744073709551615')
  assert.match(trial.json,/"net_id":18446744073709551615/)
  assert.equal(parsed.rng.rngs.up_front.s0,'18446744073709551615')
  assert.equal(parsed.rng.rngs.unknown_map_point.counter,12)
  assert.equal(parsed.players[0].rng.seed,'9007199254740993')
  assert.equal(parsed.players[0].rng.rngs.shops.counter,5)
  assert.equal(parsed.players[0].deck[0].id,'CARD.STRIKE')
  assert.equal(parsed.players[0].deck[0].floor_added_to_deck,4)
  assert.equal(parsed.game_mode,'standard')
  assert.equal(parsed.map_point_history[0][0].rooms[0].model_id,'ENCOUNTER.TEST')
  assert.equal(parsed.map_drawings,null)
  assert.match(trial.json,/"decimal_value":1\.23/)
  assert.match(trial.json,/"type":"String"/)
  const savedVars=option.values.Variables
  option.values.Variables=dict([['kept',false],['omitNull',null],['omitTyped',OMITTED_LOCALIZATION_VARIABLE]])
  const projectedVars=projectNativeCheckpoint(run)
  assert.equal(projectedVars.status,'observed')
  if(projectedVars.status==='observed'){assert.match(projectedVars.json,/"kept":/);assert.doesNotMatch(projectedVars.json,/"omitNull"|"omitTyped"/)}
  option.values.Variables=dict([['same',OMITTED_LOCALIZATION_VARIABLE],['same','duplicate']])
  assert.equal(projectNativeCheckpoint(run).status,'incomplete','omitted entries cannot hide a duplicate key')
  option.values.Variables=dict([['unknown',new Native({},'UnknownClass')]])
  assert.equal(projectNativeCheckpoint(run).status,'incomplete','an untyped native class is not a proven omission')
  option.values.Variables=savedVars
  assert.match(trial.json,/"TextKey":"PRECISE_SCISSORS"/)
  const originalTitle=ancient.values.Title
  ancient.values.Title=new Native({'<locTable>P':'events','<locEntryKey>P':'invalid'},'LocString')
  assert.equal(projectNativeCheckpoint(run).status,'incomplete')
  ancient.values.Title=originalTitle
  const ids=['18446744073709551614','18446744073709551615']
  const plan=twoSeatCheckpoint(trial.json,{
    status:'recording',headerComplete:true,checkpointPresent:true,version:'v0.115.0',gitCommit:'5b7e59a8',
    modelIdHash:42,runStartTime:77,checkpointStartTime:77,checkpointActIndex:0,checkpointPlayerCount:2,
    checkpointHasPreFinishedRoom:false,nextActionId:1,nextHookId:0,nextChecksumId:0,choiceIds:[0,0],rewardIds:[0,0]
  },ids,ids[1],42)
  assert.equal(plan.localSeat,1)
  assert.equal(plan.json,trial.json)
  for(const count of [3,4]){
    const idsN=[18446744073709551612n,18446744073709551613n,18446744073709551614n,18446744073709551615n].slice(0,count)
    const group=fullFixture()
    group.run.values.Players=list(idsN.map((id,i)=>makePlayer(id,20+i)))
    const projected=projectNativeCheckpoint(group.run)
    assert.equal(projected.status,'observed')
    if(projected.status!=='observed')continue
    const planN=twoSeatCheckpoint(projected.json,{
      status:'recording',headerComplete:true,checkpointPresent:true,version:'v0.115.0',gitCommit:'5b7e59a8',
      modelIdHash:42,runStartTime:77,checkpointStartTime:77,checkpointActIndex:0,checkpointPlayerCount:count,
      checkpointHasPreFinishedRoom:false,nextActionId:1,nextHookId:0,nextChecksumId:0,choiceIds:Array(count).fill(0),rewardIds:Array(count).fill(0)
    },idsN.map(String),String(idsN.at(-1)),42)
    assert.equal(planN.localSeat,count-1)
    assert.equal(planN.roster.length,count)
    assert.equal(planN.header.rewardIds.length,count)
  }
  // Exact field even when getter missing and pinned CLR backing field is present.
  delete p1.values.NetId;p1.values['<NetId>k__BackingField']=18446744073709551614n
  assert.equal(projectNativeCheckpoint(run).status,'observed')
  p2.values.NetId=Number(18446744073709551615n)
  assert.equal(projectNativeCheckpoint(run).status,'incomplete')
  p2.values.NetId=18446744073709551615n
  const old=option.values.Variables
  option.values.Variables=dict([['untyped',42]])
  assert.equal(projectNativeCheckpoint(run).status,'incomplete')
  option.values.Variables=old
  let hp=19
  Object.defineProperty(p2.values,'CurrentHp',{get:()=>hp++})
  assert.equal(projectNativeCheckpoint(run).status,'incomplete','double read catches mutation')
  const quoted=parseCheckpointJson('{"net_id":"18446744073709551615","seed":"run","s0":18446744073709551615,"name":"quoted net_id: 7"}')
  assert.equal(quoted.net_id,null);assert.equal(quoted.seed,'run');assert.equal(quoted.s0,'18446744073709551615')
  assert.equal(parseCheckpointJson('{"net\\u005fid":9007199254740993}').net_id,'9007199254740993')
  const gate=new GuestCheckpointGate()
  assert.equal(gate.shouldRead('combat',0),true);assert.equal(gate.shouldRead('combat',100),false)
  assert.equal(gate.shouldRead('combat',3000),true);gate.accept('combat')
  assert.equal(gate.shouldRead('combat',9000),false);assert.equal(gate.shouldRead('new',9001),true)
  const interrupted=new GuestCheckpointGate()
  assert.equal(interrupted.shouldRead('same',0),true)
  assert.equal(interrupted.shouldRead(null,100),false)
  assert.equal(interrupted.shouldRead('same',101),false,'missing context must not bypass graph cooldown')
  interrupted.reset()
  assert.equal(interrupted.shouldRead('same',102),false,'reset must not bypass graph cooldown')
  assert.equal(interrupted.shouldRead('same',3000),true)
  assert.equal(interrupted.shouldRead('other',6000,false),false,'host work blocks native graph traversal')
  interrupted.accept('same')
  assert.equal(interrupted.shouldRead(null,4000),false)
  assert.equal(interrupted.shouldRead('same',5000),false,'transient context must retain completed checkpoint')
  console.log('Native checkpoint projection: full pinned field graph, exact UInt64/RNG, dictionary holes, nested history, dynamic variables, torn/malformed rejection, guest preflight.')
}
