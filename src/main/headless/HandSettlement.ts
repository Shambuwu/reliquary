import type { RawSnapshot } from '../scry/readerProtocol'

/** Draws can pause for more than one 250ms reader tick. Only fresh raw
 * polls can close the window. An ordinary card removal does not open it. */
export class HandSettlement {
  private last?: { token: string; round: number; hand: string[]; draw: number }
  private until = 0

  reset(): void {
    this.last = undefined
    this.until = 0
  }

  observe(raw: RawSnapshot, token: string | null, now: number): boolean {
    const { pile, enemies } = raw
    if (!token || !enemies?.isCombatInProgress || enemies.currentSide !== 1 ||
        enemies.roundNumber == null || !pile || pile.drawCount == null || pile.handCount !== pile.hand.length) {
      this.reset()
      return false
    }
    const last = this.last
    const hand = pile.hand.map(card => card.id)
    const round = enemies.roundNumber
    this.last = { token, round, hand, draw: pile.drawCount }
    const remaining = last?.hand.slice() ?? []
    const added = hand.some(id => {
      const index = remaining.indexOf(id)
      if (index < 0) return true
      remaining.splice(index, 1)
      return false
    })
    if (!last || token !== last.token || round !== last.round || added || pile.drawCount < last.draw) {
      this.until = now + 750
    }
    return now < this.until
  }
}

/** Keep transient failures out of both the dashboard and the overlay.
 * A new revision cancels the pending message, even if it later reverts. */
export class PendingFailure<T> {
  private pending?: { key: string; value: T; since: number }
  get active(): boolean { return !!this.pending }
  hold(key: string, value: T, now: number): void {
    this.pending = { key, value, since: now }
  }
  clear(): void { this.pending = undefined }
  poll(key: string | null, now: number): T | 'waiting' | undefined {
    const pending = this.pending
    if (!pending) return
    if (pending.key !== key) { this.clear(); return }
    if (now - pending.since < 650) return 'waiting'
    this.clear()
    return pending.value
  }
}
