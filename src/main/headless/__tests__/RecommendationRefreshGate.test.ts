import type { HeadlessLiveState } from '../LiveCombatState'
import { RecommendationRefreshGate } from '../RecommendationRefreshGate'
import type { Sts2CombatAdvisorStep } from '@shared/types'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function state(hand: string[], round = 1, side = 1, potions: Array<string | null> = ['FIRE']): HeadlessLiveState {
  return {
    round_number: round, current_side: side,
    player: { energy: 2, max_energy: 3, stars: 0, current_hp: 70, max_hp: 70, block: 0, powers: [] },
    enemies: [],
    piles: {
      hand: hand.map(id => ({ id, upgrade_level: 0, enchantment: null, enchantment_amount: 0, enchantment_status: 0, affliction: null, affliction_amount: 0, costs_x: false, current_cost: 1, default_cost: 1 })),
      draw: [], discard: [], play: [], exhaust: []
    },
    relics: [], potion_slots: potions
  }
}

function step(kind: Sts2CombatAdvisorStep['kind'], cardId: string | null, potionId: string | null = null): Sts2CombatAdvisorStep {
  return {
    kind, label: kind, verb: kind, decisionKind: 'combat', selectionKind: null, selectionPrompt: null,
    selectionPile: null, sourceKind: 'hand', sourceIndex: 0, sourceId: cardId, cardId, cardUpgrade: 0,
    potionId, targetId: null, targetModelId: null, targetName: null, targetSide: null, targetIsSelf: false, targetType: null
  }
}

export function runRecommendationRefreshGateTests(): void {
  const gate = new RecommendationRefreshGate()
  gate.arm(state(['STRIKE', 'DEFEND']), [step('play-card', 'STRIKE'), step('play-card', 'DEFEND')])
  assert(gate.observe(state(['DEFEND'])) === null, 'Expected card play must retain the cached recommendation.')
  assert(gate.active, 'Expected sequence progress must keep the gate armed.')
  assert(gate.observe(state(['DEFEND', 'BASH'])) === 'draw', 'A newly drawn card must invalidate the cache.')

  gate.arm(state(['STRIKE', 'DEFEND']), [step('play-card', 'STRIKE')])
  assert(gate.observe(state(['STRIKE'])) === 'deviation', 'An unexpected card play must invalidate the cache.')

  gate.arm(state(['STRIKE']), [step('play-card', 'STRIKE')])
  assert(gate.observe(state(['STRIKE'], 2)) === 'new-turn', 'A new round must request a fresh recommendation.')

  gate.arm(state(['STRIKE']), [step('use-potion', null, 'FIRE')])
  assert(gate.observe(state(['STRIKE'], 1, 1, [null])) === null, 'Using the recommended potion must preserve the cached sequence.')
}
