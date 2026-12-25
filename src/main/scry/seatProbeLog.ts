// Main-process-only log projection. Do not import reader-only values here:
// reader.mjs is unpacked and must not require shared Rollup chunks.
import type { Seat, SeatEvent, SeatObservation } from './seatProbe'

const MAX_SEATS = 4
const MAX_EVENTS = 16
const KINDS = ['game-action', 'hook-action', 'resume-action', 'player-choice', 'unknown'] as const
const ACTIONS = ['NetPlayCardAction', 'NetUsePotionAction', 'NetDiscardPotionGameAction',
  'NetEndPlayerTurnAction', 'NetUndoEndPlayerTurnAction', 'NetReadyToBeginEnemyTurnAction'] as const
export function routeSeatProbe(enabled: boolean, observation: SeatObservation, localLog: (text: string) => void): void {
  if (!enabled) return
  const safe = projectSeatLog(observation)
  localLog('[seat-probe] ' + JSON.stringify(safe))
}

function projectSeatLog(observation: SeatObservation): SeatObservation {
  if (observation?.status === 'unavailable') return { status: 'unavailable' }
  const malformed = { status: 'malformed' } as const
  if (observation?.status !== 'multiplayer' ||
      !Array.isArray(observation.liveOrder) || observation.liveOrder.length < 2 ||
      observation.liveOrder.length > MAX_SEATS ||
      !Array.isArray(observation.events) || observation.events.length > MAX_EVENTS ||
      typeof observation.truncated !== 'boolean') return malformed
  const count = observation.liveOrder.length
  const ordinal = (value: number) => Number.isInteger(value) && value >= 0 && value < count
  const liveOrder = [...observation.liveOrder]
  if (!ordinal(observation.localSeat) || !liveOrder.every(ordinal) || new Set(liveOrder).size !== count) return malformed
  const isSeat = (value: Seat) => value === 'unknown' || (typeof value === 'number' && ordinal(value))
  const events: SeatEvent[] = []
  for (const event of observation.events) {
    if (!event) return malformed
    const { index, kind, owner, target, choiceTarget, action, choiceType } = event
    const last = events.at(-1)
    if (!Number.isInteger(index) || index < 0 || index > 0x7fffffff || (last && index !== last.index + 1) ||
        !KINDS.includes(kind) || !isSeat(owner) || (target !== null && !isSeat(target)) ||
        (choiceTarget !== null && !isSeat(choiceTarget)) ||
        (action !== null && !ACTIONS.includes(action)) ||
        (choiceType !== null && (!Number.isInteger(choiceType) || choiceType < 1 || choiceType > 6))) return malformed
    events.push({ index, kind, owner, target, choiceTarget, action, choiceType })
  }
  return { status: 'multiplayer', localSeat: observation.localSeat, liveOrder, events, truncated: observation.truncated }
}
