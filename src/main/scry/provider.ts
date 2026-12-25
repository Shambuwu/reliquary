/* eslint-disable @typescript-eslint/no-explicit-any */

import { applyCardRecommendation } from './recommendationPanel'
import { hasVisibleCardBounds } from '@shared/cardBadgeBounds'
import { get as httpsGet } from 'https'
import { telemetry } from '../telemetry/Telemetry'
import { recordLocalDiagnostic } from '../logBus'
import { ReaderHost } from './ReaderHost'
import type { RawSnapshot, ReaderToHost } from './readerProtocol'
import { CodexClient, type RunCardAdvice, type WatchlistResult } from '../codex/CodexClient'
import {
  UNTAPPED_FALLBACK_BUILDS,
  cardsFromCodex,
  cardsFromUntapped,
  isUntappedPayload,
  mergeCardData,
  namesFromUntapped,
  synthesizeCardInfo,
  untappedUrl,
  type RawCardMeta,
  type UntappedPayload
} from './cardData'
import { GamePack } from './gamePack'
import { routeSeatProbe } from './seatProbeLog'
import type { MultiplayerCheckpointContext, MultiplayerReadStage } from './seatProbe'
import type { GuestNativeCheckpoint } from './nativeCheckpoint'
import { twoSeatCheckpoint } from '../headless/twoSeatCheckpoint'
import { CombatReplayAccumulator } from './combatReplayAccumulator'
import { CurrentRunSaveReader, type LiveRunSaveResult } from './currentRunSaveReader'
// Types only: the reads themselves now happen in the forked reader process.
import type {
  RawCard,
  RawEnemiesState,
  RawHoverTips,
  RawNGameState,
  RawPileState,
  RawVisibleItems
} from './readers'
import type {
  KeyedSnapshot,
  Sts2Card,
  Sts2CardData,
  Sts2CardInfo,
  Sts2CombatReplayState,
  Sts2EnemiesState,
  Sts2LayoutState,
  Sts2NGameState,
  Sts2PileState,
  Sts2StatPanel,
  Sts2SkipRecommendation,
  Sts2WatchlistItem,
  WindowBounds
} from '@shared/types'

/**
 * Live StS2 data provider. Replaces the stub: detects the running game, opens a
 * scry connection, and polls the scene-tree readers, emitting the same keyed
 * snapshots the renderer already consumes. Card metadata (names/types/costs) is
 * fetched from Untapped's public sts2json CDN, keyed by the running build's
 * version — the readers only produce ids.
 *
 * Cadence and error handling mirror the original watchers (decomp/scry): poll
 * on a setTimeout chain, back off on repeated errors, rebuild the dotnet/godot
 * views on a crash, and re-detect when the process comes and goes.
 */


// A card offer must be stable for this many consecutive polls (~450ms at 150ms)
// before we spend a deck-conditioned draft-advice API call on it.
const OFFER_STABLE_POLLS = 3
const WATCHLIST_RETRY_BASE_MS = 60_000
const WATCHLIST_RETRY_MAX_MS = 5 * 60_000

/** How long a non-exact card-data load stands before the same build re-checks. */
const CARD_DATA_RECHECK_MS = 30 * 60_000
/** Long enough for the compendium's background refetch of a stale catalog to land. */
const CARD_DATA_STALE_RELOAD_MS = 45_000

export interface ProcessState {
  detected: boolean
  pid: number | null
  bounds: WindowBounds | null
  active: boolean
}

/**
 * What a raw-tap consumer needs to know about the poll it is being handed, over
 * and above the reads themselves.
 *
 * `seq` exists because the emitted snapshots are change-deduplicated and the
 * raw tap is not: "the same value for 3 consecutive polls" is a real question
 * for the recorder and an unanswerable one downstream of `emitSnapshot`.
 * `errorStreak` is here because a dead-pointer streak inside a live run reads
 * exactly like quit-to-menu (`nGame: null` either way), and only the streak
 * tells them apart.
 */
export interface RawTapContext {
  /** Monotonic poll counter for this provider. */
  seq: number
  /** Whether the game window is currently detected. */
  detected: boolean
  /** Consecutive failed reads, from the reader's own counter. 0 when healthy. */
  errorStreak: number
  gameVersion: string | null
}

/** Replay prefix and checkpoint paired with one raw reader poll. */
export interface RawCombatReplayTap {
  replay: Sts2CombatReplayState
  save: LiveRunSaveResult | null
  /** Private headless input, intentionally excluded from the journal RawSnapshot. */
  multiplayerContext?: MultiplayerCheckpointContext | null
  multiplayerReadStage?: MultiplayerReadStage | null
  verifiedCoopReplay?: import('./readers').RawCombatReplay | null
  multiplayerSnapshotDetail?: string | null
}

/**
 * Lifecycle facts the raw snapshot stream cannot carry, because they arrive
 * *instead* of a snapshot. `processGone` is deliberately not treated as gospel
 * by consumers: the reader synthesises one after 40 consecutive failed polls
 * with the game still running, so it means "we lost the game" no more reliably
 * than a long error streak does.
 */
export type RawTapSignal =
  | { type: 'processGone'; errorStreak: number }
  | { type: 'readFailed'; errorStreak: number; transient: boolean }
  | { type: 'gameVersion'; version: string | null }

export interface ScryProviderCallbacks {
  emit(snap: KeyedSnapshot): void
  onProcess(state: ProcessState): void
  /**
   * Every poll, undeduplicated and underived — the run recorder's input.
   *
   * The emitted keyed snapshots are the *renderer* contract and drop nearly
   * everything run capture needs: the owned deck, the exhaust pile, per-card
   * instance addresses, offered ids and prices, and the polls themselves. This
   * tap is what journal-plan §2.2 asked for ("the provider exposes a tap") and
   * it is additive: nothing above it changes shape or cadence.
   */
  onCapturePhase?(phase:string,value:number):void
  onRaw?(raw: RawSnapshot, ctx: RawTapContext, replayCheckpoint: RawCombatReplayTap | null): void
  /** The out-of-band half of the same tap. */
  onRawSignal?(signal: RawTapSignal): void
  /** A verified run-save checkpoint matched to the game's native MCR. Never contains game writes. */
  onCombatReplay?(state: Sts2CombatReplayState, checkpoint: LiveRunSaveResult | null): void
  /**
   * Spire Codex's card catalog rows (the compendium's cached `/api/cards`), or
   * null when unavailable. A card-data source in its own right now that
   * Untapped no longer publishes new builds.
   */
  loadCodexCards?(): Promise<{ rows: unknown[]; stale: boolean } | null>
}

export class Sts2ScryProvider {
  private reader: ReaderHost
  private replayAccumulator = new CombatReplayAccumulator()
  private replayStatePublished = false
  private currentRunSaveReader: CurrentRunSaveReader | null = null
  private currentRunSave: LiveRunSaveResult | null = null
  private currentRunSaveToken: string | null = null
  private currentRunSaveReadInFlightToken: string | null = null
  private currentRunSaveNextAttemptAt = 0
  private readerPid: number | null = null
  private connectError: string | null = null
  private moduleLoaded = false
  private errorStreak = 0
  private running = false
  // Raw-tap bookkeeping. Kept here rather than in the consumer so every tap
  // sees the same poll numbering and the same detection/version facts.
  private pollSeq = 0
  private detected = false
  private gameVersion: string | null = null
  private lastPlayerCount: number | null = null

  // Change-detection caches so we only emit when something actually changed.
  private lastNGame = ''
  private lastPile = ''
  private lastEnemies = ''
  private lastLayout = ''

  // Transition-only audit logging (fires on change, not every poll).
  private lastRoomType: string | null = null
  private lastCombatInProgress: boolean | null = false
  private lastObscured = false
  private lastLoggedDeckHash = ''

  // Cards created mid-combat only join the tracked deck once they leave hand.
  private cycledCardAddrs = new Set<string>()

  private cardDataVersion: string | null = null
  private cardDataFetching = false
  private cardDataRetryTimer: NodeJS.Timeout | null = null
  private cardDataRetries = 0
  /** The last build a card-data load completed for, exact or not, and when. */
  private cardDataSettledFor: string | null = null
  private cardDataSettledAt = 0
  /** Merged catalog data (Untapped + Codex); null until the first load lands. */
  private cardDataBase: Sts2CardData | null = null
  /** Cards no catalog knows, described from memory. Survives catalog reloads. */
  private cardDataSynth = new Map<string, Sts2CardInfo>()
  /** True once a catalog load has finished (either way); gates synthesis. */
  private cardDataAttempted = false
  /** `room:<class>` / `overlay:<class>` keys already reported as unrecognized. */
  private reportedScreens = new Set<string>()
  /** What each synthesized card was built from, so a later game-pack load can redo it. */
  private cardDataSynthMeta = new Map<string, RawCardMeta>()
  /** The game pack last opened (by path), and what it gave us. */
  private gamePackPath: string | null = null
  private gameTitles: Record<string, string> = {}
  private gameEnergyIcons: Record<string, string> = {}
  /** The one-shot reload armed when the Codex catalog was served stale. */
  private cardDataStaleReload: NodeJS.Timeout | null = null
  // id -> display name, spanning cards/relics/potions (for offered-item panels).
  private nameMap: Record<string, string> = {}

