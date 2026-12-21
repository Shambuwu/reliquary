import type {
  Sts2Card,
  Sts2CardData,
  Sts2CombatModifier,
  Sts2CombatPlayerState,
  Sts2CombatPower,
  Sts2Enemy,
  Sts2Intent
} from '@shared/types'

export type CombatEffect =
  | { type: 'damage'; amount: number; upgradeAmount?: number; hits?: number; amountFromPlayerBlock?: boolean; amountPerEnergy?: boolean; hitsPerEnergy?: boolean; hitsPerAttackCardPlayed?: boolean; hitsFromHandAndExhaust?: boolean; gainEnergyOnKill?: number; gainMaxHpOnKill?: number; target: 'selectedEnemy' | 'allEnemies' }
  | { type: 'block'; amount: number; upgradeAmount?: number; amountFromPlayerBlock?: boolean; target: 'player' }
  | { type: 'gainEnergy'; amount: number; upgradeAmount?: number; target: 'player' }
  | { type: 'multiplyEnergy'; multiplier: number; target: 'player' }
  | { type: 'damageFromDrawPile'; upgradeAmount?: number; target: 'selectedEnemy' }
  | { type: 'blockPerHandCard'; amount: number; upgradeAmount?: number; target: 'player' }
  | { type: 'exhaustAll'; target: 'player' }
  | { type: 'exhaust'; amount: number; target: 'player' }
  | { type: 'loseHp'; amount: number; upgradeAmount?: number; target: 'player' }
  | { type: 'draw'; amount: number; upgradeAmount?: number; target: 'player' }
  | { type: 'drawToHandSize'; handSize: number; upgradeAmount?: number; target: 'player' }
  | { type: 'discard'; amount: number; upgradeAmount?: number; target: 'player' }
  | { type: 'createCard'; cardId: string; amount: number; upgradeAmount?: number; cost: number; target: 'player' }
  | { type: 'increaseCardDamage'; cardId: string; amount: number; upgradeAmount?: number; target: 'player' }
  | { type: 'applyStatus'; status: Sts2CombatModifier; upgradeAmount?: number; amountPerEnergy?: boolean; amountSign?: 1 | -1; onlyIfTargetIntentAttacks?: boolean; target: 'selectedEnemy' | 'allEnemies' | 'player' }

export interface CombatCardRule {
  cardId: string
  /** False means the card has at least one effect this simulator cannot model. */
  supported: boolean
  effects: CombatEffect[]
  explanation?: string
  /** A known secondary mechanic omitted from this turn-level model. */
  limitations?: string[]
  /** Whether the card itself Exhausts after its effects resolve. */
  exhausts?: boolean
  requiresOtherCardsType?: string
}

/** A power is interpreted only after its id and behavior have been verified. */
export interface CombatPowerRule {
  id: string
  damageDealtMultiplier?: number
  damageReceivedMultiplier?: number
  flatDamageReductionPerStack?: number
  retaliationDamagePerHit?: number
  damageDealtBonusPerStack?: number
  shivDamageBonusPerStack?: number
  blockBonusPerStack?: number
  poisonDamagePerStack?: number
  blockPerCardPlayed?: number
  blockPerAttackCard?: number
  preventsDraw?: boolean
  damageCapPerHit?: number
  blockPerExhaustedCard?: number
  strengthPerGeneratedCard?: number
  preventDamageHitCount?: number
  drawPerExhaustedCard?: number
  skillsCostZero?: boolean
  skillsExhaust?: boolean
  preservesBlock?: boolean
}

export interface CombatPlanInput {
  hand: Sts2Card[]
  cardData: Sts2CardData | null
  player: Sts2CombatPlayerState
  enemies: Sts2Enemy[]
  rules: Readonly<Record<string, CombatCardRule>>
  powerRules: Readonly<Record<string, CombatPowerRule>>
  /** Number of cards remaining in the live draw pile. Draws are valued, but drawn cards are not sequenced yet. */
  drawPileCount?: number
}

export interface CombatPlanAction {
  cardId: string
  cardName: string
  targetId: string | null
  targetName: string | null
  energyCost: number
  explanation: string
}

export interface CombatPlanResult {
  actions: CombatPlanAction[]
  score: number
  damageToEnemies: number
  blockGained: number
  expectedIncomingDamage: number
  expectedDamageToPlayer: number
  energyRemaining: number
  cardsDrawn: number
  maxHpGained: number
  expectedRetaliationDamage: number
  killedEnemyIds: string[]
  unsupportedCardCount: number
  coverageWarnings: string[]
  /** Partial means at least one relevant mechanic or live input was unavailable. */
  coverage: 'complete' | 'partial'
}

interface SimEnemy {
  id: string
  name: string
  hp: number
  block: number
  statuses: Sts2CombatModifier[]
  powers: Sts2CombatModifier[]
  intents: Sts2Intent[]
}

interface SimPlayer {
  energy: number
  hp: number | null
  block: number
  statuses: Sts2CombatModifier[]
  powers: Sts2CombatModifier[]
}

interface SimNode {
  player: SimPlayer
  enemies: SimEnemy[]
  used: number[]
  actions: CombatPlanAction[]
  damageToEnemies: number
  blockGained: number
  cardDamageBonuses: Record<string, number>
  cardsDrawn: number
  drawPileRemaining: number
  handSize: number
  attackCardsPlayed: number
  maxHpGained: number
}

interface CandidateCard {
  index: number
  card: Sts2Card
  rule: CombatCardRule
  name: string
  cost: number
  costsX?: boolean
  cardType?: string | null
  /** Original hand-card index that must be played before this generated card exists. */
  generatedBy?: number
}

