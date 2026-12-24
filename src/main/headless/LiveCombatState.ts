import type { RawSnapshot } from '../scry/readerProtocol'
import { isDefectCharacter, observedDefectOrbQueue, type DefectOrbQueue } from '../../shared/defectOrbQueue'
import { isFoolCharacter, observedFoolArrowSlots, type FoolArrowSlot } from '../../shared/foolArrowSlots'
import type { RawCard, RawCombatPower, RawEnemiesState } from '../scry/readers'
import type { IroncladRelicKey, IroncladRelicObservation } from '../../shared/ironcladRelicState'

type HeadlessPower = {
  id: string
  amount: number
  skip_next_duration_tick: boolean | null
  juggling_attacks_played_this_turn?: number
}

export interface HeadlessLiveState {
  round_number: number
  current_side: number
  player: {
    energy: number
    max_energy: number
    stars: number
    /** Compare whenever completely observed. Native shape is not yet live-proven. */
    orb_queue?: DefectOrbQueue
    /** Ordered independently observed Fool arrow slots, not Impaled counters or melody state. */
    arrow_slots?: FoolArrowSlot[]
    osty?: { observed: false } | { present: false } | { present: true; current_hp: number; max_hp: number; block: number; powers: HeadlessPower[] }
    current_hp: number
    max_hp: number
    block: number
    powers: HeadlessPower[]
  }
  enemies: Array<{
    model_id: string
    next_move_id: string
    current_hp: number
    max_hp: number
    block: number
    powers: HeadlessPower[]
  }>
  piles: {
    hand: HeadlessCard[]
    draw: HeadlessCard[]
    discard: HeadlessCard[]
    play: HeadlessCard[]
    exhaust: HeadlessCard[]
  }
  relics: HeadlessRelic[]
  potion_slots: Array<string | null>
}

// Keep validation local: the separately unpacked reader must not depend on
// runtime chunks shared with main. The observation type is shared.
const IRONCLAD_RELIC_IDENTITIES: readonly { id: string; key: IroncladRelicKey }[] = [
  { id: 'DEMON_TONGUE', key: 'demon_tongue_triggered_this_turn' },
  { id: 'RUINED_HELMET', key: 'ruined_helmet_used_this_combat' },
  { id: 'RED_SKULL', key: 'red_skull_strength_applied' }
]

type HeadlessRelic = {
  id: string
  status: number
  stack_count: number
  is_wax: boolean
  is_melted: boolean
} & IroncladRelicObservation

export interface HeadlessCard {
  id: string
  upgrade_level: number
  enchantment: string | null
  enchantment_amount: number
  enchantment_status: number
  affliction: string | null
  affliction_amount: number
  costs_x: boolean
  current_cost: number
  default_cost: number
  /** Optional observations; omission means unknown, not zero. */
  base_replay_count?: number
  genetic_current_block?: number
  genetic_increased_block?: number
  extra_replay_this_turn?: number
  base_star_cost?: number
  local_star_cost?: number
  last_stars_spent?: number
  forge_damage?: number
  forge_repeats?: number
}

export type LiveStateBuildResult =
  | { ok: true; state: HeadlessLiveState }
  | { ok: false; reason: string }

function completePowers(powers: RawCombatPower[] | null, complete: boolean, label: string) {
  if (!complete || powers === null) return { ok: false as const, reason: label + ' powers are incomplete' }
  const normalized: HeadlessLiveState['player']['powers'] = []
  for (let i = 0; i < powers.length; i++) {
    const power = powers[i]!
    if (!power.id || !Number.isFinite(power.amount)) {
      return { ok: false as const, reason: label + ' power ' + i + ' has an invalid identity or amount' }
    }
    const attacks = power.jugglingAttacksPlayedThisTurn
    if (power.id === 'JUGGLING_POWER' &&
        (typeof attacks !== 'number' || !Number.isInteger(attacks) || attacks < 0 || attacks > 0x7fffffff)) {
      return { ok: false as const, reason: label + ' Juggling attack count is unobserved or invalid' }
    }
    normalized.push({
      id: power.id,
      amount: power.amount,
      ...(power.id === 'JUGGLING_POWER' && typeof attacks === 'number' ? { juggling_attacks_played_this_turn: attacks } : {}),
      skip_next_duration_tick: power.skipNextDurationTick
    })
  }
  return { ok: true as const, powers: normalized }
}