  // ── Spire Codex advisor ──
  private codex = new CodexClient()
  // Last authoritative owned-deck and relic identities; only a fresh complete
  // poll may authorize run-conditioned draft advice. Piles can warm the
  // fallback cache but never establish authoritative ownership.
  private runScoreEpoch = 0
  private lastCodexIdentity: string | null = null
  private deckSnapshot: string[] = []
  /** Whether we have ever captured an authoritative owned deck this run.
   * Keep it for display/fallback; never use this latch as evidence of freshness. */
  private deckSnapshotComplete = false
  /** True only when the latest poll independently read character, owned deck
   * and relic IDs in full. ReaderHost may otherwise retain last-good fields. */
  private recommendationContextFresh = false
  /** Complete owned-deck snapshot of cards that have not been upgraded yet. */
  private upgradeableDeckSnapshot: string[] = []
  private relicSnapshot: string[] = []
  private relicHash = ''
  /** Last reported reason advice was skipped, so it reports on change only. */
  private lastAdviceSkip = ''
  /**
   * Non-card item tracing state: the screen whose items have been logged, and
   * the kind|id pairs already printed for it. Cleared on every screen change so
   * each visit to a shop reports afresh, but a parked cursor reports once.
   */
  private itemLogSource = ''
  private itemLogSeen = new Set<string>()
  /** Last reported deck/pile sizes, so deck reads report on change only. */
  private lastDeckShape = ''
  private deckHash = ''
  private watchlistCache: Sts2WatchlistItem[] = []
  /** Deck/relic snapshot the displayed recommendations were calculated from. */
  private watchlistCacheHash = ''
  private watchlistInFlight = false
  private watchlistRequestedHash = ''
  private watchlistRetryKey = ''
  private watchlistRetryAt = 0
  private watchlistFailures = 0
  private character = ''
  private smithingReadyFor = ''
  private smithingRequestedFor = ''
  private smithingPending = false
  private smithingRetryAt = 0
  private skipRecommendationCache: Sts2SkipRecommendation | null = null
  private skipRecommendationRequestedFor = ''
  private skipRecommendationResultFor = ''
  private skipRecommendationInFlight = ''
  private skipRecommendationEvidence: Record<string, RunCardAdvice> | null = null
  private skipRecommendationRetryAt = 0
  // offerKey -> per-offered-id deck advice (filled async by ensureAdvise).
  private adviceCache = new Map<string, Record<string, RunCardAdvice>>()
  private adviceInFlight = new Set<string>()
  // offerKey -> earliest epoch ms to retry after a failed/no-data advise call.
  private adviceBackoff = new Map<string, number>()
  // Offer keys that returned a definitive "no deck data" — stops the loading
  // placeholder from spinning forever when the API simply has nothing.
  private adviceNoData = new Set<string>()
  private reprimeTimer: NodeJS.Timeout | null = null
  // Offer-set stability debounce: only fire draft-advice once the same offer key
  // has been seen on N consecutive layout reads (avoids scoring transient sets).
  private lastOfferKey = ''
  private offerKeyStreak = 0

  constructor(private readonly cb: ScryProviderCallbacks, appDataDir: string | null = null) {
    this.reader = new ReaderHost((msg) => this.onReaderMessage(msg))
    this.currentRunSaveReader = appDataDir ? new CurrentRunSaveReader(appDataDir) : null
  }

  setCoopSnapshotEnabled(enabled: boolean): void { this.reader.setCoopSnapshotEnabled(enabled) }
  setCoopComputeBusy(busy:boolean):void { this.reader.setCoopComputeBusy(busy) }

  start(): void {
    this.running = true
    // Settings are owned/emitted by the main-process SettingsStore, not here.
    this.cb.emit({ key: 'sts2.layoutState', value: { source: 'none', panels: [] } })
    // The Codex aggregates are game-agnostic — prime immediately so the advisor
    // is warm (and the dashboard shows status) before the game is even detected.
    void this.codex.prime().catch((err) => {
          console.warn('[codex-provider] prime failed', err)
          telemetry.issue('codex_prime_failed', 'warn', {}, err)
        })
    this.reader.start()
    // Self-heal failed/incomplete primes and check ready snapshots periodically.
    this.reprimeTimer = setInterval(() => {
      // The client throttles cheap ready-state checks; failed/stale refreshes
      // still use this three-minute recovery cadence.
      void this.codex.prime().catch(() => {})
    }, 3 * 60_000)
  }

  stop(): Promise<void> {
    this.running = false
    if (this.cardDataRetryTimer) clearTimeout(this.cardDataRetryTimer)
    if (this.cardDataStaleReload) clearTimeout(this.cardDataStaleReload)
    if (this.reprimeTimer) clearInterval(this.reprimeTimer)
    this.cardDataRetryTimer = null
    this.reprimeTimer = null
    return this.reader.stop()
  }

  get scryError(): string | null {
    return this.connectError
  }
  get connectedPid(): number | null {
    return this.readerPid
  }
  /** How many times the reader process has been restarted this session. */
  get readerRestarts(): number {
    return this.reader.restartCount
  }
  /**
   * Whether the native reader loaded. Answered by the child now, since the
   * main process no longer loads the binary at all — that was the point.
   */
  get scryModuleLoaded(): boolean {
    return this.moduleLoaded
  }
  /** Age of the newest reads, for the diagnostics panel. Null before first poll. */
  get snapshotAgeMs(): number | null {
    return this.reader.lastSnapshot?.ageMs ?? null
  }
  /** Primed-snapshot status for the dashboard diagnostics panel. */
  get codexStatus(): ReturnType<CodexClient['status']> {
    return this.codex.status()
  }
  /**
   * The advisor itself, for the post-run analysis pipeline's draft-advice
   * replays. Shared rather than duplicated on purpose: a second `CodexClient`
   * would write the same primed-snapshot cache file and — worse — reason about
   * the 15-req/min budget from its own corner, while the recorder's replays and
   * the live overlay's advice hit the very same endpoint. One client, one
   * `codexHttp`, one cooldown map.
   */
  get codexClient(): CodexClient {
    return this.codex
  }

  // ── reader process ──

  /**
   * Everything the reader tells us. The child owns detection, the connection
   * and the raw reads; this owns what they mean. A reader crash therefore costs
   * one snapshot — Codex state, settings and the emitted values all live here
   * and survive the restart untouched.
   */
  private onReaderMessage(msg: ReaderToHost): void {
    switch (msg.type) {
      case 'spawned':
        this.readerPid = msg.pid
        break

      case 'process':
        this.detected = msg.detected
        if (msg.detected && msg.exePath) void this.loadGamePack(msg.exePath)
        this.cb.onProcess({
          detected: msg.detected,
          pid: msg.pid,
          bounds: msg.bounds,
          active: msg.active
        })
        break

      case 'connect':
        this.connectError = msg.error
        telemetry.capture('scry_connect', { ok: msg.ok })
        if (!msg.ok) {
          // We can see the game but cannot attach — usually a permissions or
          // anti-cheat interaction, and completely invisible to the user.
          telemetry.issue('scry_connect_failed', 'error', { scry_error: msg.error })
        } else {
          this.errorStreak = 0
          void this.codex.prime().catch((err) => {
            telemetry.issue('codex_prime_failed', 'warn', {}, err)
          })
        }
        break

      case 'gameVersion':
        this.gameVersion = msg.version
        this.cb.onRawSignal?.({ type: 'gameVersion', version: msg.version })
        this.fetchCardData(msg.version)
        break

      case 'capturePhase':
        this.cb.onCapturePhase?.(msg.phase,msg.value)
        break
      case 'snapshot':
        this.errorStreak = 0
        const privateDelta = msg.verifiedCoopReplay ?? msg.combatReplay
        if (privateDelta) this.publishCombatReplay(privateDelta, msg.multiplayerContext ?? null, msg.guestCheckpoint ?? null)
        // Pair the accumulated replay and matched save with this exact raw
        // reader message. The separate onCombatReplay callback can also fire
        // asynchronously when the save-file read completes, so its mutable
        // latest value is not a safe source for a raw poll's replay checkpoint.
        const replayState = this.replayAccumulator.current
        const replayCheckpoint: RawCombatReplayTap | null = replayState.status === 'inactive'
          ? null
          : { replay: replayState, save: this.currentRunSave,
            multiplayerContext: msg.multiplayerContext?.eventCount === replayState.eventCount &&
              msg.multiplayerContext.replayToken === replayState.replayToken ? msg.multiplayerContext : null,
            multiplayerReadStage: msg.multiplayerReadStage ?? null,
            verifiedCoopReplay: msg.verifiedCoopReplay ?? null,
            multiplayerSnapshotDetail: msg.multiplayerSnapshotDetail ?? null }
        // Before the poll* calls, exactly as the audit's A1 fix specifies: the
        // recorder sees the reads as read, not as the renderer's projection of
        // them, and it sees every poll rather than every change. Guarded so a
        // throw in the journal can never cost the overlay its snapshot.
        if (this.cb.onRaw) {
          const ctx: RawTapContext = {
            seq: ++this.pollSeq,
            detected: this.detected,
            errorStreak: this.errorStreak,
            gameVersion: this.gameVersion
          }
          telemetry.guard(
            'journal_raw_tap',
            () =>
              this.cb.onRaw?.(
                {
                  trialTimings:msg.trialTimings,
                  nGame: msg.nGame,
                  pile: msg.pile,
                  enemies: msg.enemies,
                  items: msg.items,
                  combatReplay: msg.combatReplay ?? null,
                  readFailures: msg.readFailures
                },
                ctx,
                replayCheckpoint
              ),
            undefined
          )
        }
        telemetry.guard('poll_ngame', () => this.pollNGame(msg.nGame), undefined)
        // The held payload is still useful for tracker rendering. Start every
        // poll unverified; captureDeckSnapshot marks it fresh only after the
        // actual current deck/relic evidence has been committed.
        this.recommendationContextFresh = false
        const identityFresh = !msg.readFailures?.nGame &&
          !!msg.nGame?.characterId?.trim() && msg.nGame.characterId === this.character
        telemetry.guard('poll_pile', () => this.pollPile(msg.pile, identityFresh && !msg.readFailures?.pile), undefined)
        telemetry.guard('poll_enemies', () => this.pollEnemies(msg.enemies), undefined)
        telemetry.guard(
          'poll_items',
          () => this.pollItems(msg.items, msg.hoverTips ?? null, !msg.readFailures?.items),
          undefined
        )
        break

      case 'readFailed':
        this.errorStreak = msg.errorStreak
        this.cb.onRawSignal?.({
          type: 'readFailed',
          errorStreak: msg.errorStreak,
          transient: msg.transient
        })
        if (msg.transient) {
          console.info(`[reader] transient memory read miss (${msg.fields.join(', ') || 'unknown fields'}); retrying on the next poll: ${msg.message}`)
        } else {
          console.warn(`[reader] partial memory read failed (${msg.fields.join(', ') || 'unknown fields'}): ${msg.message}`)
        }
        telemetry.issue(
          msg.transient ? 'poll_read_transient' : 'poll_read_failed',
          msg.transient ? 'warn' : 'error',
          {
            error_streak: msg.errorStreak,
            transient_total: msg.transientTotal,
            failed_fields: msg.fields,
            error_message: msg.message,
            error_stack: msg.stack
          }
        )
        break

      case 'processGone':
        this.publishCombatReplay({
          status: 'inactive',
          replayToken: null,
          version: null,
          gitCommit: null,
          modelIdHash: null,
          checkpointPresent: false,
          headerComplete: false,
        checkpointStartTime: null,
        checkpointActIndex: null,
        checkpointPlayerCount: null,
        checkpointHasPreFinishedRoom: null,
        runStartTime: null,
        choiceIds: null,
        nextActionId: null,
        nextChecksumId: null,
        nextHookId: null,
        rewardIds: null,
          eventCount: 0,
          eventsFrom: 0,
          events: [],
          deltaComplete: true,
          replayReset: true,
          checksumCount: 0,
          diag: null
        })
        this.handleProcessGone()
        break

      case 'error':
        telemetry.issue(`reader_${msg.scope}`, msg.transient ? 'warn' : 'error', {
          error_message: msg.message,
          error_stack: msg.stack
        })
        break

      case 'seatProbe':
        routeSeatProbe(process.env['SPECTRA_SEAT_PROBE'] === '1', msg.observation, recordLocalDiagnostic)
        break

      case 'mapProbe':
        // Opt-in raw map samples stay in the local Logs ring. Do not send them
        // through console (which also feeds the telemetry breadcrumb reporter).
        if (process.env['SPECTRA_MAP_PROBE'] === '1') {
          recordLocalDiagnostic(`[map-probe] ${JSON.stringify(msg.observation)}`)
        }
        break

      case 'log':
        // The child has no console of its own that anyone can see, so its
        // output is replayed here to reach the log ring and the Logs view.
        if (msg.level === 'error') console.error(`[reader] ${msg.text}`)
        else if (msg.level === 'warn') console.warn(`[reader] ${msg.text}`)
        else console.log(`[reader] ${msg.text}`)
        break

      case 'moduleStatus':
        this.moduleLoaded = msg.loaded
        if (!msg.loaded) {
          this.connectError = msg.error
          telemetry.issue('scry_module_load_failed', 'error', { reason: msg.error })
          console.warn(`[reader] native module did not load: ${msg.error}`)
        }
        break

      case 'ready':
        console.log(`[reader] ready (pid ${msg.pid})`)
        break
    }
  }

