import assert from 'node:assert/strict'
import { NRun, NGlobalUi } from './models'
import { readMapScreenFlags, readNGameState, type MapScreenFlagObservation } from './readers'
import { readMapProbe, MapProbeGate, supportsMapProbe, mapProbeAvailability, readMapProbeBuild } from './mapProbe'
import type { GodotContext } from './godot'

// Exercise the actual Scry get()/Control contract, not invented native
// getFieldValue/transform methods. These source-backed shapes are fixtures,
// NOT evidence that the game bridge materializes them on a live Windows build.
class Native {
  address: string
  constructor(public values: Record<string, unknown>, public name = 'Fixture', addr = '0x101') {this.address=addr}
  get(key: string) {
    if (!(key in this.values)) throw new Error('native address 0xDEADBEEF private diagnostic')
    return this.values[key]
  }
  getClassName(){return this.name}
  getBaseAddress(){return this.address}
  getControl(){return this.values.control}
}
const arr = (values: unknown[]) => ({length:values.length,at:(i:number)=>values[i]})
const coord = (col:number,row:number) => new Native({col,row})
function mapFixture(){
  const nodes=[{c:[0,0],state:2,local:[10,30],global:[100,200],size:[32,32],visible:true}, {c:[0,1],state:1,local:[40,60],global:[130,230],size:[36,36],visible:true}, {c:[1,1],state:3,local:[50,60],global:[140,230],size:[36,36],visible:false}]
  const entries = nodes.map((n,i)=>new Native({
    key:coord(n.c[0],n.c[1]),
    value:new Native({ NativePtr: i+1, _state:n.state, Point:new Native({coord:coord(n.c[0],n.c[1])}),
      control:{getPosition:()=>n.local,getGlobalPosition:()=>n.global,getSize:()=>n.size,isVisible:()=>n.visible}},'NMapPoint','0x'+(201+i))
  }))
  const hole = new Native({ value:null })
  const slots=[entries[0],hole,entries[1],entries[2]]
  const dictionary = new Native({_count:4,_freeCount:1,_version:4,_entries:arr(slots)})
  const visited = new Native({_size:1,_version:2,_items:arr([coord(0,0)])})
  const state = new Native({_currentActIndex:0,_visitedMapCoords:visited},'RunState','0x300')
  const map = new Native({_runState:state, IsOpen:true, IsTraveling:false, IsTravelEnabled:true, IsDebugTravelEnabled:false,
    _mapPointDictionary:dictionary},'NMapScreen','0x400')
  const ui = new Native({NativePtr:1,MapScreen:map,control:{getSize:()=>[1920,1080]}},'NGlobalUi','0x500')
  const run = new Native({_state:state,GlobalUi:ui},NRun.ClassName,'0x600')
  const game = new Native({RootSceneContainer:new Native({_currentScene:run})})
  const context = {getClass:()=>new Native({Instance:game})} as unknown as GodotContext
  return {context,nodes,entries,slots,dictionary,visited,state,map,ui,run,game}
}
export function runMapProbeTests(){
  const good=mapFixture(), observed=readMapProbe(good.context)
  assert.equal(observed.status,'sample')
  if(observed.status!=='sample')throw Error('sample unavailable')
  assert.equal(observed.geometryVerified,false,'unverified native geometry is not route anchors')
  assert.deepEqual(observed.currentCoord,{col:0,row:0})
  assert.deepEqual(observed.uiSize,[1920,1080])
  assert.deepEqual(observed.points.map(p=>[p.coord,p.state,p.localVisible]),[[{col:0,row:0},2,true],[{col:0,row:1},1,true],[{col:1,row:1},3,false]])
  assert.deepEqual(observed.points[1].position,[40,60])
  assert.deepEqual(observed.points[1].globalPosition,[130,230],'keep raw position; do not invent centre')
  assert.equal(JSON.stringify(observed).includes('0x'),false,'never log native addresses')
  const scenarios:Array<[string,(x:ReturnType<typeof mapFixture>)=>void,string]> = [
    ['closed map',x=>{x.map.values.IsOpen=false},'inactive'],
    ['traveling',x=>{x.map.values.IsTraveling=true},'inactive'],
    ['unreadable identity',x=>{x.state.address='0'},'unavailable'],
    ['different run',x=>{x.map.values._runState=new Native({},'RunState','0xDEAD')},'unavailable'],
    ['missing dictionary',x=>{delete x.map.values._mapPointDictionary},'unavailable'],
    ['free count mismatch',x=>{x.dictionary.values._freeCount=0},'unavailable'],
    ['short dictionary',x=>{x.dictionary.values._count=9},'unavailable'],
    ['oversized dictionary',x=>{x.dictionary.values._count=99999},'unavailable'],
    ['key mismatch',x=>{x.entries[1].values.key=coord(2,1)},'unavailable'],
    ['duplicate coordinate',x=>{x.slots[2]=x.entries[0]},'unavailable'],
    ['unknown enum',x=>{(x.entries[1].values.value as Native).values._state=4},'unavailable'],
    ['invalid native geometry',x=>{x.nodes[1].global=[NaN,2]},'unavailable'],
    ['missing visited coord',x=>{x.visited.values._items=arr([coord(2,0)])},'unavailable'],
    ['torn dictionary version',x=>{let v=1;const g=x.dictionary.get.bind(x.dictionary);x.dictionary.get=k=>k==='_version'?v++:g(k)},'unavailable'],
    ['mutable geometry across reads',x=>{let n=0;const ctl=(x.entries[1].values.value as Native).values.control as any;ctl.getGlobalPosition=()=>[130+n++,230]},'unavailable'],
    ['mutable state across reads',x=>{let n=0;const value=x.entries[1].values.value as Native;const g=value.get.bind(value);value.get=k=>k==='_state'?(n++===0?1:3):g(k)},'unavailable'],
    ['torn visited list',x=>{let v=1;const g=x.visited.get.bind(x.visited);x.visited.get=k=>k==='_version'?v++:g(k)},'unavailable']
  ]
  for(const [name,mutate,status] of scenarios){
    const fixture=mapFixture();mutate(fixture);const result=readMapProbe(fixture.context)
    assert.equal(result.status,status,name)
    assert.ok(!JSON.stringify(result).includes('0xDEADBEEF'),name+' never leaks native exception')
  }
  const empty=mapFixture();empty.visited.values._size=0;empty.visited.values._items=arr([])
  const preStart=readMapProbe(empty.context)
  assert.equal(preStart.status,'sample')
  if(preStart.status==='sample')assert.equal(preStart.currentCoord,null)
  const boxed=mapFixture();(boxed.entries[1].values.value as Native).values._state=new Native({value__:1})
  assert.equal(readMapProbe(boxed.context).status,'sample')
  const backing=mapFixture()
  const backingNode=(backing.entries[1].values.value as Native)
  backingNode.values['<Point>k__BackingField']=backingNode.values.Point
  delete backingNode.values.Point
  assert.equal(readMapProbe(backing.context).status,'sample','inherited auto-property backing shape works')
  const flagFixture=mapFixture()
  const flagUi=new NGlobalUi(flagFixture.ui)
  assert.equal(mapProbeAvailability(false,readMapScreenFlags(flagUi)),true)
  delete flagFixture.map.values.IsOpen
  const unreadableFlags=readMapScreenFlags(flagUi)
  assert.equal(unreadableFlags.open,null,'native flag failure preserved for probe')
  assert.equal(mapProbeAvailability(false,unreadableFlags),null)
  flagFixture.map.values.IsOpen=true
  flagFixture.map.values.IsTraveling=true
  assert.equal(mapProbeAvailability(false,readMapScreenFlags(flagUi)),null,'traveling is not closed')
  delete flagFixture.map.values.IsTraveling
  assert.equal(mapProbeAvailability(false,readMapScreenFlags(flagUi)),null,'unknown travel flag is not closed')
  flagFixture.map.values.IsOpen=false
  assert.equal(mapProbeAvailability(false,readMapScreenFlags(flagUi)),false)
  assert.equal(mapProbeAvailability(true,readMapScreenFlags(flagUi)),null,'failed whole read never resets gate')
  assert.equal(mapProbeAvailability(false,null),null,'missing scene during load is not confirmed closed')
  assert.equal(mapProbeAvailability(false,{open:false,traveling:false}),false,'identified non-run closes map')
  // Exercise the real nGame entrypoint: the old false UI booleans stay
  // unchanged on failure but the opt-in callback retains the unknown flag.
  const actualFlags=mapFixture()
  actualFlags.ui.values.Overlays=new Native({_overlays:new Native({_size:0,_version:1,_items:arr([])})})
  actualFlags.state.values._players=new Native({_size:0,_version:1,_items:arr([])})
  actualFlags.run.values._roomContainer=null
  delete actualFlags.map.values.IsOpen
  let observedFlags: MapScreenFlagObservation | null = null
  const actualNGame=readNGameState(actualFlags.context,flags=>{observedFlags=flags})
  assert.equal(actualNGame?.isMapOpen,false,'normal overlay fallback unchanged')
  assert.deepEqual(observedFlags,{open:null,traveling:false})
  assert.equal(mapProbeAvailability(false,observedFlags),null,'actual production read failure preserves sample cap')
  actualFlags.map.values.IsOpen=true
  actualFlags.map.values.IsTraveling=true
  assert.equal(readNGameState(actualFlags.context,flags=>{observedFlags=flags})?.isTraveling,true)
  assert.equal(mapProbeAvailability(false,observedFlags),null)
  actualFlags.map.values.IsTraveling=false
  delete actualFlags.run.values.GlobalUi
  observedFlags=null
  let missingUiReadFailed=false
  try {readNGameState(actualFlags.context,flags=>{observedFlags=flags})}
  catch {missingUiReadFailed=true}
  assert.equal(mapProbeAvailability(missingUiReadFailed,observedFlags),null,'loading UI is not a map close')

  const disabled=mapFixture();disabled.map.values.IsTravelEnabled=false
  const inspect=readMapProbe(disabled.context)
  assert.equal(inspect.status,'sample')
  if(inspect.status==='sample')assert.equal(inspect.flags.travelEnabled,false,'inspection map is not actionable travel')
  assert.equal(supportsMapProbe({version:'0.115.0',commit:'5b7e59a8'}),true)
  assert.equal(supportsMapProbe({version:'v0.115.0',commit:'5b7e59a8'+'a'.repeat(32)}),true)
  assert.equal(supportsMapProbe({version:'0.116.0',commit:'5b7e59a8'}),false)
  assert.equal(supportsMapProbe({version:'0.115.0',commit:'wrong'}),false)
  assert.equal(supportsMapProbe(null),false)
  const release = new Native({Version:'v0.115.0',Commit:'5b7e59a8'})
  const releaseContext = {getClass:()=>new Native({_instance:new Native({ReleaseInfo:release})})} as unknown as GodotContext
  assert.deepEqual(readMapProbeBuild(releaseContext),{version:'v0.115.0',commit:'5b7e59a8'})
  release.values['<Commit>k__BackingField']=release.values.Commit
  delete release.values.Commit
  assert.equal(supportsMapProbe(readMapProbeBuild(releaseContext)),true,'source auto-property backing field')
  delete release.values['<Commit>k__BackingField']
  assert.equal(readMapProbeBuild(releaseContext),null,'unknown build does not authorize native diagnostic')
  const gate = new MapProbeGate()
  assert.equal(gate.shouldSample(false,true,1),false)
  assert.equal(gate.shouldSample(true,false,2),false)
  assert.equal(gate.shouldSample(true,true,3),true)
  assert.equal(gate.shouldSample(true,null,900),false)
  assert.equal(gate.shouldSample(true,true,1000),false,'unknown read must not reset throttle')
  assert.equal(gate.shouldSample(true,true,2503),true)
  assert.equal(gate.changed(observed),true)
  assert.equal(gate.changed(observed),false)
  assert.equal(gate.shouldSample(true,false,2504),false)
  assert.equal(gate.shouldSample(true,true,2505),true)
  assert.equal(gate.changed(observed),true)
  for(let i=0;i<7;i++) assert.equal(gate.changed({status:'unavailable',stage:'sample-'+i}),true)
  assert.equal(gate.shouldSample(true,true,100000),false,'at most eight changed samples per opening')
  assert.equal(gate.shouldSample(true,false,100001),false)
  assert.equal(gate.shouldSample(true,true,100002),true,'new opening resets cap')
  console.log('Map probe: opt-in throttling, strict dictionary coordinates/revision/count/identity, source enum, raw geometry, duplicate/torn/partial and privacy guards passed.')
}
