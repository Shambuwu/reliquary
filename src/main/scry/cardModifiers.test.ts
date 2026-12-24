import assert from 'node:assert/strict'
import { CardModel, NCombatRoom, NRun } from './models'
import { readPileState, toCardData } from './readers'
import { buildHeadlessLiveState } from '../headless/LiveCombatState'
import type { GodotContext } from './godot'
import type { RawSnapshot } from './readerProtocol'

// Source-grounded native-member fixtures, not a simulation of modifier effects.
// Hexpion/Slay-the-spire-2 @ 64ed626b7ec9692bc54536b0123fc3cb580c28da:
// Core/Models/{EnchantmentModel,AfflictionModel}.cs: Amount -> _amount;
// EnchantmentModel.Status -> _status; EnchantmentStatus: Normal=0, Disabled=1.
// Sharp/Corrupted/Smog/Hexed inherit these fields. Tainted is confirmed in
// Flaaax/STS2-source @ 838dbced3bf16b02201c549e485af8ba032b5f57,
// src/Core/Models/Afflictions/Tainted.cs and Powers/VitalSparkPower.cs.
// Like the native binding, expose get() only. Inherited computed properties
// Amount/Status deliberately do not resolve; no getFieldValue() shortcut.
class NativeObject {
  constructor(public fields: Record<string, unknown>, private type = 'Fixture', private address = type) {}
  get(key: string): unknown {
    if (!(key in this.fields)) throw new Error('No such property: ' + key)
    return this.fields[key]
  }
  getClassName(): string { return this.type }
  getBaseAddress(): string { return this.address }
}
class NativeList extends NativeObject {
  revision = 1
  mutate = false
  constructor(public values: unknown[]) { super({}) }
  override get(key: string): unknown {
    if (key === '_size') return this.values.length
    if (key === '_version') return this.mutate ? this.revision++ : this.revision
    if (key === '_items') return { length: this.values.length, at: (i: number) => this.values[i] }
    return super.get(key)
  }
}
const id = (Entry: string) => new NativeObject({ Entry })
const modifier = (name: string, amount: unknown, status?: unknown) => new NativeObject({
  Id: id(name), _amount: amount, ...(status === undefined ? {} : { _status: status })
}, name)
function card(enchantment: NativeObject | null = null, affliction: NativeObject | null = null): NativeObject {
  return new NativeObject({
    Id: id('DEFEND'), _currentUpgradeLevel: 1, Enchantment: enchantment, Affliction: affliction,
    _deckVersion: null, CanonicalEnergyCost: 1, Type: 2, Rarity: 1, _pool: null,
    _energyCost: new NativeObject({ _base: 1, Canonical: 1, CostsX: false, _localModifiers: new NativeList([]) })
  }, 'Defend', 'card-1')
}
function context(draw: NativeList, pileName = 'DrawPile'): GodotContext {
  const pile = (cards = new NativeList([])) => new NativeObject({ _cards: cards })
  const player = new NativeObject({
    NetId: 1, Deck: pile(), _relics: new NativeList([]), _potionSlots: new NativeList([]),
    PlayerCombatState: new NativeObject(Object.fromEntries(
      ['DrawPile', 'Hand', 'DiscardPile', 'ExhaustPile', 'PlayPile'].map(name => [name, pile(name === pileName ? draw : undefined)])))
  })
  const run = new NativeObject({
    _state: new NativeObject({ _players: new NativeList([player]) }),
    _roomContainer: new NativeObject({ _currentScene: new NativeObject({}, NCombatRoom.ClassName) })
  }, NRun.ClassName)
  const game = new NativeObject({ RootSceneContainer: new NativeObject({ _currentScene: run }) })
  return { getClass: (name: string) => {
    if (name === 'MegaCrit.Sts2.Core.Nodes.NGame') return new NativeObject({ Instance: game })
    return new NativeObject({ NetId: 1 })
  } } as unknown as GodotContext
}
function snapshot(draw: NativeList, pileName = 'DrawPile'): RawSnapshot {
  return {
    nGame: { roomType: 'combat' }, pile: readPileState(context(draw, pileName)),
    enemies: {
      enemiesComplete: true, enemies: [], roundNumber: 1, isCombatInProgress: true, currentSide: 1,
      player: { energy: 3, maxEnergy: 3, stars: 0, currentHp: 50, maxHp: 60, block: 0, powers: [], powersComplete: true }
    }, items: null
  } as unknown as RawSnapshot
}
export function runCardModifierTests(): void {
  const cases: Array<[string, NativeObject | null, NativeObject | null]> = [
    ['plain', null, null],
    ['sharp', modifier('SHARP', 3, 0), null],
    ['disabled enchantment', modifier('CORRUPTED', 0, 1), null],
    ['tainted', null, modifier('TAINTED', 2)],
    ['stacked tainted', null, modifier('TAINTED', 6)],
    ['smog', null, modifier('SMOG', 0)],
    ['hexed', null, modifier('HEXED', 1)],
    ['combined', modifier('SHARP', 4, 0), modifier('TAINTED', 3)]
  ]
  for (const [label, enchantment, affliction] of cases) {
    const native = card(enchantment, affliction)
    const raw = toCardData(new CardModel(native))
    assert.ok(raw, label + ' must remain readable')
    const input = snapshot(new NativeList([native]))
    assert.equal(input.pile?.availability.compositions.draw, true, label + ' pile completeness')
    const result = buildHeadlessLiveState(input)
    assert.ok(result.ok, label + ': ' + (!result.ok ? result.reason : ''))
    const projected = result.state.piles.draw[0]!
    assert.equal(projected.enchantment, enchantment ? (enchantment.fields.Id as NativeObject).fields.Entry : null)
    assert.equal(projected.enchantment_amount, enchantment?.fields._amount ?? 0)
    assert.equal(projected.enchantment_status, enchantment?.fields._status ?? 0)
    assert.equal(projected.affliction, affliction ? (affliction.fields.Id as NativeObject).fields.Entry : null)
    assert.equal(projected.affliction_amount, affliction?.fields._amount ?? 0)
    assert.equal(projected.upgrade_level, 1)
  }
  // A valid public getter must not hide an unreadable required backing field.
  for (const [label, enchantment, affliction] of [
    ['missing amount', new NativeObject({ Id: id('SHARP'), Amount: 4, _status: 0 }), null],
    ['missing status', modifier('SHARP', 4), null],
    ['wrong amount type', null, modifier('TAINTED', '2')],
    ['null amount', null, modifier('TAINTED', null)],
    ['missing identity', new NativeObject({ _amount: 1, _status: 0 }), null]
  ] as Array<[string, NativeObject | null, NativeObject | null]>) {
    const native = card(enchantment, affliction)
    assert.equal(toCardData(new CardModel(native)), null, label)
    const input = snapshot(new NativeList([native, card()]))
    assert.equal(input.pile?.drawCount, 2, label + ' keeps known count')
    assert.equal(input.pile?.draw.length, 1, label + ' preserves other cards')
    const result = buildHeadlessLiveState(input)
    assert.ok(!result.ok && result.reason === 'The draw pile is not completely readable.', label)
  }
  const changing = new NativeList([card()])
  changing.mutate = true
  assert.equal(snapshot(changing).pile?.availability.compositions.draw, false, 'torn list stays incomplete')
  const missingSlot = buildHeadlessLiveState(snapshot(new NativeList([null, card()])))
  assert.equal(missingSlot.ok, false, 'null pile slot stays incomplete')
  // A changing Tainted amount must be reread, never cached with static card metadata.
  const tainted = modifier('TAINTED', 2)
  const mutable = new CardModel(card(null, tainted))
  assert.equal(toCardData(mutable)?.afflictionAmount, 2)
  tainted.fields._amount = 7
  assert.equal(toCardData(mutable)?.afflictionAmount, 7)
  console.log('Card modifiers: 8 readable shapes, 5 unreadable shapes, torn/null piles and live amount updates passed.')
}

