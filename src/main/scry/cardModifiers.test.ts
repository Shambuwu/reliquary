import assert from 'node:assert/strict'
import { CardModel, CombatPowerModel, NCombatRoom, NRun } from './models'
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
function context(draw: NativeList, pileName = 'DrawPile', character = 'IRONCLAD', relics = new NativeList([]), owned = new NativeList([])): GodotContext {
  const pile = (cards = new NativeList([])) => new NativeObject({ _cards: cards })
  const player = new NativeObject({
    NetId: 1, Character: new NativeObject({Id:id(character)}), Deck: pile(owned), _relics: relics, _potionSlots: new NativeList([]),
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
function snapshot(draw: NativeList, pileName = 'DrawPile', character = 'IRONCLAD', relics = new NativeList([])): RawSnapshot {
  return {
    nGame: { roomType: 'combat' }, pile: readPileState(context(draw, pileName, character, relics)),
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
  const readOwned = (owned: NativeList) => readPileState(context(new NativeList([]), 'DrawPile', 'IRONCLAD', new NativeList([]), owned))
  const completeDeck = readOwned(new NativeList([card(),card()]))
  assert.equal(completeDeck?.deckSize,2)
  assert.equal(completeDeck?.deckPartial,false)
  assert.equal(completeDeck?.deck.length,2,'owned duplicate IDs are real cards')
  const emptyDeck = readOwned(new NativeList([]))
  assert.equal(emptyDeck?.deckSize,0)
  assert.equal(emptyDeck?.deckPartial,false,'true empty deck is authoritative')
  assert.equal(readOwned(new NativeList([null,card()]))?.deckPartial,true,'short owned deck')
  const changingOwned = new NativeList([card(),card()])
  changingOwned.mutate = true
  assert.equal(readOwned(changingOwned)?.deckPartial,true,'same-size version mutation is not a fresh owned deck')
  class MissingRevision extends NativeList {
    override get(key: string) { return key === '_version' ? null : super.get(key) }
  }
  assert.equal(readOwned(new MissingRevision([]))?.deckPartial,true,'missing revision cannot authorize even an empty deck')
  class ChangingSize extends NativeList {
    reads = 0
    override get(key: string) { return key === '_size' && ++this.reads >= 3 ? this.values.length+1 : super.get(key) }
  }
  assert.equal(readOwned(new ChangingSize([card()]))?.deckPartial,true,'size recheck rejects mutation even if the revision is unchanged')
  console.log('Owned deck: duplicates, exact zero, short, missing revision and same-size/size-mutated list passed.')
  console.log('Card modifiers: 8 readable shapes, 5 unreadable shapes, torn/null piles and live amount updates passed.')
}

// Exact v0.115 RocketPunch.cs and CardEnergyCost.cs at source commit
// 838dbced3bf16b02201c549e485af8ba032b5f57: owner-generated Status adds a
// relative -1 until played, NOT an absolute zero or end-turn expiration.
// None reads _base; Local applies the ordered modifiers. These fixtures
// model observed snapshots, not game hook execution.
export function runCardCostTests() {
  type Local = { amount: number; type: number; reduceOnly?: boolean }
  const nativeLocal = (m: Local) => new NativeObject({Amount:m.amount, Type:m.type, IsReduceOnly:m.reduceOnly ?? false})
  const cases: Array<{name:string; base:number; canonical?:number; x?:boolean; mods:Local[]; expected:number}> = [
    {name:'plain',base:2,mods:[],expected:2},
    {name:'Rocket Punch one generated Status',base:2,mods:[{amount:-1,type:2}],expected:1},
    {name:'Rocket Punch two generated Statuses',base:2,mods:[{amount:-1,type:2},{amount:-1,type:2}],expected:0},
    {name:'Rocket Punch retained until played after EndTurn',base:2,mods:[{amount:-1,type:2},{amount:-1,type:2}],expected:0},
    {name:'unrelated absolute zero',base:2,mods:[{amount:0,type:1}],expected:0},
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
        _localModifiers:new NativeList(i===slot?[nativeLocal({amount:-1,type:2}),nativeLocal({amount:-1,type:2})]:[])})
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
    assert.equal(cards[slot].current_cost,Math.max(0,0),'Local stacked relative-discount host contract matches')
  }
  for(const bad of ['missing','unknown type','mutating'] as const) {
    const locals=new NativeList(bad==='missing'?[null]:[nativeLocal({amount:0,type:bad==='unknown type'?99:1})])
    if(bad==='mutating')locals.mutate=true
    const native=card()
    native.fields._energyCost=new NativeObject({_base:2,Canonical:2,CostsX:false,_localModifiers:locals})
    assert.equal(toCardData(new CardModel(native)),null,bad)
    assert.equal(buildHeadlessLiveState(snapshot(new NativeList([native]))).ok,false,bad+' stays fail-closed')
  }
  console.log('Card cost parity: ' + cases.length + ' local-cost contracts, stacked Rocket Punch discounts, draw[16]/hand[5] ordered duplicates, JSON preservation and incomplete modifiers passed.')
  return fixtures
}

// Exact v0.115 CardModel.CurrentStarCost and SovereignBlade mutable decimal
// backing fields. Native get() fixtures, not a game simulation.
export function runRegentCardStateTests() {
  const fixtures: unknown[] = []
  type Case = {name:string; id:string; energy:number; base:number; temporary:number[]; local:number; spent:number; damage?:number; repeats?:number}
  const cases: Case[] = [
    {name:'Falling Star fixed stars',id:'FALLING_STAR',energy:0,base:2,temporary:[],local:2,spent:0},
    {name:'Regent temporary cost order',id:'QUASAR',energy:0,base:2,temporary:[0,1],local:1,spent:2},
    {name:'temporary zero is real',id:'FALLING_STAR',energy:0,base:2,temporary:[0],local:0,spent:0},
    {name:'Sovereign Blade retains no-star sentinel and Forge values',id:'SOVEREIGN_BLADE',energy:2,base:-1,temporary:[0],local:-1,spent:0,damage:26,repeats:2}
  ]
  function native(c:Case) {
    const raw=card()
    if(c.damage!==undefined) raw.fields._currentDamage=c.damage
    if(c.repeats!==undefined) raw.fields._currentRepeats=c.repeats
    raw.fields.Id=id(c.id)
    raw.fields._starCostSet=true
    raw.fields._baseStarCost=c.base
    raw.fields._temporaryStarCosts=new NativeList(c.temporary.map(Cost=>new NativeObject({Cost})))
    raw.fields._lastStarsSpent=c.spent
    raw.fields._energyCost=new NativeObject({_base:c.energy,Canonical:c.energy,CostsX:false,_localModifiers:new NativeList([])})
    return raw
  }
  for(const c of cases) {
    const raw=native(c)
    const result=buildHeadlessLiveState(snapshot(new NativeList([raw]),'Hand','REGENT'))
    assert.ok(result.ok,c.name)
    const expected=result.state.piles.hand[0]!
    assert.equal(expected.base_star_cost,c.base,c.name)
    assert.equal(expected.local_star_cost,c.local,c.name)
    assert.equal(expected.last_stars_spent,c.spent,c.name)
    assert.equal(expected.forge_damage,c.damage,c.name)
    assert.equal(expected.forge_repeats,c.repeats,c.name)
    fixtures.push({...c,expectedCards:result.state.piles.hand})
  }
  const changing=native(cases[3]!)
  const before=buildHeadlessLiveState(snapshot(new NativeList([changing]),'Hand','REGENT'))
  assert.ok(before.ok)
  changing.fields._currentDamage=42
  changing.fields._currentRepeats=3
  const after=buildHeadlessLiveState(snapshot(new NativeList([changing]),'Hand','REGENT'))
  assert.ok(after.ok)
  assert.equal(after.state.piles.hand[0]!.forge_damage,42)
  assert.equal(after.state.piles.hand[0]!.forge_repeats,3)
  assert.equal(before.state.piles.hand[0]!.forge_damage,26)
  // Decimal native box shapes are not guessed or coerced.
  changing.fields._currentDamage=new NativeObject({value:42})
  const unknown=buildHeadlessLiveState(snapshot(new NativeList([changing]),'Hand','REGENT'))
  assert.ok(unknown.ok)
  assert.equal(unknown.state.piles.hand[0]!.forge_damage,undefined)
  const uninitialized=native(cases[0]!)
  uninitialized.fields._starCostSet=false
  uninitialized.fields._baseStarCost=0
  const lazy=buildHeadlessLiveState(snapshot(new NativeList([uninitialized]),'Hand','REGENT'))
  assert.ok(lazy.ok)
  assert.equal(lazy.state.piles.hand[0]!.base_star_cost,undefined)
  assert.equal(lazy.state.piles.hand[0]!.local_star_cost,undefined)
  const torn=native(cases[1]!)
  ;(torn.fields._temporaryStarCosts as NativeList).mutate=true
  const tornResult=buildHeadlessLiveState(snapshot(new NativeList([torn]),'Hand','REGENT'))
  assert.ok(tornResult.ok)
  assert.equal(tornResult.state.piles.hand[0]!.local_star_cost,undefined)
  const ordinary=buildHeadlessLiveState(snapshot(new NativeList([native(cases[0]!)]),'Hand','DEFECT'))
  assert.ok(ordinary.ok)
  assert.equal(ordinary.state.piles.hand[0]!.base_star_cost,undefined)
  assert.equal(ordinary.state.piles.hand[0]!.last_stars_spent,undefined)
  const two=buildHeadlessLiveState(snapshot(new NativeList([native(cases[2]!),native(cases[0]!)]),'Hand','REGENT'))
  assert.ok(two.ok)
  assert.deepEqual(two.state.piles.hand.map(c=>c.local_star_cost),[0,2])
  console.log('Regent local star and Forge parity: 4 exact projection fixtures, ordered duplicates, real zero/no-star, unknown/torn, mutable Blade updates and non-Regent isolation passed.')
  return fixtures
}


// Native get() -> real inventory reader -> real headless JSON; fields from
// Flaaax/STS2-source @ 838dbced3bf16b02201c549e485af8ba032b5f57.
export function runIroncladRelicStateTests() {
  for (const count of [0, 2, 4, -1, 1.5, '2', null]) {
    const power = new CombatPowerModel(new NativeObject({
      _amount: 1, _internalData: new NativeObject({ attacksPlayedThisTurn: count })
    }))
    assert.equal(power.JugglingAttacksPlayedThisTurn, count === 0 || count === 2 || count === 4 ? count : null)
  }
  assert.equal(new CombatPowerModel(new NativeObject({ _amount: 1 })).JugglingAttacksPlayedThisTurn, null)
  class ChangingCounter extends NativeObject {
    private count = 0
    override get(key: string): unknown {
      return key === 'attacksPlayedThisTurn' ? this.count++ : super.get(key)
    }
  }
  const changing = new CombatPowerModel(new NativeObject({ _internalData: new ChangingCounter({}) }))
  assert.equal(changing.JugglingAttacksPlayedThisTurn, null, 'counter changes during the read')
  class ReplacedData extends NativeObject {
    private read = 0
    override get(key: string): unknown {
      return key === '_internalData'
        ? new NativeObject({ attacksPlayedThisTurn: 0 }, 'JugglingData', 'address-' + this.read++)
        : super.get(key)
    }
  }
  assert.equal(new CombatPowerModel(new ReplacedData({})).JugglingAttacksPlayedThisTurn, null,
    'internalData replacement is rejected even when the count stayed zero')
  const cases = [
    {id:'DEMON_TONGUE',field:'_triggeredThisTurn',key:'demon_tongue_triggered_this_turn'},
    {id:'RUINED_HELMET',field:'_usedThisCombat',key:'ruined_helmet_used_this_combat'},
    {id:'RED_SKULL',field:'_strengthApplied',key:'red_skull_strength_applied'}
  ] as const
  const allKeys = cases.map(c=>c.key)
  const fixtures: unknown[] = []
  function relic(idEntry: string, extra: Record<string, unknown> = {}) {
    return new NativeObject({Id:id(idEntry), _status:0, StackCount:-1, _isWax:false, _isMelted:false, ...extra}, idEntry)
  }
  function project(relics: NativeObject[]) {
    const input=snapshot(new NativeList([]),'DrawPile','IRONCLAD',new NativeList(relics))
    assert.equal(input.pile?.relicInstancesComplete,true,'optional flags never weaken required inventory reads')
    const result=buildHeadlessLiveState(input)
    assert.ok(result.ok)
    return JSON.parse(JSON.stringify(result.state)).relics as Array<Record<string, unknown>>
  }
  for(const c of cases) {
    for(const value of [false,true] as const) {
      const expected=project([relic(c.id,{[c.field]:value})])
      assert.equal(expected[0]![c.key],value,c.id+' exact boolean, including false')
      for(const key of allKeys.filter(k=>k!==c.key))assert.ok(!(key in expected[0]!),c.id+' no unrelated field')
      fixtures.push({...c,value,expected})
    }
    for(const value of [undefined,null,0,1,'false','true',{}]) {
      const expected=project([relic(c.id,value===undefined?{}:{[c.field]:value})])
      assert.ok(!(c.key in expected[0]!),c.id+' unknown/unreadable must be omitted, not assumed false')
    }
    const mutable=relic(c.id,{[c.field]:false})
    assert.equal(project([mutable])[0]![c.key],false)
    mutable.fields[c.field]=true
    assert.equal(project([mutable])[0]![c.key],true,c.id+' re-read live value on later poll')
    class TornRelic extends NativeObject {
      private reads=0
      override get(key:string):unknown {
        if(key===c.field)return this.reads++===0
        return super.get(key)
      }
    }
    const torn=new TornRelic(relic(c.id).fields,c.id)
    assert.ok(!(c.key in project([torn])[0]!),c.id+' torn flag never becomes observed')
    const unrelated=project([relic('BURNING_BLOOD',{[c.field]:true})])
    assert.ok(!(c.key in unrelated[0]!),c.id+' model identity guard')
    // Strict projection shape: malformed explicit boolean/foreign identity
    // must not sneak into an exact observation even if raw data was damaged.
    const malformed=snapshot(new NativeList([]),'DrawPile','IRONCLAD',new NativeList([relic(c.id)]))
    ;(malformed.pile!.relicInstances![0] as any).ironcladState={[c.key]:1}
    assert.equal(buildHeadlessLiveState(malformed).ok,false,c.id+' rejects nonboolean')
    const foreign=snapshot(new NativeList([]),'DrawPile','IRONCLAD',new NativeList([relic('BURNING_BLOOD')]))
    ;(foreign.pile!.relicInstances![0] as any).ironcladState={[c.key]:false}
    assert.equal(buildHeadlessLiveState(foreign).ok,false,c.id+' rejects foreign identity even for false')
  }
  // One inventory frame containing all three exact relics: order remains stable.
  const ordered=project(cases.map((c,i)=>relic(c.id,{[c.field]:i!==1})))
  assert.deepEqual(ordered.map(r=>r.id),cases.map(c=>c.id))
  cases.forEach((c,i)=>assert.equal(ordered[i]![c.key],i!==1))
  console.log('Ironclad relic parity: 6 exact booleans, unknown/malformed/torn reads, identity guard and ordered live inventory passed.')
  return fixtures
}

// Source-grounded: v0.115 CardModel.BaseReplayCount and ExtraReplayThisTurn
// independently back the number of replay iterations. SoldiersStew and
// Transfigure both increment the former, not the current-turn counter.
export function runCardReplayCountTests() {
  const genetic = (current: unknown, increased: unknown, address: string) =>
    new NativeObject({ ...card().fields, Id: id('GENETIC_ALGORITHM'),
      _currentBlock: current, _increasedBlock: increased }, 'GeneticAlgorithm', address)
  for (const [pile, key] of [['Hand', 'hand'], ['DrawPile', 'draw']] as const) {
    const cards = new NativeList([genetic(1, 0, 'original'), genetic(7, 6, 'second')])
    const raw = snapshot(cards, pile, 'DEFECT')
    const live = buildHeadlessLiveState(raw)
    assert.ok(live.ok)
    assert.deepEqual(live.state.piles[key].map(c => [c.genetic_current_block, c.genetic_increased_block]),
      [[1, 0], [7, 6]], 'ordered Genetic Algorithm instances retain mutable block')
    raw.pile![key][0]!.geneticBlock = { current: 1, increased: -1 }
    assert.equal(buildHeadlessLiveState(raw).ok, false, 'corrupt explicit observation')
    delete raw.pile![key][0]!.geneticBlock
    const invalid = buildHeadlessLiveState(raw)
    assert.equal(invalid.ok, false, 'missing observation must fail closed')
    if (!invalid.ok) assert.match(invalid.reason, /Genetic Algorithm block state is unobserved or invalid in (hand|draw)\[0\]/)
  }
  for (const [current, increased] of [[undefined, 0], [1, null], [0, 0], [1, -1], [1.5, 0], [3, '2']]) {
    assert.equal(buildHeadlessLiveState(snapshot(new NativeList([genetic(current, increased, 'bad')]))).ok, false)
  }
  const tornGenetic = genetic(4, 3, 'torn')
  const readGenetic = tornGenetic.get.bind(tornGenetic)
  let geneticReads = 0
  tornGenetic.get = key => key === '_increasedBlock' ? 3 + geneticReads++ : readGenetic(key)
  assert.equal(buildHeadlessLiveState(snapshot(new NativeList([tornGenetic]))).ok, false)
  const fixtures: Array<{ name: string; expectedCards: unknown[]; counters: Array<{ base: number; extra: number }> }> = []
  const make = (base: unknown, extra: unknown, instanceId: string) => {
    const native = card()
    // Soldiers Stew can modify multiple same-ID Strike instances, while Transfigure selects a single instance.
    return new NativeObject({ ...native.fields, Id: id('STRIKE_IRONCLAD'),
      _baseReplayCount: base, _extraReplayThisTurn: extra }, 'Strike', instanceId)
  }
  for (const [name, counters] of [
    { name: 'Soldiers Stew two Strikes', counters: [{ base: 1, extra: 0 }, { base: 1, extra: 0 }] },
    { name: 'Transfigure selected instance among duplicates', counters: [{ base: 0, extra: 1 }, { base: 2, extra: 0 }] },
    { name: 'True zero and temporary replay only', counters: [{ base: 0, extra: 0 }, { base: 0, extra: 2 }] }
  ].map(c => [c.name, c.counters] as const)) {
    const native = counters.map((c, i) => make(c.base, c.extra, 'replay-card-' + i))
    const result = buildHeadlessLiveState(snapshot(new NativeList(native), 'Hand'))
    assert.ok(result.ok)
    const cards = result.state.piles.hand
    assert.deepEqual(cards.map(c => [c.base_replay_count, c.extra_replay_this_turn]), counters.map(c => [c.base, c.extra]))
    fixtures.push({ name, counters, expectedCards: JSON.parse(JSON.stringify(cards)) })
  }
  const changing = make(0, 0, 'changing')
  const before = buildHeadlessLiveState(snapshot(new NativeList([changing]), 'DrawPile'))
  assert.ok(before.ok)
  changing.fields._baseReplayCount = 1
  changing.fields._extraReplayThisTurn = 2
  const after = buildHeadlessLiveState(snapshot(new NativeList([changing]), 'DrawPile'))
  assert.ok(after.ok)
  assert.equal(after.state.piles.draw[0]?.base_replay_count, 1)
  assert.equal(after.state.piles.draw[0]?.extra_replay_this_turn, 2)
  assert.equal(before.state.piles.draw[0]?.base_replay_count, 0)
  for (const bad of [null, undefined, -1, 1.5, '2', 0x80000000, Number.NaN]) {
    const value = make(bad, 0, 'invalid-base')
    if (bad === undefined) delete value.fields._baseReplayCount
    const result = buildHeadlessLiveState(snapshot(new NativeList([value]), 'Hand'))
    assert.ok(result.ok, 'unknown observation must preserve pile')
    assert.equal(result.state.piles.hand[0]?.base_replay_count, undefined)
    assert.equal(result.state.piles.hand[0]?.extra_replay_this_turn, 0)
  }
  const missingExtra = make(1, null, 'invalid-extra')
  const partial = buildHeadlessLiveState(snapshot(new NativeList([missingExtra]), 'Hand'))
  assert.ok(partial.ok)
  assert.equal(partial.state.piles.hand[0]?.base_replay_count, 1)
  assert.equal(partial.state.piles.hand[0]?.extra_replay_this_turn, undefined)
  const torn = make(1, 0, 'torn')
  let reads = 0
  const get = torn.get.bind(torn)
  torn.get = key => key === '_baseReplayCount' ? ++reads : get(key)
  const unstable = buildHeadlessLiveState(snapshot(new NativeList([torn]), 'Hand'))
  assert.ok(unstable.ok)
  assert.equal(unstable.state.piles.hand[0]?.base_replay_count, undefined)
  assert.equal(unstable.state.piles.hand[0]?.extra_replay_this_turn, 0)
  const malformed = snapshot(new NativeList([make(1, 0, 'malformed')]), 'Hand')
  malformed.pile!.hand[0]!.replayState = { baseReplayCount: -1, extraReplayThisTurn: 0 }
  assert.equal(buildHeadlessLiveState(malformed).ok, false, 'explicit malformed transport observation cannot match')
  console.log('Card replay count: all-class ordered instances, base/temporary separation, true zero, unknown/torn and malformed projection passed.')
  return fixtures
}