const DEFAULT_BEAM_WIDTH = 48
const DEFAULT_MAX_DEPTH = 8

/**
 * Deterministic, bounded search over card order and target choices.
 *
 * The planner deliberately accepts mechanical card rules as input. It never
 * infers effects from display names or free-form rules text. Cards without a
 * complete verified rule are excluded and explicitly reported.
 */
export function planCombat(
  input: CombatPlanInput,
  options: { beamWidth?: number; maxDepth?: number } = {}
): CombatPlanResult | null {
  if (input.player.energy == null || !Number.isFinite(input.player.energy)) return null
  if (input.enemies.some((enemy) => enemy.currentHp == null || !Number.isFinite(enemy.currentHp))) {
    return null
  }

  const liveEnemies = input.enemies.filter((enemy) => (enemy.currentHp ?? 0) > 0)
  if (liveEnemies.length === 0) return null

  const candidates: CandidateCard[] = []
  let unsupportedCardCount = 0

  input.hand.forEach((card, index) => {
    const rule = input.rules[card.id]
    if (!rule || !rule.supported || rule.effects.length === 0 || card.enchantment != null || card.affliction != null) {
      unsupportedCardCount++
      return
    }

    const rawCost = card.cost ?? card.defaultCost
    if (card.costsX == null) {
      unsupportedCardCount++
      return
    }
    if (!card.costsX && (rawCost == null || !Number.isFinite(rawCost) || rawCost < 0)) {
      unsupportedCardCount++
      return
    }

    candidates.push({
      index,
      card,
      rule,
      name: input.cardData?.[card.id]?.name ?? card.id,
      cost: rawCost ?? 0,
      costsX: card.costsX,
      cardType: input.cardData?.[card.id]?.type?.toLowerCase() ?? null
    })
  })

  // Pre-create virtual hand entries for generated cards. They become playable only
  // after their creator has been used in a search node (e.g. Blade Dance -> Shivs).
  let nextVirtualIndex = input.hand.length
  input.hand.forEach((sourceCard, sourceIndex) => {
    const sourceRule = input.rules[sourceCard.id]
    for (const effect of sourceRule?.effects ?? []) {
      if (effect.type !== 'createCard') continue
      const generatedRule = input.rules[effect.cardId]
      if (!generatedRule?.supported || generatedRule.effects.length === 0) {
        unsupportedCardCount++
        continue
      }
      const count = Math.max(0, Math.min(20, Math.floor(effect.amount + (effect.upgradeAmount ?? 0) * sourceCard.upgradeLevel)))
      for (let copy = 0; copy < count; copy++) {
        const generatedCard: Sts2Card = {
          id: effect.cardId,
          upgradeLevel: 0,
          enchantment: null,
          affliction: null,
          isPermanent: false,
          hasBeenCycled: false,
          cost: effect.cost,
          defaultCost: effect.cost,
          costsX: false
        }
        candidates.push({
          index: nextVirtualIndex++,
          card: generatedCard,
          rule: generatedRule,
          name: input.cardData?.[effect.cardId]?.name ?? effect.cardId,
          cost: effect.cost,
          cardType: effect.cardId === 'SHIV' ? 'attack' : input.cardData?.[effect.cardId]?.type?.toLowerCase() ?? null,
          generatedBy: sourceIndex
        })
      }
    }
  })

  if (candidates.length === 0) return null

  const initial: SimNode = {
    player: {
      energy: input.player.energy,
      hp: input.player.currentHp,
      block: input.player.block ?? 0,
      statuses: [],
      powers: resolvePowers(input.player.powers, input.powerRules)
    },
    enemies: liveEnemies.map((enemy, index) => normalizeEnemy(enemy, index, input.powerRules)),
    used: [],
    actions: [],
    damageToEnemies: 0,
    blockGained: 0,
    cardDamageBonuses: {},
    cardsDrawn: 0,
    drawPileRemaining: Math.max(0, Math.floor(input.drawPileCount ?? 0)),
    handSize: input.hand.length,
    attackCardsPlayed: 0,
    maxHpGained: 0
  }

  let best = initial
  let bestScore = scoreNode(initial, input.enemies, input.player, input.powerRules)
  let frontier: SimNode[] = [initial]
  const beamWidth = clampInteger(options.beamWidth ?? DEFAULT_BEAM_WIDTH, 8, 160)
  const maxDepth = clampInteger(options.maxDepth ?? DEFAULT_MAX_DEPTH, 1, 12)

  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    const expanded: Array<{ node: SimNode; score: number }> = []

    for (const node of frontier) {
      // Do not continue a sequence after retaliation has already killed the player.
      if (node.player.hp != null && node.player.hp <= 0) continue
      for (const candidate of candidates) {
        if (node.used.includes(candidate.index) || (candidate.generatedBy != null && !node.used.includes(candidate.generatedBy))) continue
        const candidatePowers = [...node.player.statuses, ...node.player.powers]
        const skillsCostZero = candidate.cardType === 'skill' && candidatePowers.some((power) => power.skillsCostZero && power.amount > 0)
        const spendOptions = skillsCostZero
          ? [0]
          : candidate.costsX
            ? Array.from({ length: Math.floor(node.player.energy) }, (_, index) => index + 1)
            : [candidate.cost]
        for (const energySpent of spendOptions) {
          if (energySpent > node.player.energy) continue
          if (candidate.rule.requiresOtherCardsType) {
            const required = candidate.rule.requiresOtherCardsType.toLowerCase()
            const invalidOriginal = input.hand.some((card, index) =>
              index !== candidate.index && !node.used.includes(index) &&
              (input.cardData?.[card.id]?.type?.toLowerCase() ?? 'unknown') !== required
            )
            const invalidGenerated = candidates.some((other) =>
              other.generatedBy != null && node.used.includes(other.generatedBy) &&
              !node.used.includes(other.index) && other.index !== candidate.index &&
              (other.cardType ?? 'unknown') !== required
            )
            if (invalidOriginal || invalidGenerated) continue
          }

        const selectedTargetEffects = candidate.rule.effects.some(
          (effect) =>
            (effect.type === 'damage' || effect.type === 'applyStatus') &&
            effect.target === 'selectedEnemy'
        )
        const targets = selectedTargetEffects
          ? node.enemies.filter((enemy) => enemy.hp > 0).map((enemy) => enemy.id)
          : [null]

        for (const targetId of targets) {
          const next = applyCard(node, candidate, targetId, energySpent)
          if (!next) continue
          const score = scoreNode(next, input.enemies, input.player, input.powerRules)
          expanded.push({ node: next, score })
          if (
            score > bestScore &&
            next.actions.length > 0 &&
            (next.player.hp == null || next.player.hp > 0)
          ) {
            best = next
            bestScore = score
          }
        }
        }
      }
    }

    if (expanded.length === 0) break

    expanded.sort((a, b) => b.score - a.score)
    const seen = new Set<string>()
    frontier = []
    for (const entry of expanded) {
      const signature = stateSignature(entry.node)
      if (seen.has(signature)) continue
      seen.add(signature)
      frontier.push(entry.node)
      if (frontier.length >= beamWidth) break
    }
  }

  if (best.actions.length === 0) return null

  const coverageWarnings = collectCoverageWarnings(input, unsupportedCardCount)
  const incoming = incomingDamage(best.enemies)
  const hpLostToRetaliation =
    input.player.currentHp != null && best.player.hp != null
      ? Math.max(0, input.player.currentHp - best.player.hp)
      : 0
  const incomingAfterBlock = incomingDamageAfterBlock(best.enemies, best.player.block, best.player)
  const expectedDamageToPlayer = hpLostToRetaliation + incomingAfterBlock.hpDamage
  const killedEnemyIds = best.enemies.filter((enemy) => enemy.hp <= 0).map((enemy) => enemy.id)

  return {
    actions: best.actions,
    score: round(bestScore),
    damageToEnemies: round(best.damageToEnemies),
    blockGained: round(best.blockGained),
    expectedIncomingDamage: round(incoming.damage),
    expectedDamageToPlayer: round(expectedDamageToPlayer),
    energyRemaining: round(best.player.energy),
    cardsDrawn: best.cardsDrawn,
    maxHpGained: best.maxHpGained,
    expectedRetaliationDamage: round(expectedRetaliationDamage(best.enemies, best.player)),
    killedEnemyIds,
    unsupportedCardCount,
    coverageWarnings,
    coverage: coverageWarnings.length === 0 ? 'complete' : 'partial'
  }
}