  private publishCombatReplay(delta: import('./readers').RawCombatReplay, mp: MultiplayerCheckpointContext | null = null, native: GuestNativeCheckpoint | null = null): void {
    const update = this.replayAccumulator.apply(delta)
    if (delta.status === 'inactive') {
      this.currentRunSave = null
      this.currentRunSaveToken = null
      this.currentRunSaveReadInFlightToken = null
      this.currentRunSaveNextAttemptAt = 0
    } else if (delta.status === 'recording') {
      if (this.currentRunSaveToken !== delta.replayToken) {
        this.currentRunSave = null
        this.currentRunSaveToken = delta.replayToken
        this.currentRunSaveReadInFlightToken = null
        this.currentRunSaveNextAttemptAt = 0
      }
      if (mp && (mp.saveOwner === 'guest' || (mp.saveOwner==='host' && native?.origin==='snapshot-checkpoint' && mp.source==='snapshot')) && native && native.replayToken === delta.replayToken &&
          native.eventCount === delta.eventCount && native.startTime === delta.checkpointStartTime &&
          native.json.length <= 16 * 1024 * 1024 && delta.modelIdHash !== null) {
        try {
          const plan = twoSeatCheckpoint(native.json, delta, mp.savedRoster, mp.localId, delta.modelIdHash)
          this.currentRunSave = {
            status:'matched',startTime:plan.start,actIndex:plan.act,playerCount:plan.roster.length,
            hasPreFinishedRoom:false,saveJson:plan.json,sizeBytes:Buffer.byteLength(plan.json),
            mtimeMs:null,diag:null,origin:native.origin??'native-checkpoint'
          }
        } catch { /* reject projection, no local file substitution or logging */ }
      }
      this.readCurrentRunSave(delta, mp)
    }
    if (update.changed || !this.replayStatePublished) {
      this.replayStatePublished = true
      // The local-only co-op evaluator consumes the exact prefix via the
      // private tap. Renderer has no need for teammates' raw NetIds or the
      // game's pointer token. Keep the public counts/header/status only.
      const published = (update.state.checkpointPlayerCount??0)>1
        ? {...update.state,events:[],replayToken:null} : update.state
      this.cb.emit({ key: 'sts2.combatReplay', value: published })
    }
    this.cb.onCombatReplay?.(update.state, this.currentRunSave)
  }

  private readCurrentRunSave(delta: import('./readers').RawCombatReplay, mp: MultiplayerCheckpointContext | null): void {
    const reader = this.currentRunSaveReader
    const token = delta.replayToken
    if (!reader || !token || !delta.headerComplete) return
    const multiplayer = delta.checkpointPlayerCount !== 1
    // A guest has no authoritative local multiplayer save in the pinned game.
    // Do not open the solo file or guess that an old host file is current.
    if (multiplayer && (delta.checkpointPlayerCount === null || delta.checkpointPlayerCount<2 ||
        delta.checkpointPlayerCount>4 || mp?.savedRoster.length!==delta.checkpointPlayerCount || mp.saveOwner !== 'host' ||
        mp.replayToken !== token || mp.eventCount !== delta.eventCount)) return
    if (this.currentRunSaveReadInFlightToken === token) return
    if (this.currentRunSave?.status === 'matched' || this.currentRunSave?.status === 'mismatch') return
    if (Date.now() < this.currentRunSaveNextAttemptAt) return
    if (
      !delta.checkpointPresent ||
      delta.checkpointStartTime === null ||
      delta.runStartTime === null ||
      delta.checkpointStartTime !== delta.runStartTime
    ) {
      this.currentRunSave = {
        status: 'invalid-start-time',
        startTime: delta.checkpointStartTime ?? 0,
        actIndex: null,
        playerCount: null,
        hasPreFinishedRoom: null,
        saveJson: null,
        sizeBytes: null,
        mtimeMs: null,
        diag: 'The live run timestamp does not match the replay checkpoint timestamp.'
      }
      return
    }

    const checkpointStartTime = delta.checkpointStartTime
    this.currentRunSaveReadInFlightToken = token
    this.currentRunSaveNextAttemptAt = Date.now() + 2_000

    const read = multiplayer && mp ? reader.readMultiplayer(checkpointStartTime, mp.savedRoster)
      : reader.read(checkpointStartTime)
    void read.then((result) => {
      if (!this.running || this.currentRunSaveToken !== token) return

      let verified = result
      if (result.status === 'matched') {
        const mismatches: string[] = []
        if (result.actIndex === null || result.actIndex !== delta.checkpointActIndex) {
          mismatches.push('act index')
        }
        if (result.playerCount === null || result.playerCount !== delta.checkpointPlayerCount) {
          mismatches.push('player count')
        }
        if (
          result.hasPreFinishedRoom === null ||
          result.hasPreFinishedRoom !== delta.checkpointHasPreFinishedRoom
        ) {
          mismatches.push('pre-finished room')
        }
        if (mismatches.length) {
          verified = {
            ...result,
            status: 'mismatch',
            saveJson: null,
            diag: 'The current run save does not match the in-memory MCR checkpoint: ' +
              mismatches.join(', ')
          }
        }
      }

      this.currentRunSave = verified
      if (verified.status === 'matched' || verified.status === 'mismatch') {
        this.currentRunSaveNextAttemptAt = Number.POSITIVE_INFINITY
      }
      this.cb.onCombatReplay?.(this.replayAccumulator.current, verified)
    }).catch((error) => {
      if (this.currentRunSaveToken === token) {
        this.currentRunSave = {
          status: 'unreadable',
          startTime: checkpointStartTime,
          actIndex: null,
          playerCount: null,
          hasPreFinishedRoom: null,
          saveJson: null,
          sizeBytes: null,
          mtimeMs: null,
          diag: multiplayer ? 'Multiplayer checkpoint read failed.' : error instanceof Error ? error.message : String(error)
        }
        this.currentRunSaveNextAttemptAt = Date.now() + 2_000
      }
    }).finally(() => {
      if (this.currentRunSaveReadInFlightToken === token) {
        this.currentRunSaveReadInFlightToken = null
      }
    })
  }

  private handleProcessGone(): void {
    telemetry.capture('scry_process_gone', { error_streak: this.errorStreak })
    this.cb.onRawSignal?.({ type: 'processGone', errorStreak: this.errorStreak })
    this.resetRunState()
    this.lastNGame = this.lastPile = this.lastEnemies = this.lastLayout = ''
    this.cb.emit({ key: 'sts2.nGameState', value: idleNGameState() })
    this.cb.emit({ key: 'sts2.pileState', value: { draw: [], hand: [], discard: [] } })
    this.cb.emit({
      key: 'sts2.enemiesState',
      value: { enemies: [], enemiesComplete: true, isCombatInProgress: false, currentSide: null }
    })
    this.cb.emit({ key: 'sts2.layoutState', value: { source: 'none', panels: [] } })
  }

