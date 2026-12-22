import type { Sts2CombatAdvisorStep } from '@shared/types'
import type { HeadlessLiveState } from './LiveCombatState'

export type RecommendationRefreshReason = 'new-turn' | 'draw' | 'deviation'

/** Keeps a policy sequence cached while observed card/potion actions follow it. */
export class RecommendationRefreshGate {
  private previous: HeadlessLiveState | null = null
  private sequence: Sts2CombatAdvisorStep[] = []
  private cursor = 0

  get active(): boolean { return this.previous !== null }

  arm(state: HeadlessLiveState, sequence: Sts2CombatAdvisorStep[]): void {
    this.previous = state
    this.sequence = sequence.slice()
    this.cursor = 0
  }

  clear(): void {
    this.previous = null
    this.sequence = []
    this.cursor = 0
  }

  observe(state: HeadlessLiveState): RecommendationRefreshReason | null {
    if (!this.previous) return 'deviation'
    if (state.round_number !== this.previous.round_number || state.current_side !== this.previous.current_side) {
      this.clear()
      return 'new-turn'
    }

    const removed = difference(this.previous.piles.hand.map(card => card.id), state.piles.hand.map(card => card.id))
    const added = difference(state.piles.hand.map(card => card.id), this.previous.piles.hand.map(card => card.id))
    if (added.length > 0) {
      this.clear()
      return 'draw'
    }

    for (const cardId of removed) {
      const expected = this.sequence[this.cursor]
      if (!expected || !['play-card', 'discard-card', 'remove-card', 'select-card'].includes(expected.kind) || expected.cardId !== cardId) {
        this.clear()
        return 'deviation'
      }
      this.cursor++
    }

    if (!same(this.previous.potion_slots, state.potion_slots)) {
      let consumed: string | null = null
      for (let index = 0; index < this.previous.potion_slots.length; index++) {
        if (this.previous.potion_slots[index] !== state.potion_slots[index] && this.previous.potion_slots[index] !== null) {
          consumed = this.previous.potion_slots[index]
          break
        }
      }
      const expected = this.sequence[this.cursor]
      if (!expected || !['use-potion', 'discard-potion'].includes(expected.kind) ||
          (expected.potionId !== null && expected.potionId !== consumed)) {
        this.clear()
        return 'deviation'
      }
      this.cursor++
    }

    this.previous = state
    return null
  }
}

function difference(left: string[], right: string[]): string[] {
  const remaining = new Map<string, number>()
  for (const item of right) remaining.set(item, (remaining.get(item) ?? 0) + 1)
  const removed: string[] = []
  for (const item of left) {
    const count = remaining.get(item) ?? 0
    if (count > 0) remaining.set(item, count - 1)
    else removed.push(item)
  }
  return removed
}

function same(left: Array<string | null>, right: Array<string | null>): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}