function normalizeEnemy(
  enemy: Sts2Enemy,
  index: number,
  powerRules: Readonly<Record<string, CombatPowerRule>>
): SimEnemy {
  return {
    id: enemy.id ?? 'enemy-' + (index + 1),
    name: enemy.name ?? 'Enemy ' + (index + 1),
    hp: enemy.currentHp ?? 0,
    block: enemy.block ?? 0,
    statuses: [],
    powers: resolvePowers(enemy.powers, powerRules),
    intents: enemy.intents ?? []
  }
}

function resolvePowers(
  powers: Sts2CombatPower[] | null | undefined,
  rules: Readonly<Record<string, CombatPowerRule>>
): Sts2CombatModifier[] {
  return (powers ?? []).map((power) => {
    const rule = rules[power.id]
    return {
      id: power.id,
      amount: power.amount,
      damageDealtMultiplier: rule?.damageDealtMultiplier,
      damageReceivedMultiplier: rule?.damageReceivedMultiplier,
      flatDamageReduction: (rule?.flatDamageReductionPerStack ?? 0) * Math.max(0, power.amount),
      retaliationDamagePerHit: rule?.retaliationDamagePerHit,
      damageDealtBonusPerStack: rule?.damageDealtBonusPerStack,
      shivDamageBonusPerStack: rule?.shivDamageBonusPerStack,
      blockBonusPerStack: rule?.blockBonusPerStack,
      poisonDamagePerStack: rule?.poisonDamagePerStack,
      blockPerCardPlayed: rule?.blockPerCardPlayed,
      blockPerAttackCard: rule?.blockPerAttackCard,
      preventsDraw: rule?.preventsDraw,
      damageCapPerHit: rule?.damageCapPerHit,
      blockPerExhaustedCard: rule?.blockPerExhaustedCard,
      strengthPerGeneratedCard: rule?.strengthPerGeneratedCard,
      preventDamageHitCount: rule?.preventDamageHitCount,
      drawPerExhaustedCard: rule?.drawPerExhaustedCard,
      skillsCostZero: rule?.skillsCostZero,
      skillsExhaust: rule?.skillsExhaust,
      preservesBlock: rule?.preservesBlock
    }
  })
}

