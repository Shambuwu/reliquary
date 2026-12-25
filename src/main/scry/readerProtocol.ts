import type { WindowBounds } from '@shared/types'
import type { SeatObservation, MultiplayerCheckpointContext, MultiplayerReadStage } from './seatProbe'
import type { GuestNativeCheckpoint } from './nativeCheckpoint'
import type { MapProbeResult } from './mapProbe'
import type {
  RawEnemiesState,
  RawHoverTips,
  RawNGameState,
  RawCombatReplay,
  RawPileState,
  RawVisibleItems
} from './readers'

/**
 * The wire between the main process and the forked memory reader.
 *
 * Deliberately raw: the child sends what it read, the parent decides what it
 * means. Keeping Codex enrichment, settings and IPC on the parent side means a
 * reader restart loses at most one snapshot, never any app state — and the
 * types here are the whole contract, so a crash cannot leave the two halves
 * disagreeing about shape.
 */

export type HostToReader = { type: 'start' } | { type: 'stop' } | { type: 'coopSnapshotEnabled'; enabled: boolean } | { type: 'coopComputeBusy'; busy: boolean }

export type RawReadField = 'nGame' | 'pile' | 'enemies' | 'items'

/** The raw reads that make up one poll, as a unit the cache can hold. */
export interface RawSnapshot {
  trialTimings?: Record<string,number>
  nGame: RawNGameState | null
  pile: RawPileState | null
  enemies: RawEnemiesState | null
  items: RawVisibleItems | null
  /** Core reads that threw this poll. A normal null result is not a failure. */
  readFailures?: Partial<Record<RawReadField, true>>
  /**
   * Where the GAME is drawing its own hover popups this instant.
   *
   * Optional, unlike its four siblings, because it is not a reading of the run:
   * it is momentary UI geometry that exists only to keep our stat panel from
   * covering the game's own tooltip. Nothing that reasons about a run (the
   * journal, and the synthetic snapshots that exercise it) has any business
   * fabricating one, so they are not made to.
   */
  hoverTips?: RawHoverTips | null
  /** Supplemental game-authored combat replay. It is not a core reader failure. */
  combatReplay?: RawCombatReplay | null
}

export type ReaderToHost =
  | {type:'capturePhase';phase:string;value:number}
  /** Sent immediately on spawn, before any command. */
  | { type: 'spawned'; pid: number; lastPid: number | null }
  | { type: 'ready'; pid: number }
  /** Whether the native reader loaded, reported once per child start. */
  | { type: 'moduleStatus'; loaded: boolean; error: string | null }
  | {
      type: 'process'
      detected: boolean
      pid: number | null
      bounds: WindowBounds | null
      active: boolean
      /** The game executable's full path, when it could be resolved. The host opens the pack beside it. */
      exePath?: string | null
    }
  | { type: 'connect'; ok: boolean; pid: number; error: string | null }
  | { type: 'processGone' }
  | { type: 'gameVersion'; version: string | null }
  | ({ type: 'snapshot'; multiplayerContext?: MultiplayerCheckpointContext | null; guestCheckpoint?: GuestNativeCheckpoint | null; multiplayerReadStage?: MultiplayerReadStage | null; verifiedCoopReplay?: RawCombatReplay | null; multiplayerSnapshotDetail?: string | null } & RawSnapshot)
  | {
      type: 'readFailed'
      message: string
      stack: string | null
      transient: boolean
      errorStreak: number
      transientTotal: number
      fields: RawReadField[]
    }
  | { type: 'error'; scope: string; message: string; stack: string | null; transient: boolean }
  | { type: 'log'; level: 'log' | 'warn' | 'error'; text: string }
  /** Opt-in map diagnostic: never part of a raw recommendation snapshot. */
  | { type: 'seatProbe'; observation: SeatObservation }
  | { type: 'mapProbe'; observation: MapProbeResult }
