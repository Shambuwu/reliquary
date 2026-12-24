import type { RawReadField } from './readerProtocol'

export type RecoveryAction = 'none' | 'restart' | 'redetect'

/** Failure to read optional offer geometry is not a broken core connection.
 * Those failures still mark the individual snapshot field unavailable, but
 * cannot suppress the player's independent deck or combat state. */
export class PollRecovery {
  private streak = 0

  reset(): void { this.streak = 0 }

  observe(failed: readonly RawReadField[]): { errorStreak: number; action: RecoveryAction } {
    if (!failed.some(field => field !== 'items')) this.streak = 0
    else this.streak++
    return { errorStreak: this.streak,
      action: this.streak >= 40 ? 'redetect' : this.streak === 20 ? 'restart' : 'none' }
  }
}