// CardEnergyCost/LocalCostModifier semantics: hongyipan152/STS2SourceCode
// d3db818409984371aa5582b94c55877ee2f72e3e, src/Core/Entities/Cards/*.cs.
// RocketPunch.AfterCardGeneratedForCombat sets a local absolute zero until
// end-of-turn or play. None reads _base; Local applies the ordered modifiers.
export function runCardCostTests() {
  type Local = { amount: number; type: number; reduceOnly?: boolean }
  const nativeLocal = (m: Local) => new NativeObject({Amount:m.amount, Type:m.type, IsReduceOnly:m.reduceOnly ?? false})
  const cases: Array<{name:string; base:number; canonical?:number; x?:boolean; mods:Local[]; expected:number}> = [
    {name:'plain',base:2,mods:[],expected:2},
    {name:'Rocket Punch status-generated discount',base:2,mods:[{amount:0,type:1}],expected:0},
    {name:'expired local removed',base:2,mods:[],expected:2},
    {name:'upgraded/custom base',base:1,canonical:2,mods:[],expected:1},
    {name:'relative discount',base:2,mods:[{amount:-1,type:2}],expected:1},
    {name:'absolute then relative',base:2,mods:[{amount:0,type:1},{amount:1,type:2}],expected:1},
    {name:'relative then absolute',base:2,mods:[{amount:1,type:2},{amount:0,type:1}],expected:0},
    {name:'reduce-only absolute',base:2,mods:[{amount:3,type:1,reduceOnly:true}],expected:2},
    {name:'reduce-only relative',base:2,mods:[{amount:1,type:2,reduceOnly:true}],expected:2},
    {name:'negative clamped',base:2,mods:[{amount:-4,type:2}],expected:0},
    {name:'X bypasses local modifier',base:0,x:true,mods:[{amount:2,type:1}],expected:0},
    {name:'unplayable sentinel bypasses locals',base:-1,mods:[{amount:2,type:1}],expected:0}
  ]
  const fixtures: unknown[] = []
  for (const c of cases) {
    const native = card(modifier('SHARP',2,0),modifier('TAINTED',3))
    native.fields.Id=id('ROCKET_PUNCH')
    native.fields._energyCost=new NativeObject({_base:c.base,Canonical:c.canonical ?? c.base,CostsX:c.x ?? false,_localModifiers:new NativeList(c.mods.map(nativeLocal))})
    const live=buildHeadlessLiveState(snapshot(new NativeList([native])))
    assert.ok(live.ok,c.name)
    fixtures.push({...c, expectedCards: live.state.piles.draw})
    assert.equal(live.state.piles.draw[0]!.current_cost,c.expected,c.name)
    assert.equal(live.state.piles.draw[0]!.default_cost,c.canonical ?? c.base,c.name)
    assert.equal(live.state.piles.draw[0]!.costs_x,c.x ?? false,c.name)
    assert.equal(live.state.piles.draw[0]!.affliction_amount,3)
    assert.equal(live.state.piles.draw[0]!.enchantment_amount,2)
  }
  // Same-ID cards remain ordered, with distinct local costs. Exercise both
  // reported slot shapes through native reader -> actual expected-state JSON.
  for(const [pileName,key,slot] of [['DrawPile','draw',16],['Hand','hand',5]] as const) {
    const natives=Array.from({length:slot+1},(_,i)=>{
      const raw=card()
      raw.fields.Id=id('ROCKET_PUNCH')
      raw.fields._energyCost=new NativeObject({_base:2,Canonical:2,CostsX:false,
        _localModifiers:new NativeList(i===slot?[nativeLocal({amount:0,type:1})]:[])})
      return new NativeObject(raw.fields,'RocketPunch','rocket-'+i)
    })
    const result=buildHeadlessLiveState(snapshot(new NativeList(natives),pileName))
    assert.ok(result.ok)
    const cards=JSON.parse(JSON.stringify(result.state)).piles[key]
    assert.equal(cards[slot].id,'ROCKET_PUNCH')
    assert.equal(cards[slot].current_cost,0)
    assert.equal(cards[slot-1].current_cost,2)
    assert.equal(cards[slot].default_cost,2)
    // Contract reproduction: the old host's None result was _base=2.
    assert.notEqual(cards[slot].current_cost,2,'Old unmodified host cost must reject the discounted card')
    assert.equal(cards[slot].current_cost,Math.max(0,0),'Local absolute-zero host contract matches')
  }
  for(const bad of ['missing','unknown type','mutating'] as const) {
    const locals=new NativeList(bad==='missing'?[null]:[nativeLocal({amount:0,type:bad==='unknown type'?99:1})])
    if(bad==='mutating')locals.mutate=true
    const native=card()
    native.fields._energyCost=new NativeObject({_base:2,Canonical:2,CostsX:false,_localModifiers:locals})
    assert.equal(toCardData(new CardModel(native)),null,bad)
    assert.equal(buildHeadlessLiveState(snapshot(new NativeList([native]))).ok,false,bad+' stays fail-closed')
  }
  console.log('Card cost parity: 12 local-cost contracts, draw[16]/hand[5] ordered duplicates, JSON preservation and incomplete modifiers passed.')
  return fixtures
}