function applyCard(node: SimNode, candidate: CandidateCard, targetId: string | null, energySpent: number): SimNode {
  const next = cloneNode(node)
  next.player.energy -= energySpent
  next.used.push(candidate.index)
  next.handSize = Math.max(0, next.handSize - 1)

  const descriptionParts: string[] = []
  for (const effect of candidate.rule.effects) {
    if (effect.type === 'damage') {
      const targets =
        effect.target === 'allEnemies'
          ? next.enemies.filter((enemy) => enemy.hp > 0)
          : next.enemies.filter((enemy) => enemy.id === targetId && enemy.hp > 0)
      for (const enemy of targets) {
        const effectAmount = effect.amountFromPlayerBlock
          ? next.player.block
          : (effect.amountPerEnergy ? effect.amount * energySpent : effect.amount) + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel + (next.cardDamageBonuses[candidate.card.id] ?? 0)
        let hits = effect.hitsPerEnergy
          ? energySpent
          : effect.hitsPerAttackCardPlayed
            ? next.attackCardsPlayed
            : effect.hits ?? 1
        if (effect.hitsFromHandAndExhaust) {
          hits = next.handSize
          next.handSize = 0
          applyExhaustTriggers(next, hits, descriptionParts)
          if (hits > 0) descriptionParts.push('exhaust ' + hits + ' card(s) from hand')
        }
        if (hits <= 0) continue
        const hpBefore = enemy.hp
        const dealt = damageEnemy(next, enemy, effectAmount, hits, candidate.card.id)
        if (dealt > 0) descriptionParts.push(dealt + ' damage to ' + enemy.name)
        if (hpBefore > 0 && enemy.hp <= 0) {
          if (effect.gainEnergyOnKill) {
            next.player.energy += effect.gainEnergyOnKill
            descriptionParts.push('gain ' + effect.gainEnergyOnKill + ' Energy for the kill')
          }
          if (effect.gainMaxHpOnKill) {
            next.maxHpGained += effect.gainMaxHpOnKill
            descriptionParts.push('gain ' + effect.gainMaxHpOnKill + ' Max HP for the kill')
          }
        }
      }
    } else if (effect.type === 'block') {
      const base = Math.max(0, effect.amountFromPlayerBlock ? next.player.block : effect.amount + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel)
      const dexterity = combinedBlockBonus([...next.player.statuses, ...next.player.powers])
      const amount = Math.max(0, base + dexterity)
      next.player.block += amount
      next.blockGained += amount
      if (amount > 0) descriptionParts.push('gain ' + amount + ' Block')
    } else if (effect.type === 'gainEnergy') {
      const amount = Math.max(0, effect.amount + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel)
      next.player.energy += amount
      if (amount > 0) descriptionParts.push('gain ' + amount + ' Energy')
    } else if (effect.type === 'multiplyEnergy') {
      next.player.energy *= Math.max(0, effect.multiplier)
      descriptionParts.push('multiply remaining Energy by ' + effect.multiplier)
    } else if (effect.type === 'damageFromDrawPile') {
      const targets = next.enemies.filter((enemy) => enemy.id === targetId && enemy.hp > 0)
      for (const enemy of targets) {
        const amount = Math.max(0, next.drawPileRemaining + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel)
        const dealt = damageEnemy(next, enemy, amount, 1, candidate.card.id)
        if (dealt > 0) descriptionParts.push(dealt + ' damage to ' + enemy.name)
      }
    } else if (effect.type === 'blockPerHandCard') {
      const count = next.handSize
      const dexterity = combinedBlockBonus([...next.player.statuses, ...next.player.powers])
      const amount = Math.max(0, count * (effect.amount + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel + dexterity))
      next.player.block += amount
      next.blockGained += amount
      if (amount > 0) descriptionParts.push('gain ' + amount + ' Block from ' + count + ' hand card(s)')
    } else if (effect.type === 'exhaustAll') {
      const count = next.handSize
      next.handSize = 0
      applyExhaustTriggers(next, count, descriptionParts)
      descriptionParts.push('exhaust the rest of the hand')
    } else if (effect.type === 'exhaust') {
      const amount = Math.min(Math.max(0, effect.amount), next.handSize)
      next.handSize -= amount
      applyExhaustTriggers(next, amount, descriptionParts)
      if (amount > 0) descriptionParts.push('exhaust ' + amount + (amount === 1 ? ' card' : ' cards'))
    } else if (effect.type === 'loseHp') {
      const amount = Math.max(0, effect.amount + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel)
      if (next.player.hp != null) next.player.hp = Math.max(0, next.player.hp - amount)
      if (amount > 0) descriptionParts.push('lose ' + amount + ' HP')
    } else if (effect.type === 'draw') {
      const requested = Math.max(0, Math.floor(effect.amount + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel))
      const drawBlocked = [...next.player.statuses, ...next.player.powers].some((power) => power.preventsDraw && power.amount > 0)
      const amount = drawBlocked ? 0 : Math.min(requested, next.drawPileRemaining)
      next.cardsDrawn += amount
      next.drawPileRemaining -= amount
      next.handSize += amount
      if (amount > 0) descriptionParts.push('draw ' + amount + (amount === 1 ? ' card' : ' cards'))
    } else if (effect.type === 'drawToHandSize') {
      const drawBlocked = [...next.player.statuses, ...next.player.powers].some((power) => power.preventsDraw && power.amount > 0)
      const targetSize = Math.max(0, Math.floor(effect.handSize + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel))
      const requested = Math.max(0, targetSize - next.handSize)
      const amount = drawBlocked ? 0 : Math.min(requested, next.drawPileRemaining)
      next.cardsDrawn += amount
      next.drawPileRemaining -= amount
      next.handSize += amount
      if (amount > 0) descriptionParts.push('draw ' + amount + ' to reach a ' + targetSize + '-card hand')
    } else if (effect.type === 'discard') {
      const requested = Math.max(0, Math.floor(effect.amount + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel))
      const amount = Math.min(requested, next.handSize)
      next.handSize -= amount
      if (amount > 0) descriptionParts.push('discard ' + amount + (amount === 1 ? ' card' : ' cards'))
    } else if (effect.type === 'createCard') {
      const amount = Math.max(0, Math.floor(effect.amount + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel))
      if (amount > 0) {
        next.handSize += amount
        const arsenalStrength = [...next.player.statuses, ...next.player.powers].reduce(
          (total, power) => total + (power.strengthPerGeneratedCard ?? 0) * Math.max(0, power.amount) * amount,
          0
        )
        if (arsenalStrength > 0) {
          next.player.statuses = addAppliedModifier(next.player.statuses, next.player.powers, {
            id: 'STRENGTH_POWER', amount: arsenalStrength, damageDealtBonusPerStack: 1
          })
          descriptionParts.push('gain ' + arsenalStrength + ' Strength from generated cards')
        }
        descriptionParts.push('create ' + amount + ' ' + effect.cardId.replace(/_/g, ' '))
      }
    } else if (effect.type === 'increaseCardDamage') {
      const amount = effect.amount + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel
      next.cardDamageBonuses[effect.cardId] = (next.cardDamageBonuses[effect.cardId] ?? 0) + amount
      descriptionParts.push('increase ' + effect.cardId.replace(/_/g, ' ') + ' damage by ' + amount)
    } else if (effect.type === 'applyStatus') {
      if (effect.target === 'player') {
        next.player.statuses = addAppliedModifier(
          next.player.statuses,
          next.player.powers,
          {
            ...effect.status,
            amount: ((effect.amountPerEnergy ? energySpent : effect.status.amount) + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel) * (effect.amountSign ?? 1)
          }
        )
        descriptionParts.push('apply ' + effect.status.id + ' to player')
      } else {
        const targets =
          effect.target === 'allEnemies'
            ? next.enemies.filter((enemy) => enemy.hp > 0)
            : next.enemies.filter((enemy) => enemy.id === targetId && enemy.hp > 0)
        for (const enemy of targets) {
          if (effect.onlyIfTargetIntentAttacks && !enemy.intents.some((intent) => intent.type.toLowerCase().includes('attack'))) continue
          enemy.statuses = addAppliedModifier(
            enemy.statuses,
            enemy.powers,
            {
              ...effect.status,
              amount: (effect.amountPerEnergy ? energySpent : effect.status.amount) + (effect.upgradeAmount ?? 0) * candidate.card.upgradeLevel
            }
          )
          descriptionParts.push('apply ' + effect.status.id + ' to ' + enemy.name)
        }
      }
    }
  }

  const activePowers = [...next.player.statuses, ...next.player.powers]
  const skillsExhaust = candidate.cardType === 'skill' && activePowers.some((power) => power.skillsExhaust && power.amount > 0)
  if (candidate.rule.exhausts || skillsExhaust) applyExhaustTriggers(next, 1, descriptionParts)

  const afterimageBlock = [...next.player.statuses, ...next.player.powers].reduce(
    (total, power) => total +
      (power.blockPerCardPlayed ?? 0) * Math.max(0, power.amount) +
      (candidate.cardType === 'attack' ? (power.blockPerAttackCard ?? 0) * Math.max(0, power.amount) : 0),
    0
  )
  if (afterimageBlock > 0) {
    next.player.block += afterimageBlock
    next.blockGained += afterimageBlock
    descriptionParts.push('gain ' + afterimageBlock + ' Block from card-play powers')
  }

  const explanation =
    descriptionParts.length > 0
      ? descriptionParts.join('; ')
      : candidate.rule.explanation ?? 'Play ' + candidate.name

  if (candidate.cardType === 'attack') next.attackCardsPlayed += 1

  next.actions.push({
    cardId: candidate.card.id,
    cardName: candidate.name,
    targetId,
    targetName: targetId ? next.enemies.find((enemy) => enemy.id === targetId)?.name ?? null : null,
    energyCost: energySpent,
    explanation
  })
  return next
}