function validGeneticBlock(value: RawCard['geneticBlock']): value is NonNullable<RawCard['geneticBlock']> {
  return !!value && Number.isInteger(value.current) && value.current >= 1 && value.current <= 0x7fffffff &&
    Number.isInteger(value.increased) && value.increased >= 0 && value.increased <= 0x7fffffff
}

function normalizeCard(card: RawCard): HeadlessCard | null {
  if (
    !card.id ||
    !Number.isInteger(card.upgradeLevel) ||
    card.enchantmentAmount == null ||
    card.enchantmentStatus == null ||
    card.afflictionAmount == null ||
    card.costsX == null ||
    card.cost == null ||
    !Number.isInteger(card.cost) ||
    card.defaultCost == null
  ) return null

  const genetic = card.geneticBlock
  if (card.id === 'GENETIC_ALGORITHM' && !validGeneticBlock(genetic)) return null

  const replayFields = {
    base_replay_count: card.replayState?.baseReplayCount,
    extra_replay_this_turn: card.replayState?.extraReplayThisTurn
  }
  const knownReplayFields: Partial<HeadlessCard> = {}
  for (const [key, value] of Object.entries(replayFields) as Array<[keyof typeof replayFields, number | null | undefined]>) {
    if (value == null) continue
    if (!Number.isSafeInteger(value) || value < 0 || value > 0x7fffffff) return null
    knownReplayFields[key] = value
  }

  const regentFields = {
    base_star_cost: card.regentState?.baseStarCost,
    local_star_cost: card.regentState?.localStarCost,
    last_stars_spent: card.regentState?.lastStarsSpent,
    forge_damage: card.regentState?.forgeDamage,
    forge_repeats: card.regentState?.forgeRepeats
  }
  const knownRegentFields: Partial<HeadlessCard> = {}
  for (const [key, value] of Object.entries(regentFields) as Array<[keyof typeof regentFields, number | null | undefined]>) {
    if (value == null) continue
    const min = key === 'base_star_cost' || key === 'local_star_cost' ? -1 : 0
    // A malformed explicit observation is not a valid expectation.
    if (!Number.isSafeInteger(value) || value < min || value > 0x7fffffff) return null
    knownRegentFields[key] = value
  }

  return {
    id: card.id,
    ...(card.id === 'GENETIC_ALGORITHM' && genetic ? {
      genetic_current_block: genetic.current,
      genetic_increased_block: genetic.increased
    } : {}),
    upgrade_level: card.upgradeLevel,
    enchantment: card.enchantment,
    enchantment_amount: card.enchantmentAmount,
    enchantment_status: card.enchantmentStatus,
    affliction: card.affliction ?? null,
    affliction_amount: card.afflictionAmount,
    costs_x: card.costsX,
    current_cost: card.cost,
    default_cost: card.defaultCost,
    ...knownRegentFields,
    ...knownReplayFields
  }
}

function normalizePile(cards: RawCard[]): HeadlessCard[] | null {
  const output: HeadlessCard[] = []
  for (let i = 0; i < cards.length; i++) {
    const card = normalizeCard(cards[i]!)
    if (!card) return null
    output.push(card)
  }
  return output
}

/**
 * Produces a complete state projection from one raw Scry poll. It intentionally
 * refuses snapshots with torn lists or unreadable modifiers, rather than filling
 * unknown values with defaults. The game host compares this projection against
 * its restored actual-engine state before any branch can be considered.
 */