  /**
   * Report, once per class per session, any room or overlay screen no reader
   * understands. The overlay shows nothing on such a screen, which looks
   * exactly like a bug from the player's side and is invisible from ours; the
   * class name is what turns "it doesn't detect this screen" into a fix.
   */
  private noteScreen(raw: RawNGameState): void {
    const { roomClass, overlayClass, overlayHandled } = raw.screen ?? {}
    const short = (c: string): string => c.slice(c.lastIndexOf('.') + 1)
    const report = (kind: 'room' | 'overlay', cls: string): void => {
      const key = `${kind}:${cls}`
      if (this.reportedScreens.has(key)) return
      this.reportedScreens.add(key)
      console.warn(`[reader] screen not recognized: ${kind} ${short(cls)} (${cls})`)
      this.dbg(`screen not recognized: ${kind} ${cls}`)
      telemetry.issue('screen_unrecognized', 'info', {
        kind,
        class_name: short(cls),
        game_version: this.gameVersion
      })
    }
    if (raw.roomType === 'other' && roomClass) report('room', roomClass)
    if (overlayClass && overlayHandled === false) report('overlay', overlayClass)
  }

  private pollNGame(raw: RawNGameState | null): void {
    if (raw) this.noteScreen(raw)
    const value: Sts2NGameState = raw
      ? {
          room: raw.roomType ? { type: raw.roomType } : null,
          isPeekButtonVisible: false,
          isPeeking: false,
          capstoneScreen: raw.capstoneScreen,
          isSubMenuOpen: raw.isSubMenuOpen,
          isMapOpen: raw.isMapOpen,
          isTraveling: raw.isTraveling,
          isPreviewContainerOpen: false,
          isInspectCardScreenOpen: raw.isInspectCardScreenOpen,
          isInspectRelicScreenOpen: raw.isInspectRelicScreenOpen,
          isGameOver: raw.isGameOver,
          currentActIndex: raw.currentActIndex,
          playerCount: raw.playerCount,
          localPlayer: raw.characterId ? { characterId: raw.characterId } : null
        }
      : idleNGameState()
    // A count change is either a multiplayer session starting/ending or the
    // read going unavailable, and the two are worth telling apart in a log from
    // a live game — Q3 (does `_players` enumerate remote players at all?) is
    // still open, and this line is how the answer arrives.
    if (value.playerCount !== this.lastPlayerCount) {
      this.dbg(`players: ${this.lastPlayerCount ?? '?'} → ${value.playerCount ?? '?'}`)
      this.lastPlayerCount = value.playerCount
    }
    // Detect a real character change (a new run) and reset run-scoped state so
    // the first reward isn't scored against the previous run's deck. Ignore the
    // transient '' the game reports on menus/transitions (don't reset or clobber).
    const newChar = value.localPlayer?.characterId ?? ''
    if (newChar) {
      if (this.character && newChar !== this.character) this.resetRunState()
      this.character = newChar
    }

    const roomType = value.room?.type ?? null
    if (roomType !== this.lastRoomType) {
      this.dbg(
        `room: ${this.lastRoomType ?? 'none'} → ${roomType ?? 'none'} ` +
          `(char=${this.character || '?'}, act=${value.currentActIndex})`
      )
      this.lastRoomType = roomType
    }
    const obscured =
      value.capstoneScreen ||
      value.isSubMenuOpen ||
      value.isMapOpen ||
      value.isTraveling ||
      value.isInspectCardScreenOpen ||
      value.isInspectRelicScreenOpen ||
      value.isGameOver
    if (obscured !== this.lastObscured) {
      const flags = [
        value.capstoneScreen && 'capstone',
        value.isSubMenuOpen && 'subMenu',
        value.isMapOpen && 'map',
        value.isTraveling && 'traveling',
        value.isInspectCardScreenOpen && 'inspectCard',
        value.isInspectRelicScreenOpen && 'inspectRelic',
        value.isGameOver && 'gameOver'
      ].filter(Boolean)
      this.dbg(`obscured: ${obscured ? `ON [${flags.join(',')}]` : 'OFF — overlays visible'}`)
      this.lastObscured = obscured
    }

    const json = JSON.stringify(value)
    if (json !== this.lastNGame) {
      this.lastNGame = json
      this.cb.emit({ key: 'sts2.nGameState', value })
    }
  }

  private pollPile(raw: RawPileState | null, fresh: boolean): void {
    const value: Sts2PileState = raw
      ? this.toPileState(raw, fresh)
      : {
          draw: [],
          hand: [],
          discard: [],
          play: [],
          exhaust: [],
          drawCount: null,
          handCount: null,
          discardCount: null,
          exhaustCount: null,
          relics: null,
          relicInstances: null,
          relicInstancesComplete: false,
          potionSlots: null,
          potionSlotsComplete: false,
          availability: {
            counts: { draw: false, play: false, hand: false, discard: false, exhaust: false },
            compositions: { draw: false, play: false, hand: false, discard: false, exhaust: false },
            relics: false
          }
        }
    const json = JSON.stringify(value)
    if (json !== this.lastPile) {
      this.lastPile = json
      this.cb.emit({ key: 'sts2.pileState', value })
    }
  }

  private pollEnemies(raw: RawEnemiesState | null): void {
    const value: Sts2EnemiesState = raw
      ? {
          enemies: raw.enemies.map((enemy) => ({
            id: enemy.id,
            modelId: enemy.modelId,
            nextMoveId: enemy.nextMoveId,
            name: enemy.name,
            currentHp: enemy.currentHp,
            maxHp: enemy.maxHp,
            block: enemy.block,
            powers: enemy.powers,
            powersComplete: enemy.powersComplete,
            intents: enemy.intents,
            intentsComplete: enemy.intentsComplete
          })),
          player: raw.player,
          enemiesComplete: raw.enemiesComplete,
          isCombatInProgress: raw.isCombatInProgress,
          currentSide: raw.currentSide,
          roundNumber: raw.roundNumber
        }
      : { enemies: [], player: null, isCombatInProgress: false, currentSide: 1 }
    if (value.isCombatInProgress !== this.lastCombatInProgress) {
      this.dbg(
        `combat ${value.isCombatInProgress === true ? 'START' : value.isCombatInProgress === false ? 'END' : 'UNKNOWN'} ` +
          `(enemies=${value.enemies.length}, side=${value.currentSide})`
      )
      // The cycled-address set is per-combat: freed godot addresses get reused for
      // new temporaries next fight, so a stale entry would mis-flag them. Reset it
      // when a combat ends.
      if (value.isCombatInProgress === false) this.cycledCardAddrs.clear()
      this.lastCombatInProgress = value.isCombatInProgress
    }
    const json = JSON.stringify(value)
    if (json !== this.lastEnemies) {
      this.lastEnemies = json
      this.cb.emit({ key: 'sts2.enemiesState', value })
    }
  }

  private currentWatchlist(): NonNullable<Sts2LayoutState['watchlist']> {
    this.syncCodexIdentity()
    if (!this.recommendationContextFresh) return { items: [], pending: false }
    const key = this.watchlistKey()
    const matchingCache = this.watchlistCacheHash === key
    const retrying = this.watchlistRetryKey === key
    return {
      items: matchingCache ? this.watchlistCache : [],
      pending: (this.watchlistInFlight && this.watchlistRequestedHash === key) ||
        (!matchingCache && !retrying && this.deckSnapshotComplete &&
          !!(this.deckSnapshot.length || this.relicSnapshot.length)),
      ...(retrying ? { retrying: true } : {})
    }
  }

  private pollItems(raw: RawVisibleItems | null, tips: RawHoverTips | null, fresh: boolean): void {
    // Successful null (screen gone) and held geometry both break offer continuity.
    if (!raw || !fresh) this.resetOfferStability()
    const value: Sts2LayoutState = raw
      ? this.toLayoutState(raw, fresh)
      : {
          source: 'none',
          panels: [],
          watchlist: this.currentWatchlist()
        }
    // Carried through untouched, and only when a panel could actually be shown:
    // it is the renderer that decides where a panel goes, and this is the only
    // thing it was missing to keep out from under the game's own tooltip.
    if (raw && tips && (tips.text.length > 0 || tips.card.length > 0)) {
      value.gameTips = { text: tips.text, card: tips.card }
    }
    const json = JSON.stringify(value)
    if (json !== this.lastLayout) {
      this.lastLayout = json
      if (value.source !== 'none') {
        const resolved = value.panels.filter((p) => p.known !== false).length
        const hovered = value.panels.filter((p) => p.isHovered).length
        this.dbg(
          `layout ${value.source}: ${value.panels.length} panels, ${resolved} resolved, ` +
            `${value.panels.length - resolved} no-data, ${hovered} hovered`
        )
        const hp = value.panels.find((p) => p.isHovered)
        if (hp) {
          this.dbg(
            `  hovered "${hp.header}" known=${hp.known} ` +
              `x=${hp.x?.toFixed(3)} y=${hp.y?.toFixed(3)} w=${hp.w?.toFixed(3)} h=${hp.h?.toFixed(3)}`
          )
          // The one line that says whether the game's tooltip was visible to us
          // at the moment we placed the panel. Three outcomes, never conflated:
          // the read broke (and where), the read worked and the game had
          // nothing up, or here is what we avoided. The first two used to print
          // the same "none read", which made a working reader on a quiet screen
          // indistinguishable from one that never found the game's dictionary.
          const g = value.gameTips
          if (g) {
            this.dbg(
              `  gameTips: ${g.text.length} text, ${g.card.length} card` +
                (g.text[0]
                  ? ` · first text @ ${g.text[0].x.toFixed(3)},${g.text[0].y.toFixed(3)} ` +
                    `${g.text[0].w.toFixed(3)}x${g.text[0].h.toFixed(3)}`
                  : '')
            )
          } else if (!tips) {
            this.dbg('  gameTips: NO READ — reader sent no hoverTips field at all')
          } else if (tips.diag) {
            this.dbg(`  gameTips: READ FAILED at ${tips.diag}`)
          } else if (tips.partial) {
            // Not a failure and not an answer: the dictionary was mid-mutation,
            // so this poll saw nothing and knows it. The panel keeps the
            // position it already holds rather than acting on the absence.
            this.dbg('  gameTips: partial — torn read, holding the last placement')
          } else {
            this.dbg(
              `  gameTips: empty — read OK, game is showing no tips ` +
                `(version=${tips.version ?? '?'})`
            )
          }
        }
      }
      this.cb.emit({ key: 'sts2.layoutState', value })
    }
  }