function applyExhaustTriggers(node: SimNode, count: number, descriptionParts: string[]): void {
  if (count <= 0) return
  const powers = [...node.player.statuses, ...node.player.powers]
  const block = count * powers.reduce(
    (total, power) => total + (power.blockPerExhaustedCard ?? 0) * Math.max(0, power.amount),
    0
  )
  if (block > 0) {
    node.player.block += block
    node.blockGained += block
    descriptionParts.push('gain ' + block + ' Block from Exhaust')
  }
  const drawBlocked = powers.some((power) => power.preventsDraw && power.amount > 0)
  const requestedDraw = count * powers.reduce(
    (total, power) => total + (power.drawPerExhaustedCard ?? 0) * Math.max(0, power.amount),
    0
  )
  const drawn = drawBlocked ? 0 : Math.min(Math.max(0, requestedDraw), node.drawPileRemaining)
  if (drawn > 0) {
    node.cardsDrawn += drawn
    node.drawPileRemaining -= drawn
    node.handSize += drawn
    descriptionParts.push('draw ' + drawn + ' from Exhaust triggers')
  }
}

function damageEnemy(node: SimNode, enemy: SimEnemy, baseAmount: number, hits: number, cardId: string): number {
  const safeHits = Math.max(1, Math.min(20, Math.floor(hits)))
  const playerModifiers = [...node.player.statuses, ...node.player.powers]
  const enemyModifiers = [...enemy.statuses, ...enemy.powers]
  const dealtMultiplier = combinedMultiplier(playerModifiers, 'damageDealtMultiplier')
  const receivedMultiplier = combinedMultiplier(enemyModifiers, 'damageReceivedMultiplier')
  const damageBonus = combinedDamageBonus(playerModifiers) +
    (cardId === 'SHIV' ? combinedShivDamageBonus(playerModifiers) : 0)
  const reduction = combinedReduction(enemyModifiers)
  let totalHpDamage = 0

  for (let hit = 0; hit < safeHits && enemy.hp > 0; hit++) {
    const raw = Math.max(0, Math.floor((baseAmount + damageBonus) * dealtMultiplier * receivedMultiplier - reduction))
    const absorbed = Math.min(enemy.block, raw)
    enemy.block -= absorbed
    const hpDamage = Math.min(enemy.hp, Math.max(0, raw - absorbed))
    enemy.hp -= hpDamage
    totalHpDamage += hpDamage

    const retaliation = combinedRetaliation(enemyModifiers)
    if (retaliation > 0) damagePlayer(node.player, retaliation)
  }

  node.damageToEnemies += totalHpDamage
  return totalHpDamage
}

