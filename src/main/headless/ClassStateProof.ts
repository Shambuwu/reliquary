import type { HeadlessLiveState } from './LiveCombatState'
import { sameDefectOrbQueue } from '../../shared/defectOrbQueue'
import { sameFoolArrowSlots } from '../../shared/foolArrowSlots'
import type { IroncladRelicKey } from '../../shared/ironcladRelicState'

const relicKeys: IroncladRelicKey[] = ['demon_tongue_triggered_this_turn', 'ruined_helmet_used_this_combat', 'red_skull_strength_applied']
const regentCardKeys = ['base_star_cost', 'local_star_cost', 'last_stars_spent', 'forge_damage', 'forge_repeats'] as const
const cardKeys = [...regentCardKeys, 'base_replay_count', 'extra_replay_this_turn',
  'genetic_current_block', 'genetic_increased_block'] as const
const obj = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
const arr = (value: unknown): unknown[] | null => Array.isArray(value) ? value : null
const missing = (name: string) => 'Repair SpireNet to verify ' + name + ' (host decision snapshot omitted the observation).'
const mismatch = (name: string) => name + ' differs from the host decision snapshot. Policy output was not requested.'

function jugglingProof(
  expected: HeadlessLiveState['player']['powers'], actual: unknown, owner: string
): string | null {
  const powers = arr(actual)
  for (const [i, want] of expected.entries()) {
    if (want.juggling_attacks_played_this_turn === undefined) continue
    const got = obj(powers?.[i])
    const label = owner + ' power ' + i + ' Juggling'
    if (!got || got.id === undefined || got.amount === undefined) return missing(label + ' identity')
    if (got.id !== want.id || got.amount !== want.amount) return mismatch(label + ' identity')
    if (got.juggling_attacks_played_this_turn == null) return missing(label + ' attack count')
    if (got.juggling_attacks_played_this_turn !== want.juggling_attacks_played_this_turn) {
      return mismatch(label + ' attack count')
    }
  }
  return null
}

/** An older host can report a match after ignoring newly introduced expected
 * fields. Corroborate only the actual independent observations in the root
 * decision; never make unknown/purely replay-inferred state a requirement. */
export function classStateProofFailure(expected: HeadlessLiveState, actual: unknown): string | null {
  const state = obj(actual)
  const player = obj(state?.player)
  const playerJuggling = jugglingProof(expected.player.powers, player?.powers, 'Player')
  if (playerJuggling) return playerJuggling
  const enemies = arr(state?.enemies)
  for (const [i, enemy] of expected.enemies.entries()) {
    if (!enemy.powers.some(power => power.juggling_attacks_played_this_turn !== undefined)) continue
    const other = obj(enemies?.[i])
    if (other?.model_id === undefined) return missing('enemy ' + i + ' identity for Juggling')
    if (other.model_id !== enemy.model_id) return mismatch('Enemy ' + i + ' identity for Juggling')
    const problem = jugglingProof(enemy.powers, other.powers, 'Enemy ' + i)
    if (problem) return problem
  }
  const slots = expected.player.arrow_slots
  if (slots !== undefined && !sameFoolArrowSlots(slots, player?.arrow_slots)) {
    return player?.arrow_slots === undefined ? missing('the observed Fool arrow slots') : mismatch('Fool arrow slots')
  }
  const queue = expected.player.orb_queue
  if (queue && !sameDefectOrbQueue(queue, player?.orb_queue)) {
    return player?.orb_queue === undefined ? missing('the observed Defect orb queue') : mismatch('Defect orb queue')
  }
  const osty = expected.player.osty
  if (osty && 'present' in osty) {
    const pet = obj(player?.osty)
    if (!pet || pet.present === undefined) return missing('the observed local Osty state')
    if (pet.present !== osty.present) return mismatch('Local Osty presence')
    if (osty.present) {
      for (const key of ['current_hp', 'max_hp', 'block'] as const) {
        if (pet[key] === undefined) return missing('local Osty ' + key)
        if (pet[key] !== osty[key]) return mismatch('Local Osty ' + key)
      }
      const powers = arr(pet.powers)
      const ostyJuggling = jugglingProof(osty.powers, powers, 'Local Osty')
      if (ostyJuggling) return ostyJuggling
      if (!powers) return missing('local Osty powers')
      if (powers.length !== osty.powers.length) return mismatch('Local Osty powers')
      for (let i = 0; i < osty.powers.length; i++) {
        const want = osty.powers[i]!
        const got = obj(powers[i])
        if (!got || got.id === undefined || got.amount === undefined) return missing('local Osty power ' + i)
        if (got.id !== want.id || got.amount !== want.amount) return mismatch('Local Osty power ' + i)
        if (want.skip_next_duration_tick !== null) {
          if (got.skip_next_duration_tick === undefined) return missing('local Osty power ' + i + ' lifecycle')
          if (got.skip_next_duration_tick !== want.skip_next_duration_tick) return mismatch('Local Osty power ' + i + ' lifecycle')
        }
      }
    }
  }
  // Match exact ordered relic identity before any observed flag.
  const relics = arr(state?.relics)
  for (let i = 0; i < expected.relics.length; i++) {
    const want = expected.relics[i]!
    const keys = relicKeys.filter(key => typeof want[key] === 'boolean')
    if (!keys.length) continue
    const got = obj(relics?.[i])
    if (!got || got.id === undefined) return missing('Ironclad relic ' + want.id)
    if (got.id !== want.id) return mismatch('Ironclad relic ' + i + ' identity')
    for (const key of keys) {
      if (got[key] === undefined) return missing(want.id + ' ' + key)
      if (got[key] !== want[key]) return mismatch(want.id + ' ' + key)
    }
  }
  // Per-instance observations, never a lookup by name; identical card copies
  // can have different mutable star/Forge state.
  const piles = obj(state?.piles)
  for (const pile of ['hand', 'draw', 'discard', 'play', 'exhaust'] as const) {
    const actualCards = arr(piles?.[pile])
    for (let i = 0; i < expected.piles[pile].length; i++) {
      const want = expected.piles[pile][i]!
      const keys = cardKeys.filter(key => want[key] !== undefined)
      if (!keys.length) continue
      const label = (regentCardKeys.some(key => want[key] !== undefined) ? 'Regent ' : 'Card ') + pile + '[' + i + ']'
      const got = obj(actualCards?.[i])
      if (!got || got.id === undefined || got.upgrade_level === undefined) return missing(label + ' identity')
      if (got.id !== want.id || got.upgrade_level !== want.upgrade_level) return mismatch(label + ' identity')
      for (const key of keys) {
        if (got[key] === undefined) return missing(label + ' ' + key)
        if (got[key] !== want[key]) return mismatch(label + ' ' + key)
      }
    }
  }
  return null
}