  private dbg(msg: string): void {
    if (process.env['SPECTRA_DEBUG']) console.log(`[codex-provider] ${msg}`)
  }

  /**
   * Build the overlay panels for the currently-offered items. Real ids + positions
   * come from memory; the stat rows now come from the primed Spire Codex snapshot
   * (global context stats) enriched, when available, with deck-conditioned advice
   * from a prior draft-advice call cached under this offer's key. Unknown ids
   * degrade to a "no data" panel — never a fabricated card (the API prettifies
   * unknown ids into plausible names, so we gate every id on the vocabulary).
   */
  private toLayoutState(raw: RawVisibleItems, fresh = true): Sts2LayoutState {
    this.syncCodexIdentity()
    // Only additive card offers receive run-conditioned scores.
    const offerIds = raw.items
      .filter((i) => i.kind === 'card' && i.id)
      .map((i) => i.id as string)
    const completeReward = raw.source !== 'cardReward' || (
      raw.rewardCardCount === offerIds.length &&
      raw.items.filter(item => item.kind === 'card').every(item =>
        !!item.id?.trim() && hasVisibleCardBounds({ x: item.cx, y: item.cy, w: item.w, h: item.h })))
    // Hold panel geometry for transient read failures; don't promote it into
    // actionable evidence or count it as another stable offer poll.
    let offerKey = ''
    if (fresh && completeReward && this.recommendationContextFresh) {
      offerKey = this.ensureAdvise(raw.source, offerIds)
    } else {
      this.resetOfferStability()
    }
    const advice = offerKey && this.offerKeyStreak >= OFFER_STABLE_POLLS
      ? this.adviceCache.get(offerKey) : undefined

    // Skip uses exactly the settled evidence shown on the current offers.
    // Do not turn a partial reward read into a complete offer. Stable IDs alone
    // cannot distinguish an ongoing card animation from a genuinely smaller offer.
    // Ratings and historical frequency are not inverse Skip utility.
    const skipOfferIds = raw.source === 'cardReward' ? offerIds : []
    const skipKey =
      skipOfferIds.length >= 2 &&
      completeReward &&
      this.deckSnapshotComplete &&
      !!offerKey &&
      this.offerKeyStreak >= OFFER_STABLE_POLLS
        ? `${this.runScoreEpoch}|${this.codex.cacheIdentity()}|${this.character}|${this.deckHash}|${this.relicHash}|${[...skipOfferIds].sort().join(',')}`
        : ''
    if (skipKey && advice) this.requestSkipRecommendation(skipKey, skipOfferIds, advice ?? null)
    const skipRecommendation = skipKey && advice && this.skipRecommendationResultFor === skipKey &&
      this.skipRecommendationEvidence === advice
      ? this.skipRecommendationCache
      : null
    const skipRecommendationPending = !!skipKey && (this.skipRecommendationInFlight === skipKey || (!advice && !this.adviceNoData.has(offerKey)))
    // Deck advice is expected (additive offer, key assigned) but hasn't arrived and
    // isn't known-empty → the renderer shows an animated placeholder meanwhile.
    const advicePending = !!offerKey && !advice && !this.adviceNoData.has(offerKey)

    // Per-item tracing for everything that is NOT a card. Cards have always
    // worked and would drown the signal; relics, potions and choices are the
    // ones reported as permanently "no Codex data", and the only way to tell a
    // reader that never produced the item from an id the snapshot rejects is to
    // print the raw id and the lookup result side by side. Deduped per id per
    // screen so parking the cursor on one relic doesn't spam the stream.
    if (raw.source !== this.itemLogSource) {
      this.itemLogSource = raw.source
      this.itemLogSeen.clear()
      // The composition line answers the question the per-item lines cannot:
      // whether the reader produced any non-card items on this screen at all.
      // "0 relic" on a shop screen is a reader bug; "3 relic" with three
      // known=false lines below it is a vocabulary bug. Opposite fixes.
      const counts: Record<string, number> = {}
      for (const i of raw.items) counts[i.kind] = (counts[i.kind] ?? 0) + 1
      const missingId = raw.items.filter((i) => !i.id).length
      this.dbg(
        `screen ${raw.source}: ${raw.items.length} items (` +
          (['card', 'relic', 'potion', 'choice'] as const)
            .map((k) => `${counts[k] ?? 0} ${k}`)
            .join(', ') +
          `)${missingId ? ` · ${missingId} with NULL id (dropped)` : ''}`
      )
    }

    const isSmithingSurface = raw.source === 'grid' && this.lastRoomType === 'restSite'
    if (isSmithingSurface && fresh && this.recommendationContextFresh) this.requestSmithingMetrics(this.character)

    const panels: Sts2StatPanel[] = []
    for (const item of raw.items) {
      if (!item.id) continue
      const remainingGold =
        raw.source === 'merchant' && raw.gold != null && item.cost != null
          ? raw.gold - item.cost
          : null
      const ctx = this.codex.contextStats(item, raw.source, this.lastRoomType ?? '', this.character)
      const header = this.codex.displayChoiceName(raw.source, item.id, item.contextId) ?? this.codex.displayName(item.id) ?? this.nameMap[item.id] ?? prettifyId(item.id)

      if (item.kind !== 'card') {
        const dedupe = `${item.kind}|${item.id}`
        if (!this.itemLogSeen.has(dedupe)) {
          this.itemLogSeen.add(dedupe)
          this.dbg(
            `item ${raw.source} ${item.kind} id="${item.id}" ` +
              `known=${ctx ? ctx.known : 'null(no snapshot)'} ` +
              `table=${ctx?.matched ?? 'none'} rows=${ctx?.rows.length ?? 0} ` +
              `header="${header}" hovered=${item.isHovered}`
          )
        }
      }

      const additiveCard = item.kind === 'card' && ['cardReward', 'chooseACard', 'merchant'].includes(raw.source)
      const evidence = additiveCard ? this.codex.cardRecommendation(item.id, advice?.[item.id]) : null

      if (!ctx || !ctx.known) {
        // Keep missing metrics explicit; any score uses only current-offer evidence.
        const panel: Sts2StatPanel = {
          id: item.id,
          x: item.cx,
          y: item.cy,
          w: item.w,
          h: item.h,
          isHovered: item.isHovered,
          header,
          rows: ctx?.rows ?? [],
          isCard: item.kind === 'card',
          badge: ctx?.badge ?? null,
          remainingGold,
          score: ctx?.score ?? null,
          known: false
        }
        if (evidence) applyCardRecommendation(panel, evidence, advice?.[item.id]?.pair?.reasons)
        panels.push(panel)
        continue
      }

      const panel: Sts2StatPanel = {
        id: item.id,
        x: item.cx,
        y: item.cy,
        w: item.w,
        h: item.h,
        isHovered: item.isHovered,
        header,
        rows: ctx.rows,
        isCard: item.kind === 'card',
        badge: ctx.badge,
        remainingGold,
        tier: ctx.tier,
        score: ctx.score,
        confidence: ctx.confidence,
        known: true,
        trap: ctx.trap,
        // Only card offers get deck-conditioned advice; relics/potions never do.
        deckAdvicePending: advicePending && item.kind === 'card'
      }
      if (evidence) applyCardRecommendation(panel, evidence, advice?.[item.id]?.pair?.reasons)
      panels.push(panel)
    }
    return {
      source: raw.source,
      panels,
      shopGold: raw.source === 'merchant' ? raw.gold ?? null : null,
      watchlist: this.currentWatchlist(),
      ...(raw.source === 'cardReward' ? {
        skipRecommendation,
        skipRecommendationPending
      } : {}),
      ...(isSmithingSurface ? {
        smithing: {
          items: fresh && this.recommendationContextFresh ? this.codex.smithingRecommendations(this.character, this.upgradeableDeckSnapshot, 8) : [],
          pending: fresh && this.recommendationContextFresh && (this.smithingPending || this.smithingRequestedFor === this.character),
          characterSpecific: this.codex.hasCharacterSmithingMetrics(this.character)
        }
      } : {})
    }
  }