function damagePlayer(player: SimPlayer, amount: number): void {
  const safeAmount = Math.max(0, amount)
  const absorbed = Math.min(player.block, safeAmount)
  player.block -= absorbed
  if (player.hp != null) player.hp = Math.max(0, player.hp - (safeAmount - absorbed))
}

function incomingDamage(enemies: SimEnemy[]): { damage: number; unknownIntents: string[] } {
  let total = 0
  const unknownIntents: string[] = []
  for (const enemy of enemies) {
    if (enemy.hp <= 0) continue
    for (const intent of enemy.intents) {
      // StS2's AttackIntent.GetSingleDamage already calls Hook.ModifyDamage
      // for the local player. The value label is the game-calculated value,
      // so applying Strength/Weak/Vulnerable again here would double-count it.
      const amount = parseAttackIntent(intent)
      if (amount == null) {
        if (intent.type.toLowerCase().includes('attack')) unknownIntents.push(intent.type)
        continue
      }
      total += amount
    }
  }
  return { damage: total, unknownIntents: [...new Set(unknownIntents)] }
}

function scoreNode(
  node: SimNode,
  originalEnemies: Sts2Enemy[],
  originalPlayer: Sts2CombatPlayerState,
  powerRules: Readonly<Record<string, CombatPowerRule>>
): number {
  const incoming = incomingDamage(node.enemies)
  const incomingAfterBlock = incomingDamageAfterBlock(node.enemies, node.player.block, node.player)
  const hpLostToRetaliation =
    originalPlayer.currentHp != null && node.player.hp != null
      ? Math.max(0, originalPlayer.currentHp - node.player.hp)
      : 0
  const expectedDamageToPlayer = hpLostToRetaliation + incomingAfterBlock.hpDamage
  const projectedHp = node.player.hp == null ? null : node.player.hp - incomingAfterBlock.hpDamage
  const initialThreat = new Map<string, number>()

  originalEnemies.forEach((enemy, index) => {
    const normalized = normalizeEnemy(enemy, index, powerRules)
    initialThreat.set(
      normalized.id,
      incomingDamage([normalized]).damage
    )
  })

  let killBonus = 0
  for (const enemy of node.enemies) {
    if (enemy.hp <= 0) killBonus += 65 + (initialThreat.get(enemy.id) ?? 0) * 1.8
  }

  const usefulBlock = node.player.block - incomingAfterBlock.remainingBlock
  const preservesBlock = [...node.player.statuses, ...node.player.powers].some((power) => power.preservesBlock && power.amount > 0)
  const retainedBlockValue = preservesBlock ? incomingAfterBlock.remainingBlock * 0.55 : 0
  const survivalPenalty = expectedDamageToPlayer * 2.8
  const lethalPenalty = projectedHp != null && projectedHp <= 0 ? 500 : 0
  const statusValue = scoreStatuses(node)
  const energyValue = Math.min(6, node.player.energy) * 0.12
  const drawValue = node.cardsDrawn * 4.5
  const retaliationValue = expectedRetaliationDamage(node.enemies, node.player)

  return (
    node.damageToEnemies * 1.15 +
    killBonus +
    usefulBlock * 1.6 +
    retainedBlockValue -
    survivalPenalty -
    lethalPenalty +
    statusValue +
    energyValue +
    drawValue +
    retaliationValue * 1.1
  )
}

function expectedRetaliationDamage(enemies: SimEnemy[], player: SimPlayer): number {
  const retaliationPerHit = [...player.statuses, ...player.powers].reduce(
    (total, power) => total + (power.retaliationDamagePerHit ?? 0) * Math.max(0, power.amount),
    0
  )
  if (retaliationPerHit <= 0) return 0
  let total = 0
  for (const enemy of enemies) {
    if (enemy.hp <= 0) continue
    let hits = 0
    for (const intent of enemy.intents) {
      if (intent.type.endsWith('SingleAttackIntent') || intent.type.endsWith('DeathBlowIntent')) hits += 1
      else if (intent.type.endsWith('MultiAttackIntent')) {
        const label = (intent.valueLabel ?? '').replace(/\[[^\]]+\]/g, '').trim()
        const match = /^(-?\d+(?:\.\d+)?)\s*[x×]\s*(\d+)$/.exec(label)
        if (match) hits += Math.max(0, Number(match[2]))
      }
    }
    total += Math.min(enemy.hp, hits * retaliationPerHit)
  }
  return total
}

