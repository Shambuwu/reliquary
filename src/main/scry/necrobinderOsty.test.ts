import assert from 'node:assert/strict'
import { NCombatRoom, NRun } from './models'
import { readEnemiesState } from './readers'
import type { GodotContext } from './godot'
import type { RawSnapshot } from './readerProtocol'
import { buildHeadlessLiveState } from '../headless/LiveCombatState'

// Native get-only fixture grounded in v0.115 PlayerCombatState._pets and
// Creature._petOwner. This traverses real readEnemiesState and projection.
class Native {
  constructor(public fields: Record<string, unknown>, private name = 'Fixture', private address = name) {}
  get(key: string): unknown {
    if (!(key in this.fields)) throw Error('No such property: ' + key)
    return this.fields[key]
  }
  getClassName() { return this.name }
  getBaseAddress() { return this.address }
}
class NativeList extends Native {
  version = 1
  torn = false
  constructor(public values: unknown[]) { super({}) }
  override get(key: string): unknown {
    if (key === '_size') return this.values.length
    if (key === '_version') return this.torn ? this.version++ : this.version
    if (key === '_items') return { length: this.values.length, at: (i: number) => this.values[i] }
    return super.get(key)
  }
}
function model(id: string) { return new Native({ Id: new Native({ Entry: id }) }) }
function fixture(character: string, localPets: (owner: Native) => NativeList | undefined, remote = false, missingLocal = false) {
  function player(netId: number, pets: (owner: Native) => NativeList | undefined) {
    const owner = new Native({ NetId: netId, Character: model(character), MaxEnergy: 3,
      Creature: new Native({ _currentHp: 40, _maxHp: 50, _block: 0, _powers: new NativeList([]) })
    }, 'Player', '0x' + netId)
    const list = pets(owner)
    owner.fields.PlayerCombatState = new Native({ ...(list === undefined ? {} : { _pets: list }), _energy: 3, _stars: 0 })
    return owner
  }
  const local = player(1, localPets)
  const other = player(2, owner => new NativeList([pet(owner, 99)]))
  const state = new Native({ _enemies: new NativeList([]), RoundNumber: 1, CurrentSide: 1 })
  const room = new Native({ _visuals: new Native({ CombatState: state }) }, NCombatRoom.ClassName)
  const run = new Native({
    _state: new Native({ _players: new NativeList(remote ? [other, missingLocal ? null : local] : [local]) }),
    _roomContainer: new Native({ _currentScene: room })
  }, NRun.ClassName)
  const game = new Native({ RootSceneContainer: new Native({ _currentScene: run }) })
  const ctx = { getClass: (name: string) => {
    if (name.endsWith('.NGame')) return new Native({ Instance: game })
    if (name.endsWith('.CombatManager')) return new Native({ Instance: new Native({ _turnState: null, IsInProgress: true }) })
    return new Native({ NetId: 1 })
  } } as unknown as GodotContext
  const getEnemies = NCombatRoom.prototype.getEnemyNCreatures
  try {
    NCombatRoom.prototype.getEnemyNCreatures = () => []
    return readEnemiesState(ctx)!
  } finally { NCombatRoom.prototype.getEnemyNCreatures = getEnemies }
}
function pet(owner: Native, hp: number) {
  return new Native({ Monster: model('OSTY'), _petOwner: owner, _currentHp: hp, _maxHp: 100, _block: 0,
    _powers: new NativeList([new Native({ Id: new Native({ Entry: 'DIE_FOR_YOU_POWER' }), _amount: 1, _skipNextDurationTick: false })])
  })
}
function projection(enemies: ReturnType<typeof fixture>, character = 'NECROBINDER') {
  const availability = Object.fromEntries(['draw','discard','play','hand','exhaust'].map(name => [name,true]))
  return buildHeadlessLiveState({
    nGame: { roomType: 'combat', characterId: character }, enemies,
    pile: { availability: { counts: availability, compositions: availability }, drawCount: 0, draw: [],
      discardCount: 0, discard: [], handCount: 0, hand: [], playCount: 0, play: [], exhaustCount: 0, exhaust: [],
      relicInstancesComplete: true, relicInstances: [], potionSlotsComplete: true, potionSlots: [] }
  } as unknown as RawSnapshot)
}
export function runNecrobinderOstyTests() {
  const missing = fixture('NECROBINDER', () => undefined)
  assert.equal(missing.player?.osty?.status, 'unobserved')
  const replayOnly = projection(missing)
  assert.ok(replayOnly.ok)
  assert.equal(JSON.stringify(replayOnly.state.player.osty), '{"observed":false}')
  const absent = projection(fixture('NECROBINDER', () => new NativeList([]), true))
  assert.ok(absent.ok)
  assert.ok(absent.state.player.osty && 'present' in absent.state.player.osty)
  assert.equal(absent.state.player.osty.present, false, 'remote Osty must not become local')
  for (const hp of [0, 7]) {
    const state = projection(fixture('NECROBINDER', owner => new NativeList([pet(owner, hp)]), true))
    assert.ok(state.ok)
    assert.ok(state.state.player.osty && 'present' in state.state.player.osty && state.state.player.osty.present)
    assert.equal(state.state.player.osty.current_hp, hp)
    assert.equal(state.state.player.osty.max_hp, 100)
    assert.equal(state.state.player.osty.powers[0]?.id, 'DIE_FOR_YOU_POWER')
  }
  assert.equal(fixture('NECROBINDER', () => undefined).player?.osty?.status, 'unknown', 'previously observed getter cannot become replay-only')
  const invalidCases: Array<(owner: Native) => NativeList> = [
    () => null as unknown as NativeList,
    () => new Native({}) as unknown as NativeList,
    () => new NativeList([null]), owner => new NativeList([pet(owner, 1), pet(owner, 2)]),
    () => new NativeList([pet(new Native({}, 'Player', 'other'), 2)]),
    owner => { const list = new NativeList([pet(owner, 1)]); list.torn = true; return list },
    owner => { const x = pet(owner, 1); delete x.fields._currentHp; return new NativeList([x]) },
    owner => { const x = pet(owner, 1); x.fields._powers = new NativeList([null]); return new NativeList([x]) }
  ]
  for (const pets of invalidCases) {
    const raw = fixture('NECROBINDER', pets)
    assert.equal(raw.player?.osty?.status, 'unknown')
    assert.equal(projection(raw).ok, false)
  }
  assert.equal(fixture('NECROBINDER', () => new NativeList([]), true, true).player, null, 'torn co-op player list cannot identify a remote as local')
  const other = projection(fixture('IRONCLAD', () => { const list = new NativeList([]); list.torn = true; return list }), 'IRONCLAD')
  assert.ok(other.ok)
  assert.equal(other.state.player.osty, undefined)
  console.log('Necrobinder local Osty reader and projection checks passed.')
}
