import assert from 'node:assert/strict'
import { NCombatRoom, NRun } from './models'
import { readEnemiesState, readPileState } from './readers'
import type { GodotContext } from './godot'
import type { RawSnapshot } from './readerProtocol'
import { buildHeadlessLiveState } from '../headless/LiveCombatState'
import { observedDefectOrbQueue, sameDefectOrbQueue } from '../../shared/defectOrbQueue'

// v0.115 source/member contract: PlayerCombatState.OrbQueue, OrbQueue.Capacity
// and private _orbs: List<OrbModel>, inherited AbstractModel.Id auto-property.
// The mock exposes the native get() API, never a game method or guessed field.
class NativeObject {
  readonly reads: string[] = []
  constructor(readonly fields: Record<string, unknown>, private type = 'Fixture') {}
  get(key: string): unknown {
    this.reads.push(key)
    if (!(key in this.fields)) throw Error('No such property: ' + key)
    return this.fields[key]
  }
  getClassName(): string { return this.type }
  getBaseAddress(): string { return this.type }
  getNode(): unknown { return { getChildren: () => [] } }
}
class NativeList extends NativeObject {
  revision = 1
  mutate = false
  constructor(readonly values: unknown[]) { super({}) }
  override get(key: string): unknown {
    if (key === '_size') return this.values.length
    if (key === '_version') return this.mutate ? this.revision++ : this.revision
    if (key === '_items') return { length: this.values.length, at: (i: number) => this.values[i] }
    return super.get(key)
  }
}
const id = (Entry: string) => new NativeObject({ Entry })
const orb = (name: string, backing = false) => new NativeObject({
  [backing ? '<Id>k__BackingField' : 'Id']: id(name)
})
const queue = (capacity: unknown, orbs: NativeList, backing = false) => new NativeObject({
  [backing ? '<Capacity>k__BackingField' : 'Capacity']: capacity, _orbs: orbs
})

function read(character: string, orbQueue: unknown, backing = false) {
  const pile = () => new NativeObject({ _cards: new NativeList([]) })
  const combat = new NativeObject({
    _energy: 3, _stars: 0,
    DrawPile: pile(), Hand: pile(), DiscardPile: pile(), ExhaustPile: pile(), PlayPile: pile(),
    ...(orbQueue === undefined ? {} : { [backing ? '<OrbQueue>k__BackingField' : 'OrbQueue']: orbQueue })
  })
  const player = new NativeObject({
    NetId: 1, Character: new NativeObject({ Id: id(character) }), Deck: pile(), MaxEnergy: 3,
    _relics: new NativeList([]), _potionSlots: new NativeList([]),
    Creature: new NativeObject({ _powers: new NativeList([]), _currentHp: 50, _maxHp: 75, _block: 0 }),
    PlayerCombatState: combat
  })
  const room = new NativeObject({
    _enemyContainer: new NativeObject({ NativePtr: 1 }),
    _visuals: new NativeObject({
      CombatState: new NativeObject({ RoundNumber: 1, CurrentSide: 1, _enemies: new NativeList([]) })
    })
  }, NCombatRoom.ClassName)
  const run = new NativeObject({
    _state: new NativeObject({ _players: new NativeList([player]) }),
    _roomContainer: new NativeObject({ _currentScene: room })
  }, NRun.ClassName)
  const game = new NativeObject({ RootSceneContainer: new NativeObject({ _currentScene: run }) })
  const context = {
    getClass(name: string) {
      if (name === 'MegaCrit.Sts2.Core.Nodes.NGame') return new NativeObject({ Instance: game })
      if (name === 'MegaCrit.Sts2.Core.Combat.CombatManager') {
        return new NativeObject({ Instance: new NativeObject({ _turnState: new NativeObject({ IsInProgress: true }) }) })
      }
      return new NativeObject({ NetId: 1 })
    }
  } as unknown as GodotContext
  const enemies = readEnemiesState(context)
  assert.ok(enemies?.player)
  const snapshot = { nGame: { roomType: 'combat', characterId: character }, enemies, pile: readPileState(context), items: null } as RawSnapshot
  return { observation: enemies.player.orbQueue, projection: buildHeadlessLiveState(snapshot), combatReads: combat.reads }
}