function scoreStatuses(node: SimNode): number {
  let value = 0
  for (const enemy of node.enemies) {
    if (enemy.hp <= 0) continue
    const threat = incomingDamage([enemy]).damage
    for (const status of enemy.statuses) {
      const received = status.damageReceivedMultiplier ?? 1
      const dealt = status.damageDealtMultiplier ?? 1
      // Counter stacks are duration, not a repeated damage multiplier. Score the
      // immediate modifier once rather than pretending 3 Vulnerable stacks mean
      // 3 x 50% damage.
      if (received > 1) value += Math.min(18, (received - 1) * 12)
      if (dealt < 1) value += Math.min(24, (1 - dealt) * threat * 0.8)
      if (status.poisonDamagePerStack != null) {
        value += Math.min(enemy.hp, status.poisonDamagePerStack * status.amount) * 0.75
      }
    }
  }
  for (const status of node.player.statuses) {
    const dealt = status.damageDealtMultiplier ?? 1
    if (dealt > 1) value += Math.min(14, (dealt - 1) * 10 * Math.max(1, status.amount))
  }
  return value
}

function collectCoverageWarnings(input: CombatPlanInput, unsupportedCardCount: number): string[] {
  const warnings: string[] = []
  for (const card of input.hand) {
    const rule = input.rules[card.id]
    for (const limitation of rule?.limitations ?? []) warnings.push(card.id + ': ' + limitation)
  }
  if (input.hand.some((card) => input.rules[card.id]?.effects.some((effect) => effect.type === 'createCard'))) {
    warnings.push('Generated cards with verified rules can be sequenced after their creator; generated-card interactions and conditional modifications are not all modeled.')
  }
  if (input.hand.some((card) => input.rules[card.id]?.effects.some((effect) => effect.type === 'draw'))) {
    warnings.push('Cards drawn by the suggested sequence are counted for card advantage, but the drawn cards are not added to the simulated hand or sequenced.')
  }
  if (input.player.currentHp == null) warnings.push('Player HP is not available.')
  if (input.player.block == null) warnings.push('Player Block is not available.')
  if (input.player.powers == null) warnings.push('Player powers could not be read.')

  const noteUnknownPowers = (powers: Sts2CombatPower[] | null | undefined, owner: string): void => {
    if (powers == null) return
    for (const power of powers) {
      if (!input.powerRules[power.id]) {
        warnings.push(owner + ' has an unmodelled power: ' + power.id + '.')
      }
    }
  }
  noteUnknownPowers(input.player.powers, 'Player')

  for (const [index, enemy] of input.enemies.entries()) {
    const label = enemy.name ?? 'Enemy ' + (index + 1)
    if (enemy.currentHp == null) warnings.push(label + ' HP is not available.')
    if (enemy.block == null) warnings.push(label + ' Block is not available.')
    if (enemy.powers == null) warnings.push(label + ' powers could not be read.')
    noteUnknownPowers(enemy.powers, label)
  }

  const normalizedEnemies = input.enemies
    .filter((enemy) => enemy.currentHp != null && enemy.currentHp > 0)
    .map((enemy, index) => normalizeEnemy(enemy, index, input.powerRules))
  const unknownIntents = incomingDamage(normalizedEnemies).unknownIntents
  for (const intent of unknownIntents) warnings.push('Unsupported enemy attack intent: ' + intent)

  if (unsupportedCardCount > 0) {
    warnings.push(unsupportedCardCount + ' card(s) in hand do not have a complete verified effect rule.')
  }
  warnings.push('Relic triggers and unregistered card hooks are not simulated.')
  return [...new Set(warnings)]
}

function parseAttackIntentComponents(intent: Sts2Intent): { perHit: number; hits: number } | null {
  const type = intent.type
  const isSingle = type.endsWith('SingleAttackIntent') || type.endsWith('DeathBlowIntent')
  const isMulti = type.endsWith('MultiAttackIntent')
  if (!isSingle && !isMulti) return null

  const label = (intent.valueLabel ?? '').replace(/\[[^\]]+\]/g, '').trim()
  if (isMulti) {
    const match = /^(-?\d+(?:\.\d+)?)\s*[x×]\s*(\d+)$/.exec(label)
    if (!match) return null
    return { perHit: Math.max(0, Number(match[1])), hits: Math.max(0, Number(match[2])) }
  }
  const single = /^-?\d+(?:\.\d+)?$/.exec(label)
  return single ? { perHit: Math.max(0, Number(label)), hits: 1 } : null
}

function parseAttackIntent(intent: Sts2Intent): number | null {
  const parsed = parseAttackIntentComponents(intent)
  return parsed ? parsed.perHit * parsed.hits : null
}