  private requestSkipRecommendation(
    key: string,
    offered: string[],
    runAdvice: Record<string, RunCardAdvice> | null
  ): void {
    if (!this.recommendationContextFresh || !this.deckSnapshotComplete || !this.character || this.skipRecommendationInFlight === key) return

    const identity = this.codex.cacheIdentity()
    const hasEvidence = runAdvice !== null
    const hasResult = this.skipRecommendationResultFor === key && this.skipRecommendationCache !== null
    const resultAlreadyUsesEvidence = this.skipRecommendationResultFor === key &&
      this.skipRecommendationEvidence === runAdvice
    // One settled batch contains all available pair/coach evidence.
    if (hasResult && (!hasEvidence || resultAlreadyUsesEvidence)) return
    if (
      this.skipRecommendationRequestedFor === key &&
      (!hasEvidence || resultAlreadyUsesEvidence)
    ) return
    // Do not retry the same unavailable settled evidence on every reader poll.
    if (
      Date.now() < this.skipRecommendationRetryAt &&
      (!hasEvidence || resultAlreadyUsesEvidence)
    ) return

    this.skipRecommendationRequestedFor = key
    this.skipRecommendationInFlight = key
    const character = this.character
    const deck = [...this.deckSnapshot]
    const relics = [...this.relicSnapshot]
    void this.codex.skipRecommendation(character, deck, relics, offered, runAdvice).then((result) => {
      if (this.skipRecommendationInFlight !== key || identity !== this.codex.cacheIdentity()) return
      this.skipRecommendationInFlight = ''
      this.skipRecommendationResultFor = key
      this.skipRecommendationCache = result
      this.skipRecommendationEvidence = runAdvice
      this.skipRecommendationRequestedFor = result ? key : ''
      this.skipRecommendationRetryAt = result ? 0 : Date.now() + 15_000
      this.lastLayout = ''
      if (result) {
        this.dbg(
          `skip advice: ${result.decision} (no independent Skip utility), ` +
          `best offer=${result.bestCardName} ${result.bestCardScore}, ` +
          `nearest archetype WR=${result.runWinRate == null ? '—' : `${result.runWinRate.toFixed(1)}%`} ` +
          `(evidence=${hasEvidence ? 'yes' : 'pending'})`
        )
      } else {
        this.dbg(
          `skip advice unavailable for the current card reward ` +
          `(deck=${deck.length}, relics=${relics.length}, evidence=${hasEvidence ? 'ready' : 'pending'})`
        )
      }
    }).catch((err) => {
      if (this.skipRecommendationInFlight !== key || identity !== this.codex.cacheIdentity()) return
      this.skipRecommendationInFlight = ''
      this.skipRecommendationResultFor = key
      this.skipRecommendationCache = null
      this.skipRecommendationEvidence = runAdvice
      this.skipRecommendationRequestedFor = ''
      this.skipRecommendationRetryAt = Date.now() + 15_000
      this.lastLayout = ''
      console.warn('[codex-provider] skip recommendation failed', err)
      telemetry.issue('skip_recommendation_failed', 'warn', { character }, err)
    })
  }
  private requestSmithingMetrics(character: string): void {
    const key = character.trim().toUpperCase()
    if (!key || this.smithingReadyFor === key || this.smithingRequestedFor === key || Date.now() < this.smithingRetryAt) return
    const epoch = this.runScoreEpoch
    const identity = this.codex.cacheIdentity()
    this.smithingRequestedFor = key
    this.smithingPending = true
    void this.codex.loadSmithingMetrics(key).then((loaded) => {
      if (this.smithingRequestedFor !== key || epoch !== this.runScoreEpoch || identity !== this.codex.cacheIdentity()) return
      this.smithingRequestedFor = ''
      this.smithingPending = false
      if (loaded) {
        this.smithingReadyFor = key
        this.smithingRetryAt = 0
      } else {
        this.smithingRetryAt = Date.now() + 60_000
      }
      this.lastLayout = ''
    }).catch((err) => {
      if (this.smithingRequestedFor !== key || epoch !== this.runScoreEpoch || identity !== this.codex.cacheIdentity()) return
      this.smithingRequestedFor = ''
      this.smithingPending = false
      this.smithingRetryAt = Date.now() + 60_000
      telemetry.issue('smithing_metrics_load_failed', 'warn', { character: key }, err)
      this.lastLayout = ''
    })
  }

  private resetOfferStability(): void {
    this.lastOfferKey = ''
    this.offerKeyStreak = 0
  }

  /**
   * Fire a deck-conditioned draft-advice call for a *stable* card offer, at most
   * once per offer key. Returns the offer key (so the caller can read the cache)
   * or '' when there's nothing to score. The result lands asynchronously; on
   * arrival we clear the layout cache so the next poll re-emits enriched panels.
   */
  private ensureAdvise(source: string, offerIds: string[]): string {
    this.syncCodexIdentity()
    // Deck-conditioned advice only for genuinely ADDITIVE surfaces — reward,
    // choose-a-card, and shop card stock — so the "for your deck" grade means
    // "adding this". Grid screens (removal / transform / upgrade) and ancient
    // choices are NOT additive and fall back to global context stats. offerIds are
    // already filtered to card ids upstream, so shop relics/potions are excluded.
    const additive = source === 'cardReward' || source === 'chooseACard' || source === 'merchant'
    // Name the reason advice was skipped. Without this, "no For-your-deck row"
    // is indistinguishable from "advice said nothing" — and the four causes
    // (wrong surface, too few offers, advisor cold, no deck seen yet) need
    // completely different fixes. Reported once per distinct reason per offer.
    const skip = !additive
      ? `source:${source}`
      : offerIds.length < 1
        ? `offers:${offerIds.length}`
        : !this.codex.isReady()
          ? `advisor:${this.codex.status().state}`
          : !this.recommendationContextFresh
            ? 'deck:unverified'
            : this.deckSnapshot.length === 0 && this.relicSnapshot.length === 0
              ? 'deck:empty'
              : null
    if (skip && skip !== this.lastAdviceSkip) {
      this.lastAdviceSkip = skip
      this.dbg(`deck advice skipped (${skip})`)
      telemetry.capture('deck_advice_skipped', { reason: skip, source, offers: offerIds.length })
    }
    if (!skip) this.lastAdviceSkip = ''
    if (!additive || offerIds.length < 1 || !this.codex.isReady() || !this.deckSnapshotComplete || !this.recommendationContextFresh || skip === 'deck:empty') {
      this.resetOfferStability()
      return ''
    }
    // The local aggregate generation invalidates advice after a replacement.
    const identity = this.codex.cacheIdentity()
    const key = `${this.runScoreEpoch}|${identity}|${this.character}|${this.deckHash}|${this.relicHash}|${[...offerIds].sort().join(',')}`

    // Debounce: require the same offer set on OFFER_STABLE_POLLS consecutive reads
    // before spending an API call (memory can flicker mid-transition).
    // Reuse equivalent advice across surfaces, but never their poll history.
    const stabilityKey = `${source}|${key}`
    if (stabilityKey === this.lastOfferKey) this.offerKeyStreak++
    else {
      this.lastOfferKey = stabilityKey
      this.offerKeyStreak = 1
    }

    if (this.adviceCache.has(key) || this.adviceInFlight.has(key)) return key
    if (this.offerKeyStreak < OFFER_STABLE_POLLS) return key
    // Negative-result backoff: a failed advise doesn't cache, so without this the
    // same parked offer would re-POST every poll (~150ms) against the 15/min limit.
    const backoffUntil = this.adviceBackoff.get(key)
    if (backoffUntil && Date.now() < backoffUntil) return key

    this.adviceInFlight.add(key)
    const epoch = this.runScoreEpoch
    this.dbg(
      `firing draft-advice: char=${this.character || '?'} deck=${this.deckSnapshot.length} cards, ` +
        `relics=${this.relicSnapshot.length}, offer=[${offerIds.join(', ')}]`
    )
    void this.codex
      .adviseForRun(this.character, [...this.deckSnapshot], [...this.relicSnapshot], offerIds)
      .then((res) => {
        if (epoch !== this.runScoreEpoch || identity !== this.codex.cacheIdentity()) return
        this.adviceInFlight.delete(key)
        if (res) {
          this.adviceBackoff.delete(key)
          this.adviceNoData.delete(key)
          this.adviceCache.set(key, res)
          // Bound memory: evict the oldest entry once the cache grows large.
          if (this.adviceCache.size > 200) {
            const oldest = this.adviceCache.keys().next().value
            if (oldest !== undefined) this.adviceCache.delete(oldest)
          }
          this.dbg(`draft-advice cached for offer [${offerIds.join(', ')}] — re-emitting layout`)
          // Force the next poll to re-emit with the deck-conditioned rows merged in.
          this.lastLayout = ''
        } else {
          // Definitive no-data: stop the loading placeholder and back off retries.
          this.adviceNoData.add(key)
          this.adviceBackoff.set(key, Date.now() + 15_000)
          this.lastLayout = '' // re-emit so the placeholder clears to global stats
          this.dbg(`draft-advice returned no data for [${offerIds.join(', ')}] — backing off`)
        }
      })
      .catch((err) => {
        if (epoch !== this.runScoreEpoch || identity !== this.codex.cacheIdentity()) return
        this.adviceInFlight.delete(key)
        this.adviceBackoff.set(key, Date.now() + 15_000)
        console.warn('[codex-provider] advise handler failed', err)
        telemetry.issue('draft_advice_failed', 'warn', {}, err)
      })
    return key
  }

  private toPileState(raw: RawPileState, fresh: boolean): Sts2PileState {
    for (const c of raw.draw) this.cycledCardAddrs.add(String(c.baseAddress))
    for (const c of raw.discard) this.cycledCardAddrs.add(String(c.baseAddress))
    const conv = (cards: RawCard[]): Sts2Card[] =>
      cards.map((c) => ({
        instanceId: c.instanceId,
        id: c.id,
        upgradeLevel: c.upgradeLevel,
        enchantment: c.enchantment,
        affliction: c.affliction,
        isPermanent: c.isPermanent,
        hasBeenCycled: this.cycledCardAddrs.has(String(c.baseAddress)),
        cost: c.cost,
        costIsHookComplete: false,
        defaultCost: c.defaultCost,
        costsX: c.costsX
      }))
    if (fresh) this.captureDeckSnapshot(raw)
    this.noteUnknownCards(raw)
    return {
      draw: conv(raw.draw),
      hand: conv(raw.hand),
      discard: conv(raw.discard),
      play: conv(raw.play),
      exhaust: conv(raw.exhaust),
      drawCount: raw.drawCount,
      playCount: raw.playCount,
      handCount: raw.handCount,
      discardCount: raw.discardCount,
      exhaustCount: raw.exhaustCount,
      relics: raw.relics,
      relicInstances: raw.relicInstances,
      relicInstancesComplete: raw.relicInstancesComplete,
      potionSlots: raw.potionSlots,
      potionSlotsComplete: raw.potionSlotsComplete,
      availability: raw.availability
    }
  }

