import assert from 'node:assert/strict'
import { NGame, NRun, NCardRewardAlternativeButton, NMerchantRoom } from './models'
import { readVisibleItems } from './readers'
import type { GodotContext } from './godot'

// Native Control fixture: local positions are top-left; fullscreen parent is
// the origin. Execute the actual tree walk and card-reward reader branch.
export function readSkipFixture(scale = 1, visible = true, hiddenHolders = 0) {
  const screen: [number, number] = [1000 * scale, 800 * scale]
  const fullscreen = {castControl() {return this},getPosition:()=>[0,0],getSize:()=>screen,getBaseAddress:()=>2,getParent:()=>null}
  const node = {castControl() {return this},getPosition:()=>[600*scale,600*scale],getSize:()=>[200*scale,40*scale],
    getBaseAddress:()=>1,getParent:()=>fullscreen,isVisible:()=>visible}
  const skip = new NCardRewardAlternativeButton({get:(key:string)=>key==='NativePtr'?1:false,getNode:()=>node,getControl:()=>node})
  const game = {getCurrentScene:()=>({className:NRun.ClassName,GlobalUi:{getSize:()=>screen},getCurrentOverlay:()=>({
    isNCardRewardSelectionScreen:()=>true,asNCardRewardSelectionScreen:()=>({_cardRow:{getCardHolders:()=>Array.from({length:hiddenHolders},()=>({getControl:()=>({isVisible:()=>false})}))},getSkipButton:()=>skip})
  })})}
  const original = NGame.getInstance
  try {
    NGame.getInstance = (()=>game) as unknown as typeof NGame.getInstance
    return readVisibleItems({} as GodotContext)!
  } finally {NGame.getInstance=original}
}
export function runSkipGeometryTests() {
  const raw=readSkipFixture()
  assert.equal(raw.source,'cardReward')
  assert.equal(raw.items.length,1)
  assert.equal(raw.rewardCardCount,0,'reader records all reward holders, distinct from Skip')
  const hidden=readSkipFixture(1,true,2)
  assert.equal(hidden.rewardCardCount,2,'hidden cards still count toward offer completeness')
  assert.equal(hidden.items.length,1,'invisible cards do not produce panels')
  assert.equal(raw.items[0]!.cx,.7,'Skip centre must include half button width')
  assert.equal(raw.items[0]!.cy,.775,'Skip centre must include half button height')
  assert.equal(raw.items[0]!.w,.2)
  assert.equal(raw.items[0]!.h,.05)
  assert.deepEqual(readSkipFixture(2),raw,'Uniform viewport/control scaling preserves normalized bounds')
  assert.equal(readSkipFixture(1,false).items.length,0,'Invisible Skip is absent')
}

export function readMerchantGeometryFixture(scale = 1, visible = true) {
  const room = Object.create(NMerchantRoom.prototype)
  const slot = {
    getCardId: () => 'A',
    getCost: () => 40,
    getControl: () => ({
      isVisible: () => visible,
      getGlobalPosition: () => [600 * scale, 160 * scale],
      getSize: () => [200 * scale, 320 * scale]
    })
  }
  Object.defineProperty(room, 'Inventory', {value:{
    IsOpen:true,getCharacterCardSlots:()=>[slot],getColorlessCardSlots:()=>[],
    getRelicSlots:()=>[],getPotionSlots:()=>[]
  }})
  const game = {getCurrentScene:()=>({className:NRun.ClassName,
    GlobalUi:{getSize:()=>[1000 * scale,800 * scale]},getCurrentOverlay:()=>null,getCurrentRoom:()=>room})}
  const original = NGame.getInstance
  try {
    NGame.getInstance = (()=>game) as unknown as typeof NGame.getInstance
    return readVisibleItems({} as GodotContext)!
  } finally { NGame.getInstance=original }
}