export function buildHeadlessLiveState(raw: RawSnapshot): LiveStateBuildResult {
  if (raw.readFailures?.nGame || raw.readFailures?.pile || raw.readFailures?.enemies) {
    return { ok: false, reason: 'One or more core Scry readers failed in this poll.' }
  }
  if (raw.nGame?.roomType !== 'combat') {
    return { ok: false, reason: 'The current room is not a combat room.' }
  }
  if (!raw.pile || !raw.enemies) {
    return { ok: false, reason: 'Combat piles or enemies are unavailable.' }
  }

  const piles = raw.pile
  const pileNames = ['draw', 'discard', 'play', 'hand', 'exhaust'] as const
  for (const name of pileNames) {
    if (!piles.availability.counts[name] || !piles.availability.compositions[name]) {
      return { ok: false, reason: 'The ' + name + ' pile is not completely readable.' }
    }
  }
  if (
    piles.drawCount !== piles.draw.length ||
    piles.discardCount !== piles.discard.length ||
    piles.playCount !== piles.play.length ||
    piles.handCount !== piles.hand.length ||
    piles.exhaustCount !== piles.exhaust.length
  ) {
    return { ok: false, reason: 'A combat pile count does not match its materialized contents.' }
  }
  if (!piles.relicInstancesComplete || !piles.relicInstances || !piles.potionSlotsComplete || !piles.potionSlots) {
    return { ok: false, reason: 'Relic or potion inventory is incomplete.' }
  }
  if (!piles.relicInstances.every(r => r.status !== null && r.stackCount !== null && r.isWax !== null && r.isMelted !== null)) {
    return { ok: false, reason: 'One or more relic counters or statuses are unreadable.' }
  }
  if (!piles.potionSlots.every(p => p.readable)) {
    return { ok: false, reason: 'One or more potion slots are unreadable.' }
  }

  const combat: RawEnemiesState = raw.enemies
  const player = combat.player
  if (
    !combat.enemiesComplete ||
    !player ||
    combat.roundNumber === null ||
    combat.currentSide === null ||
    combat.isCombatInProgress !== true ||
    player.energy === null ||
    player.maxEnergy === null ||
    player.stars === null ||
    player.currentHp === null ||
    player.maxHp === null ||
    player.block === null
  ) {
    return { ok: false, reason: 'Player or combat phase state is incomplete.' }
  }

  const defect = isDefectCharacter(raw.nGame.characterId)
  const orbRead = defect ? player.orbQueue : undefined
  const orbQueue = orbRead?.status === 'observed' ? observedDefectOrbQueue(orbRead.queue) : null
  if (defect && orbRead && orbRead.status !== 'unavailable' && !orbQueue) {
    return { ok: false, reason: 'Defect orb queue was partially read or malformed; waiting for a complete observation.' }
  }

  const fool = isFoolCharacter(raw.nGame.characterId)
  const arrowRead = fool ? player.arrows : undefined
  const arrowSlots = arrowRead?.status === 'observed' ? observedFoolArrowSlots(arrowRead.slots) : null
  if (fool && arrowRead && arrowSlots === null &&
      !(arrowRead.status === 'unavailable' && arrowRead.slots === null)) {
    return { ok: false, reason: 'Fool arrow slots were partially read or malformed; waiting for a complete observation.' }
  }

  const playerPowers = completePowers(player.powers, player.powersComplete, 'Player')
  if (!playerPowers.ok) return playerPowers

  let osty: HeadlessLiveState['player']['osty']
  if (['NECROBINDER', 'THE_NECROBINDER'].includes(raw.nGame.characterId ?? '')) {
    if (!player.osty || player.osty.status === 'unknown')
      return { ok: false, reason: 'Local Necrobinder Osty state is not completely readable.' }
    if (player.osty.status === 'unobserved') osty = { observed: false }
    else if (player.osty.status === 'present') {
      const pet = player.osty
      if (![pet.currentHp, pet.maxHp, pet.block].every(value => Number.isSafeInteger(value) && value >= 0) || pet.currentHp > pet.maxHp)
        return { ok: false, reason: 'Local Necrobinder Osty HP or block is invalid.' }
      const powers = completePowers(pet.powers, true, 'Osty')
      if (!powers.ok) return powers
      osty = { present: true, current_hp: pet.currentHp, max_hp: pet.maxHp, block: pet.block, powers: powers.powers }
    } else osty = { present: false }
  }

  const enemies: HeadlessLiveState['enemies'] = []
  for (let i = 0; i < combat.enemies.length; i++) {
    const enemy = combat.enemies[i]!
    const missingEnemyFields: string[] = []
    if (!enemy.modelId) missingEnemyFields.push('identity')
    if (!enemy.nextMoveId) missingEnemyFields.push('move')
    if (enemy.currentHp === null) missingEnemyFields.push('current HP')
    if (enemy.maxHp === null) missingEnemyFields.push('max HP')
    if (enemy.block === null) missingEnemyFields.push('Block')
    if (missingEnemyFields.length > 0) {
      return { ok: false, reason: 'Enemy ' + i + ' is missing ' + missingEnemyFields.join(', ') + '.' }
    }
    const powers = completePowers(enemy.powers, enemy.powersComplete, 'Enemy ' + i)
    if (!powers.ok) return powers
    // The field-by-field diagnostic above proves these values are present.
    // Use non-null assertions here because TypeScript cannot narrow properties
    // based on collecting their missing-field names in an array.
    enemies.push({
      model_id: enemy.modelId!,
      next_move_id: enemy.nextMoveId!,
      current_hp: enemy.currentHp!,
      max_hp: enemy.maxHp!,
      block: enemy.block!,
      powers: powers.powers
    })
  }

  const hand = normalizePile(piles.hand)
  const draw = normalizePile(piles.draw)
  const discard = normalizePile(piles.discard)
  const play = normalizePile(piles.play)
  const exhaust = normalizePile(piles.exhaust)
  if (!hand || !draw || !discard || !play || !exhaust) {
    // Identify this newly required observation instead of mislabeling a
    // complete composition as a generic unreadable pile.
    for (const name of pileNames) {
      const index = piles[name].findIndex(card => card.id === 'GENETIC_ALGORITHM' && !validGeneticBlock(card.geneticBlock))
      if (index >= 0) return { ok: false, reason: 'Genetic Algorithm block state is unobserved or invalid in ' + name + '[' + index + '].' }
    }
    return { ok: false, reason: 'A card pile contains an incomplete card or modifier read.' }
  }

  const relics: HeadlessLiveState['relics'] = []
  for (const relic of piles.relicInstances) {
    const item: HeadlessRelic = {
      id: relic.id,
      status: relic.status!,
      stack_count: relic.stackCount!,
      is_wax: relic.isWax!,
      is_melted: relic.isMelted!
    }
    for (const [key, value] of Object.entries(relic.ironcladState ?? {})) {
      const spec = IRONCLAD_RELIC_IDENTITIES.find(field => field.key === key)
      // Explicit malformed observations must fail closed rather than let
      // unrelated relics or coerced booleans enter the exact comparison.
      if (!spec || spec.id !== relic.id || typeof value !== 'boolean') {
        return { ok: false, reason: 'Invalid observed Ironclad relic state for ' + relic.id + '.' }
      }
      item[spec.key] = value
    }
    relics.push(item)
  }
  const potionSlots = piles.potionSlots.map(potion => potion.id)

  return {
    ok: true,
    state: {
      round_number: combat.roundNumber,
      current_side: combat.currentSide,
      player: {
        energy: player.energy,
        max_energy: player.maxEnergy,
        stars: player.stars,
        ...(orbQueue ? { orb_queue: orbQueue } : {}),
        ...(arrowSlots !== null ? { arrow_slots: arrowSlots } : {}),
        ...(osty ? { osty } : {}),
        current_hp: player.currentHp,
        max_hp: player.maxHp,
        block: player.block,
        powers: playerPowers.powers
      },
      enemies,
      piles: { hand, draw, discard, play, exhaust },
      relics,
      potion_slots: potionSlots
    }
  }
}
