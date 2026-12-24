import assert from 'node:assert/strict'
import { NCombatRoom, NRun } from './models'
import { readEnemiesState, readPileState } from './readers'
import type { GodotContext } from './godot'
import type { RawSnapshot } from './readerProtocol'
import { buildHeadlessLiveState } from '../headless/LiveCombatState'
import { observedFoolArrowSlots, sameFoolArrowSlots } from '../../shared/foolArrowSlots'

// Pinned v0.115 private PlayerCombatState._arrows and ArrowSlot._status;
// native get() fixtures only, no guessed getters or game methods.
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
const slot = (status: unknown) => new NativeObject({ _status: status }, 'ArrowSlot')

function read(character: string, arrows: unknown) {
  const pile = () => new NativeObject({ _cards: new NativeList([]) })
  const combat = new NativeObject({
    _energy: 3, _stars: 0,
    DrawPile: pile(), Hand: pile(), DiscardPile: pile(), ExhaustPile: pile(), PlayPile: pile(),
    ...(arrows === undefined ? {} : { _arrows: arrows })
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
  return { observation: enemies.player.arrows, projection: buildHeadlessLiveState(snapshot), combatReads: combat.reads }
}

export function runFoolArrowSlotsTests() {
  const fixtures = []
  const wrappedEnum = (n: unknown) => new NativeObject({ value__: n }, 'ArrowStatus')
  for (const [statuses, expected] of [
    [[], []], [[0], ['retrieved']], [[1], ['away']],
    [[0, 1, 0, 1], ['retrieved', 'away', 'retrieved', 'away']],
    [[wrappedEnum(1), wrappedEnum(BigInt(0)), 1], ['away', 'retrieved', 'away']]
  ] as Array<[unknown[], string[]]>) {
    const { observation, projection } = read('FOOL', new NativeList(statuses.map(slot)))
    assert.deepEqual(observation, { status: 'observed', slots: expected })
    assert.ok(projection.ok, 'Valid slot array must project: ' + JSON.stringify(projection))
    assert.deepEqual(projection.state.player.arrow_slots, expected)
    fixtures.push(projection.state.player.arrow_slots)
  }
  const torn = new NativeList([slot(0)]); torn.mutate = true
  // Slot status mutation does not change List._version. Double sample detects it.
  const changingSlot = new class extends NativeObject {
    count = 0
    override get(key: string) { return key === '_status' ? this.count++ % 2 : super.get(key) }
  }({})
  for (const bad of [
    'not a list', new NativeObject({}), new NativeList([null]), new NativeList([slot(2)]),
    new NativeList([slot(-1)]), new NativeList([slot('0')]), new NativeList([slot(null)]),
    new NativeList([new NativeObject({})]), new NativeList([slot(wrappedEnum(9))]),
    new NativeList([slot(new NativeObject({ hasValue:false, value:0 }))]),
    new NativeObject({ _size:2, _version:0, _items:{ length:1, at:()=>slot(0) } }),
    new NativeObject({ _size:-1, _version:0 }),
    new NativeObject({ _size:4097, _version:0 }),
    torn, new NativeList([changingSlot]), new NativeList([new class extends NativeObject {
      override get(key: string) { if (key === '_status') throw Error('memory access failed'); return super.get(key) }
    }({})])
  ]) {
    const { observation, projection } = read('FOOL', bad)
    assert.equal(observation?.status, 'incomplete')
    assert.ok(!projection.ok && projection.reason.includes('partially read or malformed'))
  }
  for (const missing of [undefined, null]) {
    const { observation, projection } = read('FOOL', missing)
    assert.equal(observation?.status, 'unavailable')
    assert.ok(projection.ok, 'Unproven native accessor must retain previous advisor behavior')
    assert.equal('arrow_slots' in projection.state.player, false)
  }
  const other = read('IRONCLAD', torn)
  assert.equal(other.observation, undefined)
  assert.ok(other.projection.ok)
  assert.equal('arrow_slots' in other.projection.state.player, false)
  assert.ok(!other.combatReads.includes('_arrows'), 'Non-Fool reads unchanged')
  const expected = observedFoolArrowSlots(['away','retrieved','away'])!
  assert.ok(sameFoolArrowSlots(expected, expected.slice()))
  assert.ok(!sameFoolArrowSlots(expected, undefined), 'old host missing independently observed proof rejects')
  assert.ok(!sameFoolArrowSlots(expected, ['retrieved','away','away']), 'same counts in another order must reject')
  assert.ok(!sameFoolArrowSlots(expected, ['away','retrieved']))
  assert.ok(!sameFoolArrowSlots(expected, ['away','retrieved',null]))
  assert.equal(observedFoolArrowSlots(new Array(2)), null, 'sparse IPC array is malformed')
  assert.ok(sameFoolArrowSlots([], []), 'zero is a real observation')
  console.log('Fool arrow slots: real reader/projection fixtures, zero/repeated states, boxed enum, malformed/torn/status mutation, unavailable fallback, non-Fool isolation and host proof passed.')
  return fixtures
}