  private hasCompleteOwnedDeck(raw: RawPileState): boolean {
    return raw.deckPartial === false && raw.deckSize !== null &&
      Number.isSafeInteger(raw.deckSize) && raw.deckSize >= 0 &&
      raw.deck.length === raw.deckSize && raw.deck.every(card => !!card.id?.trim())
  }

  private hasCompleteRelicIds(raw: RawPileState): boolean {
    return raw.availability?.relics === true && raw.relics !== null &&
      raw.relics.every(id => !!id?.trim())
  }

  /** Keep the last authoritative owned deck separate from current evidence.
   * Combat piles can warm the display before an owned deck is available, but
   * can't authorize run-conditioned recommendations. Genuine empty is valid. */
  private captureDeckSnapshot(raw: RawPileState): void {
    this.syncCodexIdentity()
    // Prefer the player's actual deck: it is readable outside combat, which is
    // precisely when card offers appear. The combat piles remain a fallback for
    // builds or states where the deck itself cannot be read, since a
    // near-complete deck beats none.
    // The isPermanent filter exists to strip combat-generated temporaries
    // (Shivs, statuses) out of the PILES. Everything in the owned deck is owned
    // by definition, and its cards carry no _deckVersion — so applying the
    // filter there discarded every card and left advice with an empty deck.
    const fromOwned = this.hasCompleteOwnedDeck(raw)
    const source = fromOwned ? raw.deck : [...raw.draw, ...raw.hand, ...raw.discard, ...raw.exhaust]
    // Report over telemetry rather than the console: stdout from the reader is
    // block-buffered through the host, so a console line can sit unwritten for
    // minutes — useless for diagnosing a live screen.
    const shape = `${raw.deck.length}|${raw.draw.length + raw.hand.length + raw.discard.length + raw.exhaust.length}`
    if (shape !== this.lastDeckShape) {
      this.lastDeckShape = shape
      telemetry.capture('deck_read', {
        owned_deck: raw.deck.length,
        combat_piles: raw.draw.length + raw.hand.length + raw.discard.length + raw.exhaust.length,
        using: raw.deck.length ? 'owned' : 'piles'
      })
    }
    // Smith suggestions need the actual unupgraded cards, not inferred IDs from
    // combat piles. Only replace this snapshot when the owned deck read is complete.
    if (fromOwned) {
      this.upgradeableDeckSnapshot = [...new Set(
        raw.deck.filter((card) => card.id && card.upgradeLevel === 0).map((card) => card.id.toUpperCase())
      )]
    }

    const ids: string[] = []
    for (const c of source) {
      if (c.id && (fromOwned || c.isPermanent)) ids.push(c.id)
    }
    const contextHash = source.filter(c => c.id && (fromOwned || c.isPermanent)).map(c => `${c.id}:${c.upgradeLevel}:${c.enchantment ?? ''}:${c.enchantmentAmount ?? ''}`).sort().join(',')
    if (fromOwned) {
      // A successful empty deck is still authoritative and clears a previous run snapshot.
      this.deckSnapshot = ids
      this.deckHash = contextHash
      this.deckSnapshotComplete = true
    } else if (!this.deckSnapshotComplete && ids.length) {
      // Combat piles are a useful warm-up fallback, but can omit cards in play.
      // Never let them replace a complete owned-deck snapshot.
      this.deckSnapshot = ids
      this.deckHash = contextHash
    }
    const relicsComplete = this.hasCompleteRelicIds(raw)
    if (relicsComplete && raw.relics !== null) {
      this.relicSnapshot = [...new Set(raw.relics)]
      this.relicHash = [...this.relicSnapshot].sort().join(',')
    }
    this.recommendationContextFresh = fromOwned && relicsComplete
    if (!this.deckSnapshot.length && !this.relicSnapshot.length) return
    const candidateIds = this.watchlistCandidateIds()
    const watchlistKey = this.watchlistKey(candidateIds)
    if (this.recommendationContextFresh && this.deckSnapshotComplete && !this.watchlistInFlight && this.codex.isReady()) {
      // Only a successful result (including a genuine empty list) settles the
      // current key. Partial evidence stays visible during a bounded retry.
      const retrying = this.watchlistRetryKey === watchlistKey
      const needsRequest = this.watchlistCacheHash !== watchlistKey || retrying
      if (needsRequest && (!retrying || (Date.now() >= this.watchlistRetryAt && !this.codex.watchlistCooling()))) {
        if (!retrying) this.clearWatchlistRetry()
        this.watchlistRequestedHash = watchlistKey
        this.watchlistInFlight = true
        if (this.watchlistCacheHash !== watchlistKey) {
          this.watchlistCache = []
          this.watchlistCacheHash = ''
        }
        const requestedHash = watchlistKey
        const character = this.character
        const settle = (result: WatchlistResult | null): void => {
          if (requestedHash !== this.watchlistRequestedHash) return
          this.watchlistInFlight = false
          this.watchlistRequestedHash = ''
          this.lastLayout = ''
          // Old context/result must not suppress or overwrite a newer request.
          if (requestedHash !== this.watchlistKey()) return
          if (result) {
            this.watchlistCache = result.items
            this.watchlistCacheHash = requestedHash
          }
          if (!result || result.retryable) {
            this.watchlistRetryKey = requestedHash
            this.watchlistFailures++
            const delay = Math.min(WATCHLIST_RETRY_MAX_MS,
              WATCHLIST_RETRY_BASE_MS * 2 ** Math.min(this.watchlistFailures - 1, 3))
            this.watchlistRetryAt = Date.now() + delay
            this.dbg(`watchlist incomplete; retaining available evidence and retrying in ${delay / 1000}s`)
          } else {
            this.clearWatchlistRetry()
            this.dbg(`deck + relic watchlist updated: ${this.watchlistCache.length} draftable cards`)
          }
        }
        void this.codex.watchlist(character, [...this.deckSnapshot], [...this.relicSnapshot], 20, candidateIds)
          .then(settle).catch((err) => {
            console.warn('[codex-provider] watchlist failed', err)
            settle(null)
          })
      }
    }
    if (this.deckHash !== this.lastLoggedDeckHash) {
      this.lastLoggedDeckHash = this.deckHash
      this.dbg(`deck snapshot: ${ids.length} cards (draw+hand+discard+exhaust, owned only)`)
    }
  }

  private clearWatchlistRetry(): void {
    this.watchlistRetryKey = ''
    this.watchlistRetryAt = 0
    this.watchlistFailures = 0
  }

  /** All currently draftable cards for this character. Colorless cards are intentionally excluded. */
  private watchlistCandidateIds(): string[] {
    if (!this.cardDataBase || !this.character) return []
    const color = this.character.toLowerCase().replace(/^the_/, '')
    const excludedRarities = new Set(['basic', 'event', 'status', 'quest', 'curse', 'ancient', 'token'])
    const excludedTypes = new Set(['status', 'quest', 'curse'])
    return Object.entries(this.cardDataBase)
      .filter(([, info]) => {
        const cardColor = info.color?.toLowerCase()
        const rarity = info.rarity?.toLowerCase()
        const type = info.type?.toLowerCase()
        return (
          cardColor === color &&
          !excludedRarities.has(rarity) &&
          !excludedTypes.has(type)
        )
      })
      .map(([id]) => id.toUpperCase())
      .sort()
  }

  private watchlistKey(candidateIds = this.watchlistCandidateIds()): string {
    return `${this.runScoreEpoch}|${this.codex.cacheIdentity()}|${this.character}|${this.deckHash}|${this.relicHash}|${candidateIds.join(',')}`
  }

  /** Invalidate dependent evidence without losing the real owned deck. */
  private syncCodexIdentity(): void {
    const identity = this.codex.cacheIdentity()
    if (this.lastCodexIdentity === identity) return
    const hadIdentity = this.lastCodexIdentity !== null
    this.lastCodexIdentity = identity
    if (hadIdentity) {
      this.resetRecommendationEvidence()
      this.lastLayout = ''
    }
  }

  /** Reset run-scoped state on character change and process loss. */
  private resetRunState(): void {
    this.deckSnapshot = []
    this.deckSnapshotComplete = false
    this.recommendationContextFresh = false
    this.upgradeableDeckSnapshot = []
    this.relicSnapshot = []
    this.relicHash = ''
    this.deckHash = ''
    this.lastLoggedDeckHash = ''
    this.resetRecommendationEvidence()
    this.cycledCardAddrs.clear()
    this.dbg('run/character change — deck + advice state reset')
  }

  private resetRecommendationEvidence(): void {
    this.runScoreEpoch++
    this.watchlistCache = []
    this.watchlistCacheHash = ''
    this.watchlistRequestedHash = ''
    this.watchlistInFlight = false
    this.clearWatchlistRetry()
    this.smithingReadyFor = ''
    this.smithingRequestedFor = ''
    this.smithingPending = false
    this.smithingRetryAt = 0
    this.skipRecommendationCache = null
    this.skipRecommendationRequestedFor = ''
    this.skipRecommendationResultFor = ''
    this.skipRecommendationInFlight = ''
    this.skipRecommendationEvidence = null
    this.skipRecommendationRetryAt = 0
    this.adviceCache.clear()
    this.adviceInFlight.clear()
    this.adviceBackoff.clear()
    this.adviceNoData.clear()
    this.lastOfferKey = ''
    this.offerKeyStreak = 0
  }

