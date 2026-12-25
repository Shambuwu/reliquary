import { isDeepStrictEqual } from 'node:util'
import { isCanonicalUInt64 } from './exactCheckpointId'
import type { RawCombatReplay, RawCombatReplayEvent as Event } from '../scry/readers'

// Offline boundary. Handles must belong to the isolated simulator, never the live client.
// The host projects candidate messages back into the same MCR schema at this cursor.
type Candidate<T> = { event: Event; handle: T }
type Boundary<T> =
  | { kind: 'actions'; rows: Candidate<T>[] }
  | { kind: 'prompt'; owner: string; choiceId: number; rows: Candidate<T>[] }
  | { kind: 'engine'; event: Event }
export interface ReplayHost<T> {
  // Ordered pairs from restore, not an unordered set of players.
  seats: readonly { saved: string; restored: string }[]
  counters: { nextActionId: number; nextHookId: number; nextChecksumId: number;
    choiceIds: number[]; rewardIds: number[] }
  boundary(): Boundary<T>
  local(handle: T): void
  client(seat: number): { sendAction(handle: T): void; sendChoice(id: number, handle: T): void }
  // Consume exactly one emitted event, including automatic hooks/resumptions.
  emitted(): Event
}

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Multiplayer replay mismatch: discard shadow session')
}
function id(value: unknown): string {
  check(isCanonicalUInt64(value))
  return value
}
const uint = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 0xffffffff

/** Full-prefix replay only. No inference or continuation on a partial pass. */
export function replayRecordedSeats<T>(raw: RawCombatReplay, checkpoint: readonly string[],
  live: readonly string[], local: string, host: ReplayHost<T>) {
  const saved = Array.from(checkpoint, id)
  const n = saved.length
  check(n >= 2 && n <= 4 && new Set(saved).size === n && live.length === n &&
    new Set(Array.from(live, id)).size === n && saved.every(x => live.includes(x)))
  const localSeat = saved.indexOf(id(local))
  check(localSeat >= 0 && host.seats.length === n)
  const restored = saved.map((x, i) => {
    const pair = host.seats[i]
    check(pair.saved === x)
    return id(pair.restored)
  })
  // Saved identities can remain unchanged. Only accept the complete v2.2
  // synthetic scheme as an alternative, never a mixture or a permutation.
  check(restored.every((x,i) => x === saved[i]) ||
    restored.every((x,i) => x === String(i === 0 ? 1 : 1000 + i)))
  const translate = (x: string | null) => {
    if (x === null) return null
    const seat = saved.indexOf(id(x))
    check(seat >= 0)
    return restored[seat]
  }
  check(raw.status === 'recording' && raw.checkpointPresent && raw.headerComplete &&
    raw.checkpointPlayerCount === n && raw.runStartTime !== null &&
    raw.runStartTime === raw.checkpointStartTime && raw.deltaComplete &&
    raw.eventsFrom === 0 && raw.eventCount === raw.events.length)
  const {nextActionId, nextHookId, nextChecksumId, choiceIds, rewardIds} = raw
  check(uint(nextActionId) && uint(nextHookId) && uint(nextChecksumId) &&
    Array.isArray(choiceIds) && Array.from(choiceIds).every(uint) &&
    Array.isArray(rewardIds) && Array.from(rewardIds).every(uint) &&
    isDeepStrictEqual(host.counters, {nextActionId, nextHookId, nextChecksumId, choiceIds, rewardIds}))
  // Validate all identities before the first side effect. Never reorder checkpoint
  // players to make the human seat zero: choice counters are seat-indexed.
  const events = Array.from(raw.events, (e,i) => {
    check(e.index === i && e.complete === true && !e.diagnostic)
    check((e.kind === 'resume-action') === (e.playerId === null))
    check(e.targetPlayerId === null || (e.kind === 'game-action' && e.actionType === 'NetUsePotionAction'))
    check((e.choicePlayerId !== null) === (e.kind === 'player-choice' && e.choiceType === 5))
    switch (e.kind) {
      case 'game-action':
        check(['NetPlayCardAction','NetUsePotionAction','NetDiscardPotionGameAction',
          'NetEndPlayerTurnAction','NetUndoEndPlayerTurnAction','NetReadyToBeginEnemyTurnAction'].includes(e.actionType ?? ''))
        break
      case 'player-choice':
        check(uint(e.choiceId) && [1,2,3,5,6].includes(e.choiceType ?? -1))
        break
      case 'hook-action': check(uint(e.hookId) && uint(e.gameActionType)); break
      case 'resume-action': check(uint(e.actionId)); break
      default: throw new Error('Unsupported replay event')
    }
    return { ...structuredClone(e), playerId:translate(e.playerId),
      targetPlayerId:translate(e.targetPlayerId), choicePlayerId:translate(e.choicePlayerId) }
  })
  for (const e of events) {
    const b = host.boundary()
    if (b.kind === 'engine') {
      check(isDeepStrictEqual(b.event, e))
    } else {
      if (b.kind === 'prompt') {
        check(e.kind === 'player-choice' && b.owner === e.playerId && b.choiceId === e.choiceId)
      } else check(e.kind === 'game-action' && e.actionType !== 'NetReadyToBeginEnemyTurnAction')
      const matches = b.rows.filter(row => isDeepStrictEqual(row.event, e))
      check(matches.length === 1)
      const seat = restored.indexOf(id(e.playerId))
      const handle = matches[0].handle
      if (seat === 0) host.local(handle)
      else if (b.kind === 'prompt') host.client(seat).sendChoice(b.choiceId, handle)
      else host.client(seat).sendAction(handle)
    }
    check(isDeepStrictEqual(host.emitted(), e))
  }
  const next = host.boundary()
  if (next.kind === 'prompt') {
    const seat = restored.indexOf(id(next.owner))
    check(seat >= 0 && uint(next.choiceId))
    return { localSeat, consumed:events.length, stop:seat === localSeat ? 'local-prompt' : 'remote-prompt' }
  }
  return { localSeat, consumed:events.length, stop:next.kind === 'engine' ? 'engine-pending' : 'prefix-end' }
}