function incomingDamageAfterBlock(
  enemies: SimEnemy[],
  initialBlock: number,
  player: SimPlayer
): { hpDamage: number; remainingBlock: number } {
  let block = Math.max(0, initialBlock)
  let hpDamage = 0
  let bufferCharges = [...player.statuses, ...player.powers].reduce(
    (total, power) => total + (power.preventDamageHitCount ?? 0) * Math.max(0, power.amount),
    0
  )
  const caps = [...player.statuses, ...player.powers]
    .filter((power) => power.damageCapPerHit != null && power.amount > 0)
    .map((power) => power.damageCapPerHit as number)
  const damageCap = caps.length ? Math.min(...caps) : null

  for (const enemy of enemies) {
    if (enemy.hp <= 0) continue
    for (const intent of enemy.intents) {
      const parsed = parseAttackIntentComponents(intent)
      if (!parsed) continue
      for (let hit = 0; hit < parsed.hits; hit++) {
        const blocked = Math.min(block, parsed.perHit)
        block -= blocked
        const afterBlock = Math.max(0, parsed.perHit - blocked)
        if (afterBlock > 0 && bufferCharges > 0) {
          bufferCharges -= 1
        } else {
          hpDamage += damageCap == null ? afterBlock : Math.min(afterBlock, damageCap)
        }
      }
    }
  }
  return { hpDamage, remainingBlock: block }
}

function combinedMultiplier(
  modifiers: Sts2CombatModifier[],
  field: 'damageDealtMultiplier' | 'damageReceivedMultiplier'
): number {
  return modifiers.reduce((result, modifier) => {
    const value = modifier[field]
    return value != null && Number.isFinite(value) ? result * Math.max(0, value) : result
  }, 1)
}

function combinedDamageBonus(modifiers: Sts2CombatModifier[]): number {
  return modifiers.reduce(
    (total, modifier) =>
      total + (modifier.damageDealtBonusPerStack ?? 0) * modifier.amount,
    0
  )
}

function combinedShivDamageBonus(modifiers: Sts2CombatModifier[]): number {
  return modifiers.reduce(
    (total, modifier) => total + (modifier.shivDamageBonusPerStack ?? 0) * modifier.amount,
    0
  )
}

function combinedBlockBonus(modifiers: Sts2CombatModifier[]): number {
  return modifiers.reduce(
    (total, modifier) => total + (modifier.blockBonusPerStack ?? 0) * modifier.amount,
    0
  )
}

function combinedReduction(modifiers: Sts2CombatModifier[]): number {
  return modifiers.reduce(
    (total, modifier) =>
      total + (modifier.flatDamageReduction != null && Number.isFinite(modifier.flatDamageReduction)
        ? Math.max(0, modifier.flatDamageReduction)
        : 0),
    0
  )
}

function combinedRetaliation(modifiers: Sts2CombatModifier[]): number {
  return modifiers.reduce(
    (total, modifier) =>
      total + (modifier.retaliationDamagePerHit != null && Number.isFinite(modifier.retaliationDamagePerHit)
        ? Math.max(0, modifier.retaliationDamagePerHit)
        : 0),
    0
  )
}

function addAppliedModifier(
  statuses: Sts2CombatModifier[],
  powers: Sts2CombatModifier[],
  incoming: Sts2CombatModifier
): Sts2CombatModifier[] {
  const existingPower = powers.find((power) => power.id === incoming.id)
  if (existingPower) {
    existingPower.amount += incoming.amount
    return statuses
  }
  return addStatus(statuses, incoming)
}

function addStatus(
  current: Sts2CombatModifier[],
  incoming: Sts2CombatModifier
): Sts2CombatModifier[] {
  const existing = current.find((status) => status.id === incoming.id)
  if (!existing) return [...current, { ...incoming }]
  return current.map((status) =>
    status.id === incoming.id
      ? { ...status, ...incoming, amount: status.amount + incoming.amount }
      : status
  )
}

function cloneModifiers(modifiers: Sts2CombatModifier[]): Sts2CombatModifier[] {
  return modifiers.map((modifier) => ({ ...modifier }))
}

function cloneNode(node: SimNode): SimNode {
  return {
    player: {
      ...node.player,
      statuses: cloneModifiers(node.player.statuses),
      powers: cloneModifiers(node.player.powers)
    },
    enemies: node.enemies.map((enemy) => ({
      ...enemy,
      statuses: cloneModifiers(enemy.statuses),
      powers: cloneModifiers(enemy.powers),
      intents: enemy.intents.map((intent) => ({ ...intent }))
    })),
    used: [...node.used],
    actions: [...node.actions],
    damageToEnemies: node.damageToEnemies,
    blockGained: node.blockGained,
    cardDamageBonuses: { ...node.cardDamageBonuses },
    cardsDrawn: node.cardsDrawn,
    drawPileRemaining: node.drawPileRemaining,
    handSize: node.handSize,
    attackCardsPlayed: node.attackCardsPlayed,
    maxHpGained: node.maxHpGained
  }
}

function stateSignature(node: SimNode): string {
  return [
    node.used.slice().sort((a, b) => a - b).join(','),
    node.player.energy.toFixed(2),
    String(node.player.hp),
    node.player.block.toFixed(2),
    String(node.cardsDrawn),
    String(node.drawPileRemaining),
    String(node.handSize),
    String(node.attackCardsPlayed),
    String(node.maxHpGained),
    Object.entries(node.cardDamageBonuses).sort(([a],[b]) => a.localeCompare(b)).map(([id, amount]) => id + ':' + amount).join(','),
    node.player.statuses.map((status) => status.id + ':' + status.amount).join(','),
    node.player.powers.map((power) => power.id + ':' + power.amount).join(','),
    node.enemies
      .map((enemy) =>
        [
          enemy.id,
          enemy.hp.toFixed(2),
          enemy.block.toFixed(2),
          enemy.statuses.map((status) => status.id + ':' + status.amount).join(','),
          enemy.powers.map((power) => power.id + ':' + power.amount).join(',')
        ].join('/')
      )
      .join(';')
  ].join('|')
}

function clampInteger(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.floor(value)))
}

function round(value: number): number {
  return Math.round(value * 100) / 100
}