  // ── card metadata (CDN + Codex + memory) ──

  private fetchCardData(version: string | null): void {
    if (this.cardDataFetching) return
    if (version && version === this.cardDataVersion) return
    // A non-exact load (no Untapped file for this build) is as good as this
    // build will get for a while; every reader restart re-sends gameVersion, and
    // re-downloading ~430 KB each time would buy nothing.
    if (
      version &&
      version === this.cardDataSettledFor &&
      Date.now() - this.cardDataSettledAt < CARD_DATA_RECHECK_MS
    ) {
      return
    }
    this.cardDataFetching = true
    void this.loadCardData(version)
  }

  /** The first Untapped payload that answers, newest-matching first. */
  private async fetchUntapped(
    version: string | null
  ): Promise<{ path: string; data: UntappedPayload } | null> {
    const candidates = [
      ...(version ? [`public/${version}`] : []),
      'public/latest',
      ...UNTAPPED_FALLBACK_BUILDS.map((v) => `public/${v}`)
    ]
    for (const path of [...new Set(candidates)]) {
      try {
        const data = await fetchJson(untappedUrl(path))
        if (isUntappedPayload(data)) return { path, data }
      } catch {
        // try next candidate
      }
    }
    return null
  }

  private async loadCardData(version: string | null): Promise<void> {
    try {
      const [untapped, codex] = await Promise.all([
        this.fetchUntapped(version),
        this.cb.loadCodexCards ? this.cb.loadCodexCards().catch(() => null) : Promise.resolve(null)
      ])
      const exact = !!untapped && !!version && untapped.path === `public/${version}`
      const fromUntapped = untapped ? cardsFromUntapped(untapped.data) : {}
      const fromCodex = cardsFromCodex(codex?.rows)
      // A stale catalog is served while the compendium refetches it in the
      // background; come back once for the fresh copy rather than holding the
      // old one until the next build change.
      if (codex?.stale && !this.cardDataStaleReload) {
        this.cardDataStaleReload = setTimeout(() => {
          this.cardDataSettledFor = null
          if (this.running) this.fetchCardData(this.gameVersion)
        }, CARD_DATA_STALE_RELOAD_MS)
      }
      const untappedCount = Object.keys(fromUntapped).length
      const codexCount = Object.keys(fromCodex).length

      // From here on, memory synthesis may fill gaps: either the catalogs have
      // answered, or they failed and memory is all there is.
      this.cardDataAttempted = true
      if (!untappedCount && !codexCount) {
        // Every source failed (CDN blip / offline at launch). Without a retry
        // the whole session runs with no card metadata (every card renders as
        // a raw id), so back off and try again instead of giving up.
        this.scheduleCardDataRetry()
        return
      }

      // The exact Untapped build is authoritative. Without it, Codex tracks the
      // current game more closely than whichever older Untapped build answered.
      const merged = exact
        ? mergeCardData(fromUntapped, fromCodex)
        : mergeCardData(fromCodex, fromUntapped)
      const names: Record<string, string> = untapped ? namesFromUntapped(untapped.data) : {}
      for (const [id, info] of Object.entries(merged)) if (info.name) names[id] = info.name

      this.cardDataBase = merged
      // The game's own titles fill whatever the catalogs don't name (a newer
      // character's cards on a reward screen), never overriding them.
      for (const [id, title] of Object.entries(this.gameTitles)) names[id] ??= title
      this.nameMap = names
      // Only record the build as done when its own file served it, so a later
      // connect can still pick up build-specific data once it is published.
      this.cardDataVersion = exact ? version : null
      this.cardDataSettledFor = version
      this.cardDataSettledAt = Date.now()
      this.cardDataRetries = 0
      this.emitCardData()

      const source = exact ? 'untapped_exact' : codexCount ? 'codex' : 'untapped_fallback'
      if (!exact) {
        console.log(
          `[spectra] card data: no Untapped file for ${version ?? 'this build'}; using ` +
            `${codexCount ? `Codex (${codexCount})` : ''}` +
            `${codexCount && untapped ? ' + ' : ''}` +
            `${untapped ? `Untapped ${untapped.path} (${untappedCount})` : ''}`
        )
      }
      telemetry.capture('card_data_loaded', {
        source,
        game_version: version,
        untapped_path: untapped?.path ?? null,
        untapped_cards: untappedCount,
        codex_cards: codexCount,
        cards: Object.keys(merged).length
      })
    } catch (err) {
      this.cardDataAttempted = true
      telemetry.issue('card_data_load_failed', 'warn', {}, err)
      this.scheduleCardDataRetry()
    } finally {
      this.cardDataFetching = false
    }
  }

  /**
   * Describe, from memory, any card in this read that no catalog knows — a
   * character newer than every data source. Each id is synthesized once.
   */
  private noteUnknownCards(raw: RawPileState): void {
    // Before the first catalog load settles, "unknown" only means "not loaded
    // yet"; synthesizing then would describe cards every catalog knows.
    if (!this.cardDataAttempted) return
    let added = 0
    for (const list of [raw.deck, raw.draw, raw.hand, raw.discard, raw.exhaust]) {
      for (const c of list) {
        if (!c.id || !c.meta) continue
        if (this.cardDataBase?.[c.id] || this.cardDataSynth.has(c.id)) continue
        this.cardDataSynthMeta.set(c.id, c.meta)
        this.cardDataSynth.set(c.id, this.synthesize(c.id, c.meta))
        added++
      }
    }
    if (!added) return
    this.dbg(`card data: synthesized ${added} card(s) no catalog knows`)
    telemetry.capture('card_data_synthesized', {
      added,
      total: this.cardDataSynth.size,
      base_loaded: !!this.cardDataBase
    })
    this.emitCardData()
  }

  private synthesize(id: string, meta: RawCardMeta): Sts2CardInfo {
    return synthesizeCardInfo(id, meta, {
      title: this.gameTitles[id],
      energyIcon: meta.color ? this.gameEnergyIcons[meta.color] : null
    })
  }

  /**
   * Open the game's own resource pack beside its executable and take the real
   * card titles and any energy icons the CDN lacks. Best effort: on failure the
   * synthesized cards keep their prettified names and the colourless icon.
   */
  private async loadGamePack(exePath: string): Promise<void> {
    const path = GamePack.pathFor(exePath)
    if (path === this.gamePackPath) return
    this.gamePackPath = path
    let pack: GamePack | null = null
    try {
      pack = await GamePack.open(path)
      const [titles, icons] = await Promise.all([pack.cardTitles(), pack.energyIcons()])
      if (this.gamePackPath !== path) return // a different game process took over
      this.gameTitles = titles
      for (const [id, title] of Object.entries(titles)) this.nameMap[id] ??= title
      this.gameEnergyIcons = icons
      for (const [id, meta] of this.cardDataSynthMeta) this.cardDataSynth.set(id, this.synthesize(id, meta))
      if (this.cardDataSynth.size) this.emitCardData()
      this.dbg(
        `game pack: ${pack.fileCount} files, ${Object.keys(titles).length} card titles, ` +
          `energy icons for ${Object.keys(icons).join(', ') || 'none'}`
      )
      telemetry.capture('game_pack_loaded', {
        files: pack.fileCount,
        card_titles: Object.keys(titles).length,
        energy_icons: Object.keys(icons)
      })
    } catch (err) {
      telemetry.issue('game_pack_unreadable', 'warn', {}, err)
      this.dbg(`game pack unreadable: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      await pack?.close()
    }
  }

  /** Catalog data with memory-synthesized entries filling only the gaps. */
  private emitCardData(): void {
    const value: Sts2CardData = { ...(this.cardDataBase ?? {}) }
    for (const [id, info] of this.cardDataSynth) if (!(id in value)) value[id] = info
    this.cb.emit({ key: 'sts2.cardData', value })
  }

  private scheduleCardDataRetry(): void {
    if (this.cardDataRetryTimer || !this.running) return
    if (this.cardDataRetries >= 6) {
      this.dbg('card-data fetch: giving up after repeated failures')
      return
    }
    const delay = Math.min(30_000, 2000 * 2 ** this.cardDataRetries)
    this.cardDataRetries++
    this.dbg(
      `card-data fetch failed; retrying in ${Math.round(delay / 1000)}s ` +
        `(attempt ${this.cardDataRetries})`
    )
    this.cardDataRetryTimer = setTimeout(() => {
      this.cardDataRetryTimer = null
      // The running build, not `cardDataVersion`: that is only set on success,
      // so retrying with it dropped the build-specific URL from every retry.
      if (this.running) this.fetchCardData(this.gameVersion)
    }, delay)
  }
}

/** "some_card_id" -> "Some Card Id" fallback when metadata hasn't loaded yet. */
function prettifyId(id: string): string {
  return id
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim()
}

function idleNGameState(): Sts2NGameState {
  return {
    room: null,
    isPeekButtonVisible: false,
    isPeeking: false,
    capstoneScreen: false,
    isSubMenuOpen: false,
    isMapOpen: false,
    isTraveling: false,
    isPreviewContainerOpen: false,
    isInspectCardScreenOpen: false,
    isInspectRelicScreenOpen: false,
    isGameOver: false,
    currentActIndex: 0,
    playerCount: null,
    localPlayer: null
  }
}

function fetchJson(url: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const req = httpsGet(url, { timeout: 15000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error(`HTTP ${res.statusCode}`))
        return
      }
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => {
        try {
          resolve(JSON.parse(body))
        } catch (err) {
          reject(err)
        }
      })
    })
    req.on('timeout', () => req.destroy(new Error('timeout')))
    req.on('error', reject)
  })
}
