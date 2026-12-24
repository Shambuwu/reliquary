import assert from 'node:assert/strict'
import { classStateProofFailure } from '../ClassStateProof'
import type { HeadlessLiveState, HeadlessCard } from '../LiveCombatState'

function state(): HeadlessLiveState {
  return { round_number: 1, current_side: 1, player: {energy:3,max_energy:3,stars:0,current_hp:40,max_hp:70,block:0,powers:[]},
    enemies:[],piles:{hand:[],draw:[],discard:[],play:[],exhaust:[]},relics:[],potion_slots:[] }
}
const card = (values: Partial<HeadlessCard> = {}): HeadlessCard => ({id:'SOVEREIGN_BLADE',upgrade_level:0,enchantment:null,enchantment_amount:0,enchantment_status:0,affliction:null,affliction_amount:0,costs_x:false,current_cost:0,default_cost:0,...values})
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T
export function runClassStateProofTests() {
  const genetic = state()
  genetic.piles.draw = [
    card({id:'GENETIC_ALGORITHM',genetic_current_block:1,genetic_increased_block:0}),
    card({id:'GENETIC_ALGORITHM',genetic_current_block:7,genetic_increased_block:6})
  ]
  const hostGenetic = copy(genetic)
  assert.equal(classStateProofFailure(genetic,hostGenetic), null)
  delete hostGenetic.piles.draw[0]!.genetic_increased_block
  assert.match(classStateProofFailure(genetic,hostGenetic)!, /Repair SpireNet.*genetic_increased_block/)
  hostGenetic.piles.draw[0]!.genetic_increased_block = 0
  hostGenetic.piles.draw.reverse()
  assert.match(classStateProofFailure(genetic,hostGenetic)!, /draw\[0\].*genetic_current_block differs/)
  const juggling = {id:'JUGGLING_POWER',amount:1,skip_next_duration_tick:false,juggling_attacks_played_this_turn:0}
  const otherPower = {id:'OTHER_POWER',amount:1,skip_next_duration_tick:false}
  for (const owner of ['player', 'enemy', 'osty'] as const) {
    const live = state()
    if (owner === 'player') live.player.powers = [otherPower, juggling]
    if (owner === 'enemy') live.enemies = [{
      model_id:'ENEMY',next_move_id:'ATTACK',current_hp:3,max_hp:3,block:0,powers:[otherPower,juggling]
    }]
    if (owner === 'osty') live.player.osty = {
      present:true,current_hp:3,max_hp:3,block:0,powers:[otherPower,juggling]
    }
    const host = copy(live)
    const powers = owner === 'player' ? host.player.powers : owner === 'enemy' ? host.enemies[0]!.powers
      : (host.player.osty as {powers: typeof host.player.powers}).powers
    assert.equal(classStateProofFailure(live,host),null, owner + ' real zero')
    delete powers[1]!.juggling_attacks_played_this_turn
    assert.match(classStateProofFailure(live,host)!, /Repair SpireNet.*Juggling/)
    powers[1]!.juggling_attacks_played_this_turn = 2
    assert.match(classStateProofFailure(live,host)!, /Juggling attack count differs/)
    powers[1]!.juggling_attacks_played_this_turn = 0
    powers.reverse()
    assert.match(classStateProofFailure(live,host)!, /Juggling identity differs/)
  }
  const expected = state()
  assert.equal(classStateProofFailure(expected, {}), null, 'no independent class observations: prior behavior')
  expected.player.arrow_slots = []
  assert.equal(classStateProofFailure(expected, copy(expected)), null, 'observed zero arrow slots')
  assert.match(classStateProofFailure(expected, {})!, /Repair SpireNet.*Fool/)
  expected.player.arrow_slots = ['retrieved','away','retrieved']
  const reversedArrows = copy(expected)
  reversedArrows.player.arrow_slots = ['away','retrieved','retrieved']
  assert.match(classStateProofFailure(expected, reversedArrows)!, /Fool arrow slots differs/)
  assert.equal(classStateProofFailure(expected, copy(expected)), null)
  delete expected.player.arrow_slots
  expected.player.osty = { observed:false }
  assert.equal(classStateProofFailure(expected, {}), null, 'replay-only Osty remains unobserved')
  expected.player.osty = { present:false }
  assert.match(classStateProofFailure(expected,{})!, /Repair SpireNet/)
  assert.equal(classStateProofFailure(expected,copy(expected)),null,'verified absence')
  const dead = {present:true as const,current_hp:0,max_hp:8,block:0,powers:[{id:'DIE_FOR_YOU_POWER',amount:1,skip_next_duration_tick:false}]}
  expected.player.osty = dead
  assert.equal(classStateProofFailure(expected,copy(expected)),null,'dead is observed, not absent')
  let actual = copy(expected)
  actual.player.osty = {present:false}
  assert.match(classStateProofFailure(expected,actual)!, /presence differs/)
  actual = copy(expected)
  if (actual.player.osty && 'present' in actual.player.osty && actual.player.osty.present) actual.player.osty.powers[0]!.skip_next_duration_tick = true
  assert.match(classStateProofFailure(expected,actual)!, /lifecycle differs/)
  expected.player.osty = {observed:false}
  expected.player.orb_queue = {capacity:0,ids:[]}
  assert.equal(classStateProofFailure(expected,copy(expected)),null,'real zero orb capacity')
  assert.match(classStateProofFailure(expected,{})!, /Repair SpireNet/)
  delete expected.player.orb_queue
  expected.relics = [{id:'DEMON_TONGUE',status:0,stack_count:0,is_wax:false,is_melted:false,demon_tongue_triggered_this_turn:false}]
  actual = copy(expected)
  assert.equal(classStateProofFailure(expected,actual),null,'false relic flag is observed')
  delete actual.relics[0]!.demon_tongue_triggered_this_turn
  assert.match(classStateProofFailure(expected,actual)!, /Repair SpireNet/)
  actual = copy(expected)
  actual.relics[0]!.demon_tongue_triggered_this_turn = true
  assert.match(classStateProofFailure(expected,actual)!, /differs/)
  expected.relics = []
  expected.piles.hand = [card({base_star_cost:-1,local_star_cost:-1,last_stars_spent:0,forge_damage:5,forge_repeats:1}),card({forge_damage:9,forge_repeats:2})]
  actual = copy(expected)
  assert.equal(classStateProofFailure(expected,actual),null,'exact zero, sentinel and mutable duplicate')
  actual.piles.hand.reverse()
  assert.match(classStateProofFailure(expected,actual)!, /Regent hand\[0\].*Repair SpireNet|Repair SpireNet.*Regent hand\[0\]|Regent hand\[0\].*differs/)
  actual = copy(expected)
  delete actual.piles.hand[1]!.forge_repeats
  assert.match(classStateProofFailure(expected,actual)!, /Repair SpireNet.*forge_repeats/)
  expected.piles.hand = [card({id:'STRIKE',base_replay_count:0,extra_replay_this_turn:2}),card({id:'STRIKE',base_replay_count:1,extra_replay_this_turn:0})]
  actual = copy(expected)
  assert.equal(classStateProofFailure(expected,actual),null,'base and temporary replay counts independently observed')
  actual.piles.hand.reverse()
  assert.match(classStateProofFailure(expected,actual)!, /Card hand\[0\].*base_replay_count differs/)
  actual = copy(expected)
  delete actual.piles.hand[0]!.base_replay_count
  assert.match(classStateProofFailure(expected,actual)!, /Repair SpireNet.*base_replay_count/)

}
