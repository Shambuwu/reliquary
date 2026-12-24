import assert from 'node:assert/strict'
import { NGame, NRun, NRestSiteRoom, NRestSiteButton } from './models'
import { readVisibleItems } from './readers'
import type { GodotContext } from './godot'
import { PollRecovery } from './pollRecovery'

export function runRestSiteTests() {
  const calls:string[]=[]
  const screen:[number,number]=[1000,800]
  const fullscreen={castControl(){return this},getPosition:()=>[0,0],getSize:()=>screen,getBaseAddress:()=>1,getParent:()=>null}
  const objects:any[]=[]
  const native=(name:string,fields:Record<string,unknown>,node?:any)=>({
    getClassName:()=>name,
    get(key:string){calls.push(key);if(!Object.hasOwn(fields,key))throw new Error('No such property: '+key);return fields[key]},
    getNode:()=>node,getControl:()=>node,
  })
  const containerNode={castControl(){return this},getChildren:()=>objects.map(o=>({getDotNetCoreObject:()=>o})),
    getPosition:()=>[100,200],getSize:()=>[600,200],getBaseAddress:()=>2,getParent:()=>fullscreen,isVisible:()=>true}
  function button(type:string,{enabled=true,unclickable=false,executing=false,visible=true}: {enabled?:boolean;unclickable?:boolean;executing?:boolean;visible?:boolean}={}) {
    const node={castControl(){return this},getPosition:()=>[50,10],getSize:()=>[100,60],getBaseAddress:()=>3,getParent:()=>containerNode,isVisible:()=>visible}
    return native(NRestSiteButton.ClassName,{
      _option:native('MegaCrit.Sts2.Core.Entities.RestSite.'+type+'RestSiteOption',{}),
      _isEnabled:enabled,_isUnclickable:unclickable,_executingOption:executing,_isHovered:false,NativePtr:3
    },node)
  }
  objects.push(button('Heal'),button('Smith'),button('Mend'),button('Dig',{unclickable:true}),
    button('Lift',{enabled:false}),button('Cook',{executing:true}),button('Unknown'),button('Heal',{visible:false}))
  const fields={_roomExiting:false,_choicesContainer:native('Godot.Control',{NativePtr:2},containerNode)}
  const room=new NRestSiteRoom(native(NRestSiteRoom.ClassName,fields))
  const game={getCurrentScene:()=>({className:NRun.ClassName,GlobalUi:{getSize:()=>screen},getCurrentOverlay:()=>null,getCurrentRoom:()=>room})}
  const original=NGame.getInstance
  try {
    NGame.getInstance=(()=>game) as unknown as typeof NGame.getInstance
    const raw=readVisibleItems({} as GodotContext)!
    assert.equal(raw.source,'campfire')
    assert.deepEqual(raw.items.map(item=>item.id),['SMITH'],'duplicate queued old Heal is omitted, no Mend/disabled/unknown advice')
    objects.pop()
    assert.deepEqual(readVisibleItems({} as GodotContext)!.items.map(i=>i.id),['HEAL','SMITH'])
    assert.equal(raw.items[0]?.cx,.15)
    assert.equal(raw.items[0]?.cy,.2625)
    assert.ok(!calls.includes('Options')&&!calls.includes('Option')&&!calls.includes('IsEnabled')&&!calls.includes('OptionId'),
      'no computed property access even when native bridge rejects it')
    fields._roomExiting=true
    assert.deepEqual(readVisibleItems({} as GodotContext)!.items,[])
    fields._roomExiting=false
    containerNode.isVisible=()=>false
    assert.deepEqual(readVisibleItems({} as GodotContext)!.items,[])
  } finally {NGame.getInstance=original}

  // The actual log hit 20-failure restart and 40-failure game redetection
  // from only the optional item reader. Neither may affect core data.
  const gate=new PollRecovery()
  for(let i=0;i<120;i++)assert.deepEqual(gate.observe(['items']),{errorStreak:0,action:'none'})
  for(let i=1;i<=40;i++)assert.deepEqual(gate.observe(['pile','items']),
    {errorStreak:i,action:i===20?'restart':i===40?'redetect':'none'})
  assert.deepEqual(gate.observe([]),{errorStreak:0,action:'none'})
  for(let i=0;i<19;i++)gate.observe(['nGame'])
  assert.deepEqual(gate.observe(['items']),{errorStreak:0,action:'none'})
  assert.deepEqual(gate.observe(['enemies']),{errorStreak:1,action:'none'})
  gate.reset()
  assert.deepEqual(gate.observe(['items']),{errorStreak:0,action:'none'})
  console.log('Rest site native local-button reader and optional read recovery tests passed.')
}