export function runDefectOrbQueueTests() {
  const fixtures = []
  for (const [capacity, ids, backing] of [
    [0, [], false], [3, [], false], [3, ['LIGHTNING_ORB'], false],
    [3, ['DARK_ORB','FROST_ORB','DARK_ORB'], false],
    [4, ['GLASS_ORB','FROST_ORB','PLASMA_ORB'], true],
    [10, ['PLASMA_ORB','LIGHTNING_ORB'], false]
  ] as Array<[number, string[], boolean]>) {
    const { observation, projection } = read('DEFECT', queue(capacity, new NativeList(ids.map(name => orb(name, backing))), backing), backing)
    assert.deepEqual(observation, { status: 'observed', queue: { capacity, ids } })
    assert.ok(projection.ok, 'Valid queue must project: ' + JSON.stringify(projection))
    assert.deepEqual(projection.state.player.orb_queue, { capacity, ids })
    fixtures.push(projection.state.player.orb_queue)
  }
  const torn = new NativeList([orb('GLASS_ORB')]); torn.mutate = true
  const changingCapacity = new class extends NativeObject {
    count = 0
    override get(key: string) { return key === 'Capacity' ? 3 + this.count++ : super.get(key) }
  }({ _orbs: new NativeList([orb('DARK_ORB')]) })
  for (const bad of [
    queue(-1, new NativeList([])), queue(11, new NativeList([])), queue('3', new NativeList([])),
    queue(0, new NativeList([orb('DARK_ORB')])), queue(3, new NativeList([null])),
    queue(3, new NativeList([orb('')])), queue(3, new NativeList([new NativeObject({})])),
    queue(3, torn), changingCapacity, new class extends NativeObject {
      override get(key: string) { if (key === 'Capacity') throw Error('memory access failed'); return super.get(key) }
    }({ _orbs: new NativeList([]) })
  ]) {
    const { observation, projection } = read('DEFECT', bad)
    assert.equal(observation?.status, 'incomplete')
    assert.ok(!projection.ok && projection.reason.includes('partially read or malformed'))
  }
  for (const missing of [undefined, null, new NativeObject({}), new NativeObject({Capacity:3}), new NativeObject({Capacity:null}), new NativeObject({Capacity:3,_orbs:null})]) {
    const { observation, projection } = read('DEFECT', missing)
    assert.equal(observation?.status, 'unavailable')
    assert.ok(projection.ok, 'Unproven native accessor must retain previous advisor behavior')
    assert.equal('orb_queue' in projection.state.player, false)
  }
  const other = read('IRONCLAD', queue(3,torn))
  assert.equal(other.observation, undefined)
  assert.ok(other.projection.ok)
  assert.equal('orb_queue' in other.projection.state.player, false)
  assert.ok(!other.combatReads.includes('OrbQueue'), 'Non-Defect reads unchanged')

  const expected = {capacity:3, ids:['DARK_ORB','GLASS_ORB']}
  assert.ok(sameDefectOrbQueue(expected, {...expected, mutable_values:[{dark_evoke_base:12}, {glass_passive_base:3}]}))
  assert.ok(!sameDefectOrbQueue(expected, undefined), 'old host with missing proof rejects observed queue')
  assert.ok(!sameDefectOrbQueue(expected, {capacity:3, ids:['GLASS_ORB','DARK_ORB']}))
  assert.ok(!sameDefectOrbQueue(expected, {capacity:4, ids:expected.ids}))
  assert.equal(observedDefectOrbQueue({capacity:3, ids:[null]}), null)
  console.log('Defect orb queue: real reader/projection fixtures, zero/empty, order/duplicates, backing fields, malformed/torn, unavailable fallback, non-Defect isolation and host proof passed.')
  return fixtures
}
