import { CoopTrial, type TrialMode } from './diagnostics/CoopTrial'
import { app, ipcMain, globalShortcut, Menu, shell, dialog, type BrowserWindow } from 'electron'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { writeFile } from 'fs/promises'
import { join } from 'path'
import { createHash } from 'node:crypto'
import { OverlayWindow } from './overlay/OverlayWindow'
import { DashboardWindow } from './windows/DashboardWindow'
import { WindowLifecycle } from './lifecycle'
import { Sts2Stub } from './stub/sts2Stub'
import { DemoClock, JournalDemoDriver } from './stub/journalDemoDriver'
import {
  Sts2ScryProvider,
  type ProcessState,
  type RawTapContext,
  type RawCombatReplayTap,
  type RawTapSignal
} from './scry/provider'
import type { RawSnapshot } from './scry/readerProtocol'
import { RunStore, resolveRunsDir, serializeRun } from './journal/RunStore'
import { RunRecorder } from './journal/RunRecorder'
import { SaveScribe } from './journal/SaveScribe'
import type { LiveRunSaveResult } from './scry/currentRunSaveReader'
import { buildHeadlessLiveState } from './headless/LiveCombatState'
import { prepareMultiplayerHostCheckpoint } from './headless/MultiplayerHostCheckpoint'
import { evaluateMultiplayer } from './headless/MultiplayerAdvisor'
import { HeadlessRevisionKey } from './headless/HeadlessRevisionKey'
import { classStateProofFailure } from './headless/ClassStateProof'
import { mergeHeadlessAdvisorState, multiplayerAdvisorUpdate, rejectedDiagnosticKind } from './headless/AdvisorPublication'
import { HandSettlement, PendingFailure } from './headless/HandSettlement'
import { TurnMemory, distinctOpenings, energyOf, onlyEndTurn, planTurn, policyStepAtSnapshot, rankActions, withTurnPreview, type PolicyLegalAction } from './headless/PolicyTurn'
import { SpireNetHostPool, type SpireNetShadowRequest, type SpireNetShadowSummary } from './headless/SpireNetHostClient'
import { SpireNetManager } from './headless/SpireNetManager'
import { SpireAdvisorRuntime, type SpireAdvisorInference } from './headless/SpireAdvisorRuntime'
import {
  AnalysisRunner,
  type AnalysisAdvisor,
  type AnalysisMetricsSource,
  type MetricsAnswer
} from './journal/AnalysisRunner'
import { codexHttp } from './codex/http'
import { installLogCapture, setLogSink, logHistory } from './logBus'
import {
  applyGpuCrashMitigation,
  gpuAccelerationDisabled,
  installGpuCrashGuard
} from './gpuCrashGuard'
import { SettingsStore } from './settings/SettingsStore'
import { CompendiumService } from './codex/CompendiumService'
import { UpdateManager } from './updater/UpdateManager'
import { APP_VERSION, telemetry } from './telemetry/Telemetry'
import { installAppTelemetry, installProcessTelemetry } from './telemetry/install'
import {
  IPC,
  isCodexBracket,
  type AmbiguityResolution,
  type AnalysisStatus,
  type CatalogEntry,
  type CodexCatalogKind,
  type JournalPushMessage,
  type JournalResult,
  type RunFile,
  type MetricsQuery,
  type RendererTelemetryEvent,
  type UpdateCommand,
  type DiagnosticsState,
  type KeyedSnapshot,
  type Sts2Key,
  type Sts2CombatReplayState,
  type Sts2CombatAdvisorStep,
  type Sts2HeadlessAdvisorState,
  type Sts2Settings,
  type SpireNetRuntimeState,
  type StubScenario,
  type TrackerState,
  type WindowAction
} from '@shared/types'

// A GUI app's stdout can die under it (launched from a script or console that
// exits, output redirected to a closed pipe). Every console.log then raises
// EPIPE, which the uncaught-exception reporter would file as a fatal issue —
// hundreds per minute, drowning real reports. Dead stdout is not an error for
// this app; the Logs tab and telemetry are the surfaces that matter.
for (const stream of [process.stdout, process.stderr]) {
  stream?.on('error', (err: NodeJS.ErrnoException) => {
    if (err?.code !== 'EPIPE') throw err
  })
}

// Catch stray throws/rejections so one bad callback can't silently kill the app,
// and report them. Routed through console.* so the in-app Logs tab sees them too.
installProcessTelemetry()

// Must run before app is ready: disables HWA if prior runs kept losing the GPU.
applyGpuCrashMitigation()

/**
 * Main process: owns the two windows (dashboard + transparent overlay) and the
 * StS2 data source. It runs the live scry provider (memory reader pinned to the
 * live game window) by default. The stub provider is a developer-only fallback,
 * enabled with SPECTRA_STUB, never a silent default. Data flows source -> IPC
 * -> renderer on a single keyed channel.
 */

const GAME_LABEL = 'Slay the Spire 2'

/**
 * Global hotkeys to hide/show every overlay, in preference order.
 *
 * A global accelerator is exclusive per machine, so the first choice is often
 * already owned by something else — telemetry shows the binding failing on real
 * installs. Falling through a short list means the user keeps a working way to
 * hide an always-on-top window, and whichever one binds is reported so the UI
 * can name the real key instead of a dead one.
 */
const HIDE_OVERLAY_ACCELERATORS = [
  'CommandOrControl+Shift+H',
  'Alt+Shift+H',
  'CommandOrControl+Alt+H'
]

/** The accelerator that actually bound this launch, or null if none did. */
let hideOverlayAccelerator: string | null = null

const overlay = new OverlayWindow()
const dashboard = new DashboardWindow(() => lifecycle.dashboardClosed())

/**
 * When this process is allowed to be alive: exactly as long as the dashboard.
 * Closing the main window is the user closing the app — unconditionally, game
 * running or not. The overlay never keeps the process; see `lifecycle.ts`.
 *
 * Declared after the windows it inspects and referenced only from callbacks, so
 * neither `const` is read before it is initialised.
 */
const lifecycle = new WindowLifecycle({
  hasDashboard: () => {
    const win = dashboard.browserWindow
    return !!win && !win.isDestroyed()
  },
  quit: () => app.quit(),
  onEvent: (name, props) => telemetry.capture(name, props ?? {}),
  onIssue: (key, severity, props) => telemetry.issue(key, severity, props ?? {}),
  log: (line) => console.log(line)
})

let overlayHidden = false

let scryProvider: Sts2ScryProvider | null = null
let stub: Sts2Stub | null = null
let runStore: RunStore | null = null
let recorder: RunRecorder | null = null
let analysis: AnalysisRunner | null = null
let saveScribe: SaveScribe | null = null
let settingsStore: SettingsStore | null = null
let updater: UpdateManager | null = null
let usingScry = false
let latestLiveCombatCheckpoint: RawCombatReplayTap | null = null
let latestRawCombatSnapshot: RawSnapshot | null = null
let lastCheckpointTelemetryToken: string | null = null
let spireNetHostPool: SpireNetHostPool | null = null
let multiplayerHostPool: SpireNetHostPool | null = null
let multiplayerBusy = false
let multiplayerDisposal: Promise<void> | null = null
let soloAdvisorDisposal: Promise<void> | null = null
let multiplayerStableSince=0
let multiplayerNextAttemptAt=0
let multiplayerLastKey: string | null = null
let multiplayerStableKey: string | null = null
let multiplayerStablePolls = 0
let multiplayerLastPoll = 0
let spireNetManager: SpireNetManager | null = null
let spireAdvisorRuntime: SpireAdvisorRuntime | null = null
let headlessVerificationInFlight = false
let activeHeadlessAttemptKey: string | null = null
let pendingHeadlessAttemptKey: string | null = null
let lastHeadlessAttemptKey: string | null = null
let headlessStabilityCandidateKey: string | null = null
let headlessStabilityCandidatePolls = 0
let lastHeadlessStabilityPollSeq = 0
let shuttingDown = false
let changingHost = false
const turnMemory = new TurnMemory()
const handSettlement = new HandSettlement()
let drawing = false
type AdvisorUpdate = Partial<Omit<Sts2HeadlessAdvisorState, 'updatedAt'>>
const pendingFailure = new PendingFailure<AdvisorUpdate>()

function deferFailure(key: string, update: AdvisorUpdate): void {
  pendingFailure.hold(key, update, performance.now())
  publishHeadlessAdvisor({ status: 'preparing', detail: 'Checking turn…', liveStateMatch: null })
}
let headlessAdvisorState: Sts2HeadlessAdvisorState = {
  status: 'idle',
  detail: 'Waiting for a complete live combat replay checkpoint.',
  replayEvents: 0,
  comparedFields: 0,
  liveStateMatch: null,
  gameVersion: null,
  gameCommit: null,
  updatedAt: Date.now(),
  rngValidation: null,
  recommendation: null,
  alternatives: [],
  searchNodes: 0,
  rootActionsEvaluated: 0,
  rootActionsTotal: 0,
  searchDepth: 0,
  searchBudgetMs: 0,
  searchElapsedMs: 0,
  searchComplete: false,
  confidence: null
}
let journalDemo: JournalDemoDriver | null = null

/**
 * The scripted stub run (`stub/journalDemoDriver.ts`), and whether this launch
 * wants it.
 *
 * Stub mode is the only mode with no reader, so it is the only mode where the
 * recorder would otherwise never observe anything — and a journal nobody can
 * see working is a journal nobody can trust. `SPECTRA_JOURNAL_DEMO=0` opts out;
 * `=1` replays it over an archive that already has runs (the default is to seed
 * an empty one only, so ten dev launches do not leave thirty demo runs behind).
 *
 * Live mode never constructs the clock, so the recorder there is handed exactly
 * what it is handed today.
 */
const journalDemoWanted = (): boolean =>
  !!process.env['SPECTRA_STUB'] && process.env['SPECTRA_JOURNAL_DEMO'] !== '0'
const demoClock: DemoClock | null = journalDemoWanted() ? new DemoClock() : null

let scryLoaded = false
let scryLoadError: string | null = null

let processState: ProcessState = { detected: false, pid: null, bounds: null, active: false }
let trackerState: TrackerState = { attached: false, bounds: null, target: GAME_LABEL }

// Latest value per key so a freshly-mounted renderer can replay on demand.
const lastState = new Map<Sts2Key, unknown>()

function broadcast(channel: string, payload: unknown): void {
  // Guard against a window/webContents torn down between the null check and the
  // send — a `send` on destroyed webContents throws, and from a timer callback
  // that throw escapes uncaught (a prime crashpad-kill suspect).
  for (const win of [overlay.browserWindow, dashboard.browserWindow]) {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      try {
        win.webContents.send(channel, payload)
      } catch (err) {
        // Window is tearing down. Harmless in isolation, but a burst of these
        // means a renderer died without us noticing, so it is worth counting.
        telemetry.issue('broadcast_failed', 'warn', { channel }, err)
      }
    }
  }
}

/**
 * The Codex compendium. Constructed eagerly but *does nothing* until a renderer
 * invokes one of its channels — no network, no disk, not even a userData path
 * resolution — so it can be a plain const instead of another nullable that
 * every call site has to re-check.
 */
const compendium = new CompendiumService((message) => broadcast(IPC.CodexPush, message))

function diagnostics(): DiagnosticsState {
  const b = overlay.browserWindow?.getBounds() ?? null
  return {
    mode: usingScry ? 'live' : 'stub',
    overlayCreated: !!overlay.browserWindow,
    overlayVisible: overlay.browserWindow?.isVisible() ?? false,
    overlayBounds: b,
    scryModuleLoaded: usingScry ? scryProvider?.scryModuleLoaded ?? false : scryLoaded,
    scryLoadError: usingScry ? scryProvider?.scryError ?? scryLoadError : scryLoadError,
    gameDetected: usingScry ? processState.detected : false,
    gamePid: usingScry ? processState.pid : null,
    scenario: stub?.getScenario() ?? 'combat',
    codex: usingScry ? scryProvider?.codexStatus ?? null : null,
    telemetry: telemetry.status(),
    combatReplay: latestLiveCombatCheckpoint ? {
      status: latestLiveCombatCheckpoint.replay.status,
      headerComplete: latestLiveCombatCheckpoint.replay.headerComplete,
      eventsComplete: latestLiveCombatCheckpoint.replay.eventsComplete,
      complete: latestLiveCombatCheckpoint.replay.complete,
      eventCount: latestLiveCombatCheckpoint.replay.eventCount,
      decodedEvents: latestLiveCombatCheckpoint.replay.events.length,
      checkpointStatus: latestLiveCombatCheckpoint.save?.status ?? null,
      checkpointDiag: latestLiveCombatCheckpoint.save?.diag ?? null
    } : null,
    appVersion: APP_VERSION,
    readerRestarts: usingScry ? scryProvider?.readerRestarts ?? 0 : 0,
    snapshotAgeMs: usingScry ? scryProvider?.snapshotAgeMs ?? null : null,
    hideHotkey: hideOverlayAccelerator
  }
}

function pushDiagnostics(): void {
  broadcast(IPC.Diagnostics, diagnostics())
}

/**
 * Toggle the whole overlay window on/off. The overlay is focusable:false and
 * click-through, so keyboard input never reaches its renderer — a main-process
 * global shortcut is the only reliable way to bind a hide key that works while
 * the game holds focus. Hiding the window itself (rather than a CSS flag) also
 * guarantees it stops intercepting any input while hidden.
 */
function toggleOverlayHidden(): void {
  const win = overlay.browserWindow
  if (!win) return
  overlayHidden = !overlayHidden
  if (overlayHidden) win.hide()
  else win.showInactive()
  if (process.env['SPECTRA_DEBUG']) {
    console.log(`[spectra] overlay ${overlayHidden ? 'hidden' : 'shown'} via hotkey`)
  }
  telemetry.capture('overlay_toggled', { hidden: overlayHidden, via: 'hotkey' })
  pushDiagnostics()
}

/** Per-key counters so we can tell "never arrived" from "arrived empty". */
const snapshotCounts = new Map<Sts2Key, number>()

function emitSnapshot(snap: KeyedSnapshot): void {
  lastState.set(snap.key, snap.value)
  snapshotCounts.set(snap.key, (snapshotCounts.get(snap.key) ?? 0) + 1)
  // A snapshot that is null or the wrong shape produces a blank overlay with no
  // error anywhere — exactly the bug class that is impossible to report. Check
  // it at the boundary where we still know which key it was.
  telemetry.guard(
    'snapshot_validate',
    () => {
      const v = snap.value as Record<string, unknown> | null
      if (v == null) {
        // `journal.currentRun` is null whenever no run is being recorded, which
        // is most of the time and is the answer, not a missing one.
        if (snap.key !== 'journal.currentRun') {
          telemetry.issue('snapshot_null', 'warn', { key: snap.key })
        }
      } else if (snap.key === 'sts2.cardData' && Object.keys(v).length === 0) {
        telemetry.issue('carddata_empty', 'warn', { key: snap.key })
      }
      if (snapshotCounts.get(snap.key) === 1) {
        telemetry.capture('snapshot_first', { key: snap.key })
      }
    },
    undefined,
    { key: snap.key }
  )
  if (process.env['SPECTRA_DEBUG']) {
    const v = snap.value as any
    let brief = ''
    if (snap.key === 'sts2.pileState') brief = `draw=${v?.draw?.length} hand=${v?.hand?.length} discard=${v?.discard?.length}`
    else if (snap.key === 'sts2.nGameState') brief = `room=${v?.room?.type} char=${v?.localPlayer?.characterId}`
    else if (snap.key === 'sts2.enemiesState') brief = `enemies=${v?.enemies?.length} inProgress=${v?.isCombatInProgress}`
    else if (snap.key === 'sts2.cardData') brief = `cards=${Object.keys(v ?? {}).length}`
    else if (snap.key === 'sts2.layoutState') brief = `source=${v?.source} panels=${v?.panels?.length}`
    console.log(`[spectra:emit] ${snap.key} ${brief}`)
  }
  broadcast(IPC.Data, snap)
}


const coopTrial=new CoopTrial()
function publishHeadlessAdvisor(update: Partial<Omit<Sts2HeadlessAdvisorState, 'updatedAt'>>): void {
  if(coopTrial.locked)update={status:'idle',detail:coopTrial.mode
    ? 'Co-op test running · Ctrl+Shift+F10 stops immediately.'
    : 'Co-op tests stopped · restart Reliquary for normal use.',liveStateMatch:null,
    multiplayerComparison:null}
  const next = mergeHeadlessAdvisorState(headlessAdvisorState, update)
  if (next === headlessAdvisorState) return
  headlessAdvisorState = next
  emitSnapshot({ key: 'sts2.headlessAdvisor', value: headlessAdvisorState })
}


const headlessRevision = new HeadlessRevisionKey()

/** Identifies the newest replay prefix and live combat state, including in-progress updates. */
function currentHeadlessRevisionKey(): string | null {
  return headlessRevision.key(latestLiveCombatCheckpoint, latestRawCombatSnapshot)
}

function unavailableSpireNetState(): SpireNetRuntimeState {
  return {
    status: 'error',
    detail: 'SpireNet setup manager is not available in this launch.',
    progress: null,
    gameDir: null,
    gameVersion: null,
    gameCommit: null,
    hostGameVersion: null,
    hostGameCommit: null,
    hostAvailable: false,
    hostRunningWorkers: 0,
    hostWorkerCount: 0,
    updatedAt: Date.now(),
    error: 'SpireNet setup manager is not available in this launch.'
  }
}

function createSpireNetHostPool(privateMultiplayer = false): SpireNetHostPool | null {
  if (process.platform !== 'win32' || !spireNetManager) return null
  const runtime = spireNetManager.snapshot()
  const root = spireNetManager.hostDir
  const gameDirectory = spireNetManager.gameHostDirectory
  if (!runtime.hostAvailable || runtime.status !== 'ready' || !gameDirectory || !existsSync(gameDirectory)) {
    return null
  }
  const executable = join(root, 'SpireHost.exe')
  const vocabulary = join(root, 'vocab')
  if (!existsSync(executable) || !existsSync(join(vocabulary, 'vocab.json'))) return null
  const configuredWorkers = Number(process.env['RELIQUARY_SPIRENET_WORKERS'] ?? 3)
  const workers = Number.isFinite(configuredWorkers) ? Math.max(1, Math.min(4, Math.floor(configuredWorkers))) : 3
  return new SpireNetHostPool(executable, vocabulary, privateMultiplayer ? 1 : workers, privateMultiplayer ? 12_000 : 45_000, {
    gameDirectory,
    dotnetRoot: spireNetManager.dotnetRoot,
    privateOutput: privateMultiplayer,
    backgroundWork: privateMultiplayer,
    onWorkerCount: (count) => spireNetManager?.setWorkerCount(count)
  })
}

function getSpireAdvisorRuntime(): SpireAdvisorRuntime | null {
  if (process.platform !== 'win32' || !spireNetManager) return null
  const runtime = spireNetManager.snapshot()
  if (
    runtime.status !== 'ready' ||
    runtime.hostGameVersion !== 'v0.115.0' ||
    runtime.hostGameCommit !== '5b7e59a8' ||
    runtime.modelLibrary?.status !== 'ready' ||
    !existsSync(spireNetManager.policyServerScript)
  ) {
    return null
  }
  if (!spireAdvisorRuntime) {
    spireAdvisorRuntime = new SpireAdvisorRuntime(
      spireNetManager.policyServerScript,
      spireNetManager.modelDirectory,
      spireNetManager.vocabularyDirectory
    )
  }
  return spireAdvisorRuntime
}

async function disposeSpireAdvisorRuntimeAndWait(): Promise<void> {
  const runtime = spireAdvisorRuntime
  spireAdvisorRuntime = null
  await runtime?.disposeAndWait()
}

function policyHumanize(value: string | null | undefined): string {
  return (value ?? '')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, letter => letter.toUpperCase())
    .trim()
}

function policyStepKind(action: PolicyLegalAction): Sts2CombatAdvisorStep['kind'] {
  switch (action.verb) {
    case 'PlayCard': return 'play-card'
    case 'UsePotion': return 'use-potion'
    case 'DiscardPotion': return 'discard-potion'
    case 'EndTurn': return 'end-turn'
    case 'UndoEndTurn': return 'undo-end-turn'
    case 'SelectCard':
      switch (action.selection_kind) {
        case 'HandDiscard': return 'discard-card'
        case 'DeckRemoval': return 'remove-card'
        case 'HandUpgrade':
        case 'DeckUpgrade': return 'upgrade-card'
        case 'DeckTransform': return 'transform-card'
        case 'DeckEnchant': return 'enchant-card'
        default: return 'select-card'
      }
    case 'Skip': return 'skip-selection'
    case 'Cancel': return 'cancel-selection'
    default: return 'other'
  }
}

function policyStepLabel(action: PolicyLegalAction, kind: Sts2CombatAdvisorStep['kind']): string {
  const card = policyHumanize(action.card_id ?? action.source_id)
  const potion = policyHumanize(action.potion_id ?? action.source_id)
  switch (kind) {
    case 'play-card': return (card || 'Play card') + (action.card_upgrade ? '+' + action.card_upgrade : '')
    case 'use-potion': return 'Use ' + (potion || ('potion ' + (action.source_index + 1)))
    case 'discard-potion': return 'Discard ' + (potion || ('potion ' + (action.source_index + 1)))
    case 'discard-card': return 'Discard ' + (card || 'selected card')
    case 'remove-card': return 'Remove ' + (card || 'selected card')
    case 'upgrade-card': return 'Upgrade ' + (card || 'selected card')
    case 'transform-card': return 'Transform ' + (card || 'selected card')
    case 'enchant-card': return 'Enchant ' + (card || 'selected card')
    case 'select-card': return 'Select ' + (card || 'card')
    case 'skip-selection': return 'Skip selection'
    case 'cancel-selection': return 'Cancel selection'
    case 'end-turn': return 'End turn'
    case 'undo-end-turn': return 'Undo end turn'
    default: return policyHumanize(action.verb) || action.verb
  }
}

function policyStep(action: PolicyLegalAction, energy: number): Sts2CombatAdvisorStep {
  const kind = policyStepKind(action)
  return {
    kind,
    label: policyStepLabel(action, kind),
    verb: action.verb,
    decisionKind: action.decision_kind,
    selectionKind: action.selection_kind,
    selectionPrompt: action.selection_prompt,
    selectionPile: action.selection_pile,
    sourceKind: action.source_kind,
    sourceIndex: action.source_index,
    sourceId: action.source_id,
    cardId: action.card_id,
    cardUpgrade: action.card_upgrade,
    potionId: action.potion_id ?? (kind === 'use-potion' || kind === 'discard-potion' ? action.source_id : null),
    targetId: action.target_id,
    targetModelId: action.target_model_id,
    targetName: action.target_name,
    targetSide: action.target_side,
    targetIsSelf: action.target_is_self,
    targetType: action.target_type,
    energyBefore: energy,
    energyAfter: null
  }
}

function buildPolicyAdvisorUpdate(
  inference: SpireAdvisorInference,
  summary: SpireNetShadowSummary,
  replayEvents: number,
  comparedFields: number,
  gameVersion: string,
  gameCommit: string
): Partial<Omit<Sts2HeadlessAdvisorState, 'updatedAt'>> {
  const snapshot = summary.decision_snapshot
  if (!snapshot) throw new Error('SpireNet did not return the matched legal-action snapshot.')
  const ranked = rankActions(inference, snapshot)
  energyOf(snapshot) // keep the existing validation even when no action is ranked
  const toRecommendation = (rankedAction: { action: PolicyLegalAction; probability: number }) => {
    const step = policyStepAtSnapshot(rankedAction.action, snapshot, policyStep)
    return {
      label: step.label,
      verb: step.verb,
      cardId: step.cardId,
      targetId: step.targetId,
      score: rankedAction.probability,
      probability: rankedAction.probability,
      sequence: [step]
    }
  }

  const top = ranked[0] ? toRecommendation(ranked[0]) : null
  const alternatives = distinctOpenings(inference, snapshot).slice(1).map(toRecommendation)
  const percent = top ? (top.probability * 100).toFixed(1) + '%' : null
  const detail = top
    ? 'Pretrained SpireNet policy recommends ' + top.label + ' (' + percent + '). The ranking is the checkpoint probability over the current game-engine legal actions.'
    : 'The pretrained checkpoint returned no unmasked legal action. No fallback heuristic suggestion was generated.'

  return {
    status: top ? 'recommended' : 'verified',
    detail,
    replayEvents,
    comparedFields,
    liveStateMatch: true,
    gameVersion,
    gameCommit,
    rngValidation: 'replayed-not-directly-compared',
    recommendation: top,
    alternatives,
    searchNodes: 0,
    rootActionsEvaluated: ranked.length,
    rootActionsTotal: snapshot.action_count,
    searchDepth: 1,
    searchBudgetMs: 0,
    searchElapsedMs: inference.infer_ms ?? 0,
    searchComplete: true,
    confidence: top ? 'policy' : 'uncertain',
    policyWinProbability: inference.pwin ?? null,
    policyValue: inference.value ?? null,
    policyEntropy: inference.entropy ?? null,
    policyModel: inference.model ?? null,
    policyModelFile: inference.model_file ?? null,
    policyCharacter: inference.model_character ?? inference.frame_character ?? null,
    policyInferenceMs: inference.infer_ms ?? null
  }
}

function multiplayerRevision(): string | null {
  const raw = latestRawCombatSnapshot, cp = latestLiveCombatCheckpoint
  const proof = cp?.multiplayerContext
  if (raw?.nGame?.playerCount==null||raw.nGame.playerCount<2||raw.nGame.playerCount>4||raw.nGame.roomType !== 'combat' ||
      !proof || cp?.save?.status !== 'matched' || cp.replay.status !== 'recording') return null
  const base = currentHeadlessRevisionKey()
  if (!base) return null
  // No raw IDs are returned or logged; bind any team/role/checksum change
  // before a private result can be seen as current.
  return createHash('sha256').update(base).update(JSON.stringify([
    proof.savedRoster,proof.localId,proof.localSeat,proof.saveOwner,proof.liveOrder,
    proof.metrics,proof.checksums,proof.replayToken,proof.eventCount
  ])).digest('hex')
}

function resetMultiplayer(): void {
  multiplayerLastKey = null
  multiplayerStableKey = null
  multiplayerStablePolls = 0
  multiplayerStableSince=0
  if (multiplayerHostPool) {
    const pool=multiplayerHostPool
    multiplayerHostPool=null
    multiplayerDisposal=pool.dispose().finally(()=>{multiplayerDisposal=null})
  }
}

// Release the other advisor engine before opening a new pool. A solo model
// remaining resident alongside co-op replay can consume substantial RAM.
function releaseSoloAdvisorResources():void{
  if(soloAdvisorDisposal)return
  const pool=spireNetHostPool
  spireNetHostPool=null
  soloAdvisorDisposal=Promise.allSettled([pool?.dispose(),disposeSpireAdvisorRuntimeAndWait()])
    .then(()=>{}).finally(()=>{soloAdvisorDisposal=null})
}
function stopAdvisorComputation():void{
  resetMultiplayer()
  releaseSoloAdvisorResources()
  lastHeadlessAttemptKey=null
  headlessStabilityCandidateKey=null;headlessStabilityCandidatePolls=0
  pendingFailure.clear();handSettlement.reset();drawing=false;turnMemory.begin('')
  publishHeadlessAdvisor({status:'idle',detail:'Combat Advisor disabled.',liveStateMatch:null})
}

function tryVerifyMultiplayer(raw: RawSnapshot, cp: RawCombatReplayTap | null, pollSeq?: number): void {
  if(settingsStore?.get().enableCombatAdvisor!==true)return
  const replay=cp?.replay
  const base={replayEvents:replay?.eventCount??0,gameVersion:replay?.version??null,
    gameCommit:replay?.gitCommit??null,rngValidation:null,comparedFields:0}
  if(raw.nGame?.roomType!=='combat'||raw.enemies?.isCombatInProgress!==true){
    resetMultiplayer()
    publishHeadlessAdvisor({...base,status:'idle',detail:'Waiting for co-op combat.',liveStateMatch:null})
    return
  }
  if(raw.enemies?.currentSide!==1){
    publishHeadlessAdvisor({...base,status:'idle',detail:'Waiting for your co-op turn.',liveStateMatch:null})
    return
  }
  if(!spireNetManager?.supportsMultiplayerPrefix){
    publishHeadlessAdvisor({...base,status:'unavailable',diagnosticKind:'host-repair',
      detail:'Repair SpireNet to install the co-op beta replay engine.',liveStateMatch:null})
    return
  }
  const key=multiplayerRevision()
  if(!key||!cp||!replay||replay.modelIdHash===null){
    multiplayerStableKey=null;multiplayerStablePolls=0
    // Safe stage labels only. No raw player IDs, addresses, save data,
    // error strings or teammate information are exposed in the overlay.
    const stage = cp?.multiplayerReadStage
    const detail = stage === 'snapshot-capture' ? 'Co-op: reading an exact combat snapshot…' :
      stage === 'snapshot-unavailable' ? 'Co-op: the lossless Windows reader is unavailable.' :
      stage === 'snapshot-rejected' ? 'Co-op snapshot incomplete: ' + (cp?.multiplayerSnapshotDetail ?? 'retrying') :
      stage === 'local-identity' ? 'Co-op: waiting for an exact local player ID.' :
      stage === 'roster-identity' ? 'Co-op: one or more exact team player IDs could not be read.' :
      stage === 'checksums' ? 'Co-op: waiting for the recorded combat checksums.' :
      stage === 'team-metrics' ? 'Co-op: waiting for complete live HP, energy and block readings.' :
      stage === 'replay-header' || !replay?.headerComplete ? 'Co-op: waiting for a complete replay header.' :
      stage === 'network-role' ? 'Co-op: could not establish whether you are host or guest.' :
      stage === 'changed' ? 'Co-op: waiting for the live team state to settle.' :
      cp?.multiplayerContext?.saveOwner==='guest' ? 'Waiting for the complete in-memory guest checkpoint.' :
      !replay ? 'Co-op: waiting for the game to begin recording a combat replay.' :
      'Waiting for the exact co-op checkpoint and live team state.'
    publishHeadlessAdvisor({...base,status:'preparing',detail,liveStateMatch:null})
    return
  }
  if (key!==multiplayerStableKey) {
    multiplayerStableKey=key;multiplayerStablePolls=0;multiplayerStableSince=performance.now()
    publishHeadlessAdvisor({...base,status:'preparing',detail:'Updating your co-op turn…',liveStateMatch:null})
  }
  if(pollSeq!==undefined&&pollSeq>multiplayerLastPoll){multiplayerLastPoll=pollSeq;multiplayerStablePolls++}
  if(multiplayerBusy||multiplayerDisposal||soloAdvisorDisposal||headlessVerificationInFlight||multiplayerStablePolls<2||multiplayerLastKey===key||
     performance.now()-multiplayerStableSince<1000||performance.now()<multiplayerNextAttemptAt)return
  const prepared=prepareMultiplayerHostCheckpoint(raw,cp,replay.modelIdHash)
  if(!prepared){
    publishHeadlessAdvisor({...base,status:'preparing',detail:'The co-op replay, checkpoint, and team measurements are not yet consistent.',liveStateMatch:null})
    return
  }
  if(!multiplayerHostPool)multiplayerHostPool=createSpireNetHostPool(true)
  if(!multiplayerHostPool){
    publishHeadlessAdvisor({...base,status:'unavailable',diagnosticKind:'host-repair',detail:'Repair SpireNet for co-op replay.',liveStateMatch:null})
    return
  }
  const pool=multiplayerHostPool
  multiplayerLastKey=key
  multiplayerBusy=true
  multiplayerNextAttemptAt=performance.now()+4000
  scryProvider?.setCoopComputeBusy(true)
  publishHeadlessAdvisor({...base,status:'verifying',detail:'Verifying observed team actions in one low-load co-op worker.',liveStateMatch:null})
  const current=()=>!shuttingDown&&!changingHost&&settingsStore?.get().enableCombatAdvisor===true&&pool===multiplayerHostPool&&multiplayerRevision()===key
  void (async()=>{
    try{
      const result=await evaluateMultiplayer(prepared,req=>pool.run(req),current,comparison=>{
        if(current())publishHeadlessAdvisor({...base,status:'verified',liveStateMatch:true,
          detail:'Verified co-op prefix. Comparing your immediate card effects only.',multiplayerComparison:comparison})
      })
      if(!current())return
      if(result.ok&&result.result){
        publishHeadlessAdvisor({...base,status:'verified',detail:result.detail,liveStateMatch:true,
          multiplayerComparison:result.result})
      }else{
        publishHeadlessAdvisor({...base,status:'rejected',detail:result.detail,liveStateMatch:false})
      }
    }catch{
      if(current())publishHeadlessAdvisor({...base,status:'error',
        detail:'The isolated co-op engine did not finish. Check SpireNet repair and try another turn.',liveStateMatch:false})
    }finally{
      multiplayerBusy=false
      multiplayerNextAttemptAt=Math.max(multiplayerNextAttemptAt,performance.now()+1000)
      scryProvider?.setCoopComputeBusy(false)
    }
  })()
}

let blockedReplay: { token: string; event: string; since: number } | undefined


let trialTimer:NodeJS.Timeout|undefined,trialSampler:NodeJS.Timeout|undefined
let trialPrompt=false,trialFinishing=false
async function finishTrial(reason:'stop'|'timeout'|'freeze'){
  if(!coopTrial.mode||trialFinishing)return
  trialFinishing=true
  const report=coopTrial.stop(reason,performance.now())
  clearTimeout(trialTimer);clearInterval(trialSampler)
  scryProvider?.setCoopSnapshotEnabled(false)
  stopAdvisorComputation()
  // Stop the reader itself so even a synchronous native traversal is cancelled.
  try{
    await scryProvider?.stop()
    await Promise.all([multiplayerDisposal,soloAdvisorDisposal])
    // A stopped root has invalidated its generation, so its finally handler
    // cannot clear busy. Reset the retained ReaderHost flag before the next test.
    scryProvider?.setCoopComputeBusy(false)
    const path=join(app.getPath('userData'),'coop-trial.json')
    await writeFile(path,JSON.stringify(report,null,2))
  }catch{await dialog.showMessageBox({type:'error',message:'The local test report could not be saved.'})}
  finally{trialFinishing=false}
}
async function showTrial(){
  if(trialPrompt||trialFinishing)return
  trialPrompt=true
  try{
    if(coopTrial.mode){await finishTrial('stop');return}
    const {response}=await dialog.showMessageBox({type:'info',title:'Co-op freeze test',
      message:'Choose one 20-second test. No card advice is shown.',
      detail:'At the first freeze press Ctrl+Shift+F10 to stop. Ctrl+Shift+F9 stops and opens these controls. Settings stay unchanged. Restart Reliquary after testing to resume normal use.',
      buttons:['Cancel','Baseline — CA off','Capture only','One root replay','Open local report']})
    if(response===4){shell.showItemInFolder(join(app.getPath('userData'),'coop-trial.json'));return}
    if(response<1||response>3)return
    coopTrial.locked=true
    stopAdvisorComputation();scryProvider?.setCoopSnapshotEnabled(false)
    await scryProvider?.stop()
    await Promise.all([multiplayerDisposal,soloAdvisorDisposal])
    scryProvider?.setCoopComputeBusy(false)
    latestRawCombatSnapshot=null;latestLiveCombatCheckpoint=null
    const mode:TrialMode=(['baseline','capture','root'] as const)[response-1]!
    coopTrial.begin(mode,performance.now())
    publishHeadlessAdvisor({status:'idle'})
    scryProvider?.setCoopSnapshotEnabled(mode!=='baseline')
    scryProvider?.start()
    let last=performance.now(),cpu=process.cpuUsage()
    trialSampler=setInterval(()=>{
      const now=performance.now(),next=process.cpuUsage()
      coopTrial.record('loop-delay',Math.max(0,now-last-250),now)
      coopTrial.record('rss',process.memoryUsage().rss,now)
      coopTrial.record('cpu',(next.user+next.system-cpu.user-cpu.system)/1000,now)
      last=now;cpu=next
    },250)
    trialTimer=setTimeout(()=>void finishTrial('timeout'),20000)
  }finally{trialPrompt=false}
}
function trialPoll(){
  if(coopTrial.mode!=='root'||multiplayerDisposal||soloAdvisorDisposal)return
  const raw=latestRawCombatSnapshot,cp=latestLiveCombatCheckpoint
  if(!raw||!cp||cp.replay.modelIdHash===null)return
  const prepared=prepareMultiplayerHostCheckpoint(raw,cp,cp.replay.modelIdHash)
  if(!prepared||!coopTrial.claimRoot())return
  const generation=coopTrial.generation
  multiplayerHostPool=createSpireNetHostPool(true)
  if(!multiplayerHostPool)return
  scryProvider?.setCoopComputeBusy(true)
  const started=performance.now()
  coopTrial.record('host-start',0,started)
  void evaluateMultiplayer(prepared,req=>multiplayerHostPool!.run(req),
    ()=>coopTrial.generation===generation,()=>{},-1).finally(()=>{
      if(coopTrial.generation===generation){
        coopTrial.record('host-end',performance.now()-started,performance.now())
        scryProvider?.setCoopComputeBusy(false)
      }
    }).catch(()=>{})
}

function tryVerifyLatestCombat(pollSeq?: number): void {
  if(coopTrial.locked){trialPoll();return}
  if (shuttingDown || changingHost || settingsStore?.get().enableCombatAdvisor!==true) return
  const checkpoint = latestLiveCombatCheckpoint
  const raw = latestRawCombatSnapshot
  const multiplayer = multiplayerAdvisorUpdate(raw)
  if (multiplayer) {
    if(spireNetHostPool||spireAdvisorRuntime){releaseSoloAdvisorResources();return}
    if(soloAdvisorDisposal)return
    pendingFailure.clear()
    handSettlement.reset()
    drawing = false
    turnMemory.begin('')
    lastHeadlessAttemptKey = null
    headlessStabilityCandidateKey = null
    headlessStabilityCandidatePolls = 0
    if(raw?.nGame?.playerCount!=null&&raw.nGame.playerCount>=2&&raw.nGame.playerCount<=4) tryVerifyMultiplayer(raw,checkpoint,pollSeq)
    else { resetMultiplayer();publishHeadlessAdvisor(multiplayer) }
    return
  }
  if(multiplayerHostPool||multiplayerStableKey!==null) resetMultiplayer()
  if(multiplayerBusy||multiplayerDisposal||soloAdvisorDisposal)return

  if (pollSeq !== undefined && raw) {
    drawing = handSettlement.observe(raw, checkpoint?.replay.replayToken ?? null, performance.now())
  }
  if (drawing) {
    pendingFailure.clear()
    if (headlessAdvisorState.detail !== 'Drawing cards…') {
      publishHeadlessAdvisor({ status: 'preparing', detail: 'Drawing cards…', liveStateMatch: null })
    }
    return
  }

  if (headlessVerificationInFlight) {
    if (!checkpoint || checkpoint.replay.status === 'inactive' || checkpoint.replay.replayToken === null) {
      if (pendingHeadlessAttemptKey !== 'inactive') {
        pendingHeadlessAttemptKey = 'inactive'
        publishHeadlessAdvisor({
          status: 'idle',
          detail: 'No active combat replay is available.',
          replayEvents: 0,
          comparedFields: 0,
          liveStateMatch: null,
          gameVersion: null,
          gameCommit: null,
          rngValidation: null
        })
      }
    } else {
      const currentKey = currentHeadlessRevisionKey()
      if (currentKey !== activeHeadlessAttemptKey) {
        const queuedKey = currentKey ?? 'waiting-for-live-snapshot'
        if (pendingHeadlessAttemptKey !== queuedKey) {
          pendingHeadlessAttemptKey = queuedKey
          publishHeadlessAdvisor({
            status: 'preparing',
            detail: 'A newer hand, replay or combat state was detected. SpireNet will rebuild the recommendation from the latest snapshot after the current search finishes.',
            replayEvents: checkpoint.replay.eventCount,
            comparedFields: 0,
            liveStateMatch: null,
            gameVersion: checkpoint.replay.version,
            gameCommit: checkpoint.replay.gitCommit,
            rngValidation: null
          })
        }
      } else {
        pendingHeadlessAttemptKey = null
      }
    }
    return
  }

  if (!usingScry || !checkpoint || !raw) return
  if (pendingFailure.active && pollSeq !== undefined) {
    const failure = pendingFailure.poll(currentHeadlessRevisionKey(), performance.now())
    if (failure === 'waiting') return
    if (failure) {
      publishHeadlessAdvisor(failure)
      return
    }
  } else if (pendingFailure.active) return

  const replay = checkpoint.replay
  const save = checkpoint.save
  const rawReplay = raw.combatReplay
  const failedEvent = !replay.complete && replay.diag?.match(/^replay event (\d+) /)?.[1]
  if (!failedEvent || !replay.replayToken) {
    blockedReplay = undefined
  } else if (blockedReplay?.token !== replay.replayToken || blockedReplay.event !== failedEvent) {
    blockedReplay = { token: replay.replayToken, event: failedEvent, since: performance.now() }
  }

  if (replay.status === 'inactive' || replay.replayToken === null) {
    lastHeadlessAttemptKey = null
    activeHeadlessAttemptKey = null
    pendingHeadlessAttemptKey = null
    publishHeadlessAdvisor({
      status: 'idle',
      detail: 'No active combat replay is available.',
      replayEvents: 0,
      comparedFields: 0,
      liveStateMatch: null,
      gameVersion: null,
      gameCommit: null,
      rngValidation: null
    })
    return
  }

  if (
    !replay.complete ||
    !replay.eventsComplete ||
    !replay.headerComplete ||
    replay.events.length !== replay.eventCount ||
    replay.nextActionId === null ||
    replay.nextChecksumId === null ||
    replay.nextHookId === null ||
    replay.choiceIds === null ||
    replay.rewardIds === null
  ) {
    const stalled = blockedReplay && performance.now() - blockedReplay.since >= 1500
    publishHeadlessAdvisor({
      status: stalled ? 'rejected' : 'preparing',
      diagnosticKind: stalled ? 'replay-retrying' : undefined,
      detail: stalled ? `Advice paused. Retrying ${replay.diag}` : 'Reading combat replay…',
      replayEvents: replay.eventCount,
      comparedFields: 0,
      liveStateMatch: null,
      gameVersion: replay.version,
      gameCommit: replay.gitCommit,
      rngValidation: null
    })
    return
  }

  if (
    !rawReplay ||
    !rawReplay.deltaComplete ||
    rawReplay.replayToken !== replay.replayToken ||
    rawReplay.eventCount !== replay.eventCount
  ) {
    publishHeadlessAdvisor({
      status: 'preparing',
      detail: 'Waiting for the raw game snapshot and accumulated replay prefix to refer to the same poll.',
      replayEvents: replay.eventCount,
      comparedFields: 0,
      liveStateMatch: null,
      gameVersion: replay.version,
      gameCommit: replay.gitCommit,
      rngValidation: null
    })
    return
  }

  const expectedGameCommit =
    replay.version === 'v0.111.1' ? 'cc1f9462' :
    replay.version === 'v0.115.0' ? '5b7e59a8' :
    null
  if (
    replay.version === null ||
    replay.gitCommit === null ||
    expectedGameCommit === null ||
    replay.gitCommit !== expectedGameCommit ||
    replay.modelIdHash === null
  ) {
    publishHeadlessAdvisor({
      status: 'rejected',
      detail: replay.modelIdHash === null
        ? `The ${replay.version} replay model-ID serialization hash is unavailable.`
        : expectedGameCommit === null
          ? `Unsupported SpireNet game profile: captured ${replay.version}/${replay.gitCommit ?? 'unknown'}. Supported profiles are v0.111.1/cc1f9462 (public) and v0.115.0/5b7e59a8 (public-beta).`
          : `Replay profile mismatch: captured ${replay.version}/${replay.gitCommit ?? 'unknown'}, expected ${replay.version}/${expectedGameCommit}.`,
      replayEvents: replay.eventCount,
      comparedFields: 0,
      liveStateMatch: false,
      gameVersion: replay.version,
      gameCommit: replay.gitCommit,
      rngValidation: null
    })
    return
  }

  if (
    !save ||
    save.status !== 'matched' ||
    !save.saveJson ||
    replay.checkpointPresent !== true ||
    replay.checkpointStartTime === null ||
    replay.checkpointActIndex === null ||
    replay.checkpointPlayerCount !== 1 ||
    replay.checkpointHasPreFinishedRoom === null ||
    replay.runStartTime !== replay.checkpointStartTime ||
    save.startTime !== replay.checkpointStartTime ||
    save.actIndex !== replay.checkpointActIndex ||
    save.playerCount !== 1 ||
    save.hasPreFinishedRoom !== replay.checkpointHasPreFinishedRoom
  ) {
    publishHeadlessAdvisor({
      status: 'preparing',
      detail: save?.diag ?? 'Waiting for a single-player save that matches the replay checkpoint metadata.',
      replayEvents: replay.eventCount,
      comparedFields: 0,
      liveStateMatch: null,
      gameVersion: replay.version,
      gameCommit: replay.gitCommit,
      rngValidation: null
    })
    return
  }

  if (replay.version !== 'v0.115.0' || replay.gitCommit !== '5b7e59a8') {
    publishHeadlessAdvisor({
      status: 'unavailable',
      detail: 'The pretrained SpireNet v2.2 policy is pinned to STS2 v0.115.0/5b7e59a8.',
      replayEvents: replay.eventCount,
      comparedFields: 0,
      liveStateMatch: null,
      gameVersion: replay.version,
      gameCommit: replay.gitCommit,
      rngValidation: null,
      confidence: 'uncertain'
    })
    return
  }
  const gameVersion = replay.version
  const gameCommit = replay.gitCommit

  const liveState = buildHeadlessLiveState(raw)
  if (!liveState.ok) {
    publishHeadlessAdvisor({
      status: 'preparing',
      detail: liveState.reason,
      replayEvents: replay.eventCount,
      comparedFields: 0,
      liveStateMatch: null,
      gameVersion: replay.version,
      gameCommit: replay.gitCommit,
      rngValidation: null
    })
    return
  }

  const attemptKey = currentHeadlessRevisionKey()
  if (!attemptKey) return

  // Only an identical revision can reuse advice. A hand diff cannot prove
  // which enemy was hit or how a random effect resolved.
  if (attemptKey === lastHeadlessAttemptKey && headlessAdvisorState.status !== 'preparing') return
  if (headlessAdvisorState.recommendation) {
    publishHeadlessAdvisor({ status: 'preparing', detail: 'Updating turn…' })
  }
  // The host can still offer potions, X-cost cards and choices at zero energy.
  if (liveState.state.current_side !== 1) return

  // Replay deltas are published just before the matching raw poll. Require two
  // distinct, identical raw polls before launching the expensive restore/infer
  // pipeline, preventing a one-poll replay/live-state skew from racing the host.
  if (pollSeq !== undefined && pollSeq > lastHeadlessStabilityPollSeq) {
    lastHeadlessStabilityPollSeq = pollSeq
    if (headlessStabilityCandidateKey === attemptKey) {
      headlessStabilityCandidatePolls++
    } else {
      headlessStabilityCandidateKey = attemptKey
      headlessStabilityCandidatePolls = 1
    }
  }
  if (headlessStabilityCandidateKey !== attemptKey || headlessStabilityCandidatePolls < 2) return

  if (!spireNetHostPool) spireNetHostPool = createSpireNetHostPool()
  if (!spireNetHostPool) {
    publishHeadlessAdvisor({
      status: 'unavailable',
      detail: 'The verified SpireNet host is not installed with this Reliquary build. Run npm run headless:prepare against the currently installed supported game build (v0.111.1 public or v0.115.0 public-beta), then package Reliquary.',
      replayEvents: replay.eventCount,
      comparedFields: 0,
      liveStateMatch: null,
      gameVersion: replay.version,
      gameCommit: replay.gitCommit,
      rngValidation: null
    })
    return
  }

  const policyRuntime = getSpireAdvisorRuntime()
  if (!policyRuntime) {
    publishHeadlessAdvisor({
      status: 'unavailable',
      detail: replay.version === 'v0.115.0'
        ? 'The pretrained SpireNet policy is not ready. Install the v2.2 host and download all six verified checkpoints in the SpireNet tab.'
        : 'The released v2.2 pretrained policies require STS2 v0.115.0/5b7e59a8. This older game profile cannot use those checkpoints.',
      replayEvents: replay.eventCount,
      comparedFields: 0,
      liveStateMatch: null,
      gameVersion: replay.version,
      gameCommit: replay.gitCommit,
      rngValidation: null,
      confidence: 'uncertain'
    })
    return
  }

  const request: SpireNetShadowRequest = {
    op: 'shadow_run',
    mode: 'decision',
    exact_replay: true,
    save_json: save.saveJson,
    replay_actions: [],
    branch_actions: [],
    branch_action_fingerprints: [],
    replay_events: replay.events,
    replay_complete: true,
    replay_event_count: replay.eventCount,
    checkpoint_present: true,
    game_version: replay.version,
    game_commit: replay.gitCommit,
    model_id_hash: replay.modelIdHash,
    replay_header: {
      next_action_id: replay.nextActionId,
      next_checksum_id: replay.nextChecksumId,
      next_hook_id: replay.nextHookId,
      choice_ids: replay.choiceIds,
      reward_ids: replay.rewardIds
    },
    expected_live_state: liveState.state as unknown as Record<string, unknown>,
    expected_obs_hash: 0,
    expected_kind: -1,
    expected_n_actions: -1,
    max_steps: 1
  }

  lastHeadlessAttemptKey = attemptKey
  activeHeadlessAttemptKey = attemptKey
  pendingHeadlessAttemptKey = null
  headlessVerificationInFlight = true
  publishHeadlessAdvisor({
    status: 'verifying',
    detail: 'Replaying the complete live MCR prefix in the v2.2 SpireNet host. The game state and legal actions are checked before policy inference.',
    replayEvents: replay.eventCount,
    comparedFields: 0,
    liveStateMatch: null,
    gameVersion: replay.version,
    gameCommit: replay.gitCommit,
    rngValidation: null,
    recommendation: null,
    alternatives: [],
    searchNodes: 0,
    rootActionsEvaluated: 0,
    rootActionsTotal: 0,
    searchDepth: 0,
    searchBudgetMs: 0,
    searchElapsedMs: 0,
    searchComplete: false,
    confidence: null,
    policyWinProbability: null,
    policyValue: null,
    policyEntropy: null,
    policyModel: null,
    policyModelFile: null,
    policyCharacter: null,
    policyInferenceMs: null
  })

  void (async () => {
    let replayVerified = false
    try {
      const characterId = raw.nGame?.characterId
      if (!characterId) {
        throw new Error('The active player character could not be read from the live game snapshot.')
      }
      publishHeadlessAdvisor({
        status: 'verifying',
        detail: 'Selecting the pretrained ' + characterId + ' checkpoint and its OBS reset flags.',
        replayEvents: replay.eventCount,
        comparedFields: 0,
        liveStateMatch: null,
        gameVersion: replay.version,
        gameCommit: replay.gitCommit,
        rngValidation: null
      })
      const selectedModel = await policyRuntime.selectCharacterModel(characterId)
      if (drawing || shuttingDown || changingHost || policyRuntime !== spireAdvisorRuntime || currentHeadlessRevisionKey() !== attemptKey) return
      request.reset_flags = selectedModel.reset_flags

      const summary = await spireNetHostPool!.run(request)
      if (drawing || shuttingDown || policyRuntime !== spireAdvisorRuntime || currentHeadlessRevisionKey() !== attemptKey) return

      if (summary.status === 'turn_transition') {
        publishHeadlessAdvisor({
          status: 'idle', detail: 'End turn recorded. Waiting for the live round to advance.',
          replayEvents: replay.eventCount, liveStateMatch: false, comparedFields: summary.live_state_fields_compared ?? 0
        })
        return
      }
      const classProofFailure = classStateProofFailure(liveState.state, summary.decision_snapshot?.state)
      const classProof = classProofFailure === null
      const verified = classProof && summary.ok === true &&
        summary.status === 'decision' &&
        summary.live_state_match === true &&
        summary.decision_snapshot !== null &&
        summary.decision_snapshot !== undefined &&
        summary.policy_history !== undefined &&
        summary.trailing_obs !== undefined

      if (!verified) {
        deferFailure(attemptKey, {
          status: 'rejected',
          diagnosticKind: rejectedDiagnosticKind(summary.status, summary.live_state_match, classProofFailure),
          detail: summary.live_state_match === true && classProofFailure
            ? classProofFailure
            : [summary.live_state_detail, summary.detail].find(value => typeof value === 'string' && value.trim().length > 0) ??
              'SpireNet could not verify the reconstructed state and legal-action snapshot. Policy output was not requested.',
          replayEvents: replay.eventCount,
          comparedFields: summary.live_state_fields_compared ?? 0,
          liveStateMatch: summary.live_state_match === true && classProof,
          gameVersion: replay.version,
          gameCommit: replay.gitCommit,
          rngValidation: null,
          confidence: 'uncertain'
        })
        return
      }
      replayVerified = true

      const snapshot = summary.decision_snapshot!
      turnMemory.begin(JSON.stringify([replay.replayToken, characterId, selectedModel.model_file,
        request.reset_flags, liveState.state.round_number, liveState.state.current_side]))
      const rootKey = turnMemory.key(summary)
      const advancedFrom = turnMemory.origin(rootKey)
      const forced = onlyEndTurn(snapshot)
      if (forced) {
        const step = policyStepAtSnapshot(forced, snapshot, policyStep)
        publishHeadlessAdvisor({
          status: 'recommended', detail: 'End turn is the only legal action. No model evaluation needed.',
          liveStateMatch: true, comparedFields: summary.live_state_fields_compared ?? 0,
          rngValidation: 'replayed-not-directly-compared', turnNote: 'End turn', advancedFrom,
          recommendation: { label: step.label, verb: step.verb, cardId: null, targetId: null, score: 0, sequence: [step] },
          alternatives: [], searchDepth: 1, searchComplete: true, rootActionsTotal: 1
        })
        return
      }

      let evaluations = 0
      const infer = (next: SpireNetShadowSummary): Promise<SpireAdvisorInference> => {
        evaluations++
        return policyRuntime.inferReplay(attemptKey, next.policy_history!, next.trailing_obs!, next.decision_hash)
      }
      const cached = turnMemory.get(rootKey)
      if (!cached) publishHeadlessAdvisor({
        status: 'inferring', detail: 'Evaluating the verified live decision.',
        liveStateMatch: true, comparedFields: summary.live_state_fields_compared ?? 0,
        rngValidation: 'replayed-not-directly-compared'
      })
      const inference = cached?.inference ?? await infer(summary)
      if (drawing || shuttingDown || policyRuntime !== spireAdvisorRuntime || currentHeadlessRevisionKey() !== attemptKey) return

      const update = buildPolicyAdvisorUpdate(
        inference,
        summary,
        replay.eventCount,
        summary.live_state_fields_compared ?? 0,
        gameVersion,
        gameCommit
      )
      const pool = spireNetHostPool
      const recommendation = update.recommendation
      const current = (): boolean => !drawing && !shuttingDown && pool === spireNetHostPool &&
        policyRuntime === spireAdvisorRuntime && currentHeadlessRevisionKey() === attemptKey
      if (!current()) return
      if (recommendation && pool) {
        if (!rootKey) update.detail = 'Repair SpireNet to enable cached lines and updated potion matching. ' + update.detail
        turnMemory.remember(rootKey, summary.decision_snapshot!, inference)
        const openings = distinctOpenings(inference, summary.decision_snapshot!)
        let primary = recommendation
        const alternatives = [...(update.alternatives ?? [])]
        let note = 'Planning…'
        let complete = false
        for (const [line, opening] of openings.entries()) {
          if (!current()) return
          // The primary line gets priority. Speculate only two plays beyond
          // each other opening, and only while the same decision is live.
          if (line === 1) {
            if (summary.branch_depth !== 0 || !rootKey) break
            if (!cached) await new Promise(resolve => setTimeout(resolve, 300))
            if (!current()) return
          }
          await planTurn(request, summary, opening.action, policyStep, branch => pool.run(branch),
            infer, current, (sequence, turnNote, searchComplete) => {
              if (line === 0) {
                primary = withTurnPreview(recommendation, sequence, turnNote, searchComplete)
                note = turnNote
                complete = searchComplete
              } else {
                alternatives[line - 1] = withTurnPreview(alternatives[line - 1]!, sequence, turnNote, searchComplete)
              }
              publishHeadlessAdvisor({
                ...update, advancedFrom,
                detail: (cached ? 'Reused verified prediction' : 'New decision') + ' · ' + evaluations +
                  ' new predictions (including previews). ' + update.detail,
                recommendation: primary, alternatives: alternatives.slice(),
                turnNote: rootKey ? note : 'Repair SpireNet for cached lines', searchComplete: complete, searchDepth: primary.sequence.length,
                searchNodes: primary.sequence.length - 1
              })
            }, turnMemory, line, !!cached && line > 0)
        }
        if (!current()) return
      } else publishHeadlessAdvisor(update)
      telemetry.capture('pretrained_spirenet_policy_result', {
        status: update.status,
        replay_events: replay.eventCount,
        compared_fields: summary.live_state_fields_compared ?? 0,
        model: inference.model ?? null,
        model_file: inference.model_file ?? null,
        model_character: inference.model_character ?? inference.frame_character ?? null,
        top_action: update.recommendation?.label ?? null,
        top_probability: update.recommendation?.probability ?? null,
        pwin: inference.pwin ?? null,
        value: inference.value ?? null,
        entropy: inference.entropy ?? null,
        inference_ms: inference.infer_ms ?? null
      })
    } catch (error) {
      if (drawing || shuttingDown || policyRuntime !== spireAdvisorRuntime || currentHeadlessRevisionKey() !== attemptKey) return
      deferFailure(attemptKey, {
        status: 'error',
        detail: error instanceof Error ? error.message : String(error),
        replayEvents: replay.eventCount,
        comparedFields: replayVerified ? (headlessAdvisorState.comparedFields ?? 0) : 0,
        liveStateMatch: replayVerified ? true : false,
        gameVersion: replay.version,
        gameCommit: replay.gitCommit,
        rngValidation: replayVerified ? 'replayed-not-directly-compared' : null,
        confidence: 'uncertain'
      })
    } finally {
      await policyRuntime.endReplay(attemptKey)
      headlessVerificationInFlight = false
      activeHeadlessAttemptKey = null
      pendingHeadlessAttemptKey = null
      tryVerifyLatestCombat()
    }
  })()
}


/**
 * The run journal. The store owns persistence, the recorder owns meaning, and
 * both are constructed here because both need things only the app can answer:
 * the userData directory, the single-instance lock (a second process must never
 * write the same catalog), and the real clocks.
 *
 * Constructed eagerly but *idle*: `recorder.start()` — which runs the
 * rebuild-by-scan — is deliberately deferred to after the dashboard has
 * painted, and sightings observed before it finishes are held rather than acted
 * on (audit A10). A held sighting costs nothing: the next poll 250 ms later
 * carries the same facts.
 */
/**
 * Draft-advice replays for the post-run review, on the provider's own advisor.
 *
 * `ready()` is the politeness gate: no provider means no client (stub mode, or
 * a launch where scry never came up), and a cooling endpoint means the shared
 * `codexHttp` has just been rate-limited — replaying into that would spend a
 * request to be told no, and would do it while the live overlay needs the same
 * endpoint. Either way the pipeline records the offer as ungraded and stays
 * `partial`, which the user can upgrade with one click later.
 */
const journalAdvisor: AnalysisAdvisor = {
  ready: () => !!scryProvider && !codexHttp.cooling('/api/draft-advice'),
  advise: async (deck, offered) => {
    const client = scryProvider?.codexClient
    if (!client) return null
    return client.advise(deck, offered)
  }
}

/**
 * The character-sliced metrics table, through the compendium — which means a
 * 30-minute cache the Codex tab has usually filled already, and one shared
 * in-flight request when it has not. `fetchedAt` travels with the answer so the
 * pipeline can tell a real request from a cache hit and count only the former
 * against its budget.
 */
const journalMetrics: AnalysisMetricsSource = {
  cards: async ({ character, bracket }): Promise<MetricsAnswer | null> => {
    const payload = await compendium.metrics({
      kind: 'cards',
      bracket: isCodexBracket(bracket) ? bracket : 'all',
      character
    })
    const table = payload.data
    if (!table) return null
    return {
      bracket: table.bracket,
      character: table.character,
      totalRuns: table.total_runs,
      characterRuns: table.character_runs,
      rows: table.rows,
      apiVersion: payload.apiVersion,
      fetchedAt: payload.fetchedAt
    }
  }
}

function wireJournal(): void {
  runStore = new RunStore({
    baseDir: resolveRunsDir(app.getPath('userData')),
    hasLock,
    onIssue: (key, severity, props, err) => telemetry.issue(key, severity, props, err)
  })
  // The post-run pipeline. Both of its network legs are *adapters* onto things
  // that already exist — the provider's advisor and the compendium's cache — so
  // the analysis can never open a second connection to spire-codex.com or count
  // the 15-req/min budget from its own corner.
  analysis = new AnalysisRunner({
    store: runStore,
    advisor: journalAdvisor,
    metrics: journalMetrics,
    onIssue: (key, severity, props, err) => telemetry.issue(key, severity, props, err),
    onEvent: (name, props) => telemetry.capture(name, props),
    onStatus: (id, status) => pushJournal({ kind: 'analysis', id, status }),
    onCatalog: (entries) => pushJournal({ kind: 'catalog', entries })
  })
  recorder = new RunRecorder({
    store: runStore,
    // Only in stub mode, and only so the scripted demo can compress its ~20
    // minutes into a few seconds of real time with internally consistent
    // timestamps. Un-engaged the clock *is* `Date.now`/`hrtime`, and in live
    // mode it is not constructed at all.
    ...(demoClock ? { now: demoClock.now, monotonic: demoClock.monotonic } : {}),
    onIssue: (key, severity, props, err) => telemetry.issue(key, severity, props, err),
    onEvent: (name, props) => telemetry.capture(name, props),
    onCurrentRun: (value) => emitSnapshot({ key: 'journal.currentRun', value }),
    onCatalog: (entries) => pushJournal({ kind: 'catalog', entries }),
    // A run closes; the review starts. Queued rather than awaited: the recorder
    // is on the poll path and must never wait for a network round trip.
    onRunClosed: (id) => {
      analysis?.enqueue(id)
      // The game writes its history file within seconds of the run ending; the
      // debounce inside `schedule` is what turns "closed, then a watch event,
      // then another" into one sweep.
      saveScribe?.schedule('run-closed')
    },
    // A quit to menu looks exactly like an abandon until the save file says
    // which it was, so the sweep runs on both.
    onRunSuspended: () => saveScribe?.schedule('run-suspended')
  })
  // Read-only toward `SlayTheSpire2\`, and pointed at nothing at all in a stub
  // or capture process — the same rule `resolveRunsDir` applies to the archive
  // itself, for the same reason: a synthetic journal must never end up holding
  // a real run's ledger.
  saveScribe = new SaveScribe({
    store: runStore,
    appDataDir: app.getPath('appData'),
    steamDir: process.env['ProgramFiles(x86)']
      ? join(process.env['ProgramFiles(x86)']!, 'Steam')
      : null,
    onIssue: (key, severity, props, err) => telemetry.issue(key, severity, props, err),
    onEvent: (name, props) => telemetry.capture(name, props),
    onCatalog: (entries) => pushJournal({ kind: 'catalog', entries }),
    // A merged run's review is out of date by construction: it just gained an
    // outcome, a floor ledger and a relic list it did not have.
    onMerged: (id) => analysis?.enqueue(id)
  })
  // Seed the key so a dashboard that opens before any run still learns the
  // answer ("no run in progress") through the ordinary RequestState replay.
  emitSnapshot({ key: 'journal.currentRun', value: null })
}

function pushJournal(message: JournalPushMessage): void {
  broadcast(IPC.JournalPush, message)
}

function wireScry(): void {
  emitSnapshot({ key: 'sts2.headlessAdvisor', value: headlessAdvisorState })
  scryProvider = new Sts2ScryProvider({
    emit: emitSnapshot,
    onCombatReplay: (replay, save) => {
      // Replay publication happens before the raw snapshot callback for the
      // same reader poll. Never verify here: doing so can pair this replay
      // prefix with the previous poll's combat state when the event count has
      // not changed. onRaw installs the matching raw snapshot and is the only
      // entry point allowed to start live-state verification.
      latestLiveCombatCheckpoint = { replay, save }
      if (
        save?.status === 'matched' &&
        replay.replayToken !== null &&
        replay.replayToken !== lastCheckpointTelemetryToken
      ) {
        lastCheckpointTelemetryToken = replay.replayToken
        telemetry.capture('combat_replay_checkpoint_matched', {
          replay_events: replay.eventCount,
          checkpoint_players: replay.checkpointPlayerCount,
          checkpoint_act: replay.checkpointActIndex
        })
      }
      if (replay.status === 'inactive') {
        handSettlement.reset()
        drawing = false
        pendingFailure.clear()
        turnMemory.begin('')
        latestLiveCombatCheckpoint = null
        lastCheckpointTelemetryToken = null
        latestRawCombatSnapshot = null
        lastHeadlessAttemptKey = null
        headlessStabilityCandidateKey = null
        headlessStabilityCandidatePolls = 0
        publishHeadlessAdvisor({ status: 'idle', detail: 'Waiting for combat.' })
      }
    },
    // The journal's real input: every poll, as read. Guarded inside the
    // provider, so a throw in here cannot cost the overlay a frame.
    onCapturePhase:(phase,value)=>coopTrial.record(phase,value,performance.now()),
    onRaw: (raw: RawSnapshot, ctx: RawTapContext, replayCheckpoint) => {
      // The provider supplies the replay accumulator and matched save paired
      // with this exact reader message. Never use the independently published
      // onCombatReplay value here: its async save callback can advance between
      // raw polls and create a replay/live-state pair from different moments.
      latestLiveCombatCheckpoint = replayCheckpoint
      latestRawCombatSnapshot = replayCheckpoint?.verifiedCoopReplay
        ? {...raw,combatReplay:replayCheckpoint.verifiedCoopReplay} : raw
      if(raw.trialTimings)for(const [phase,value] of Object.entries(raw.trialTimings))coopTrial.record(phase,value,performance.now())
      recorder?.observe(raw, ctx)
      tryVerifyLatestCombat(ctx.seq)
    },
    onRawSignal: (signal: RawTapSignal) => recorder?.onSignal(signal),
    // The compendium's own cached card catalog (disk-backed, 7-day TTL), so
    // card metadata costs no extra Codex request on a warm start.
    loadCodexCards: async () => {
      const payload = await compendium.catalog('cards')
      if (!('data' in payload) || !Array.isArray(payload.data)) return null
      return { rows: payload.data as unknown[], stale: 'stale' in payload && payload.stale === true }
    },
    onProcess: (state: ProcessState) => {
      recorder?.onProcess(state)
      const was = processState
      processState = state
      if (was.detected !== state.detected) {
        telemetry.capture('game_process', {
          detected: state.detected,
          pid_present: state.pid != null,
          has_bounds: !!state.bounds
        })
      }
      if (state.detected && !state.bounds) {
        telemetry.issue('game_bounds_missing', 'warn', { pid_present: state.pid != null })
      }
      trackerState = {
        attached: state.detected && !!state.bounds,
        bounds: state.bounds,
        target: GAME_LABEL
      }
      if (state.detected && state.bounds) {
        telemetry.guard('overlay_apply_bounds', () => overlay.applyBounds(state.bounds!), undefined, {
          bounds: state.bounds
        })
      }
      broadcast(IPC.Tracker, trackerState)
      pushDiagnostics()
    }
  }, app.getPath('appData'))
  scryProvider.setCoopSnapshotEnabled(settingsStore?.get().enableCombatAdvisor===true)
  scryProvider.start()
}

function wireStub(): void {
  emitSnapshot({ key: 'sts2.headlessAdvisor', value: headlessAdvisorState })
  stub = new Sts2Stub(emitSnapshot)
  stub.start()
}

/**
 * The stub's other half: a scripted run fed to the *real* recorder through the
 * same `observe`/`onProcess` surface the provider's raw tap uses.
 *
 * Started after `recorder.start()` — the rebuild-by-scan has to have finished,
 * because sightings before it are held (audit A10) and the demo's first three
 * polls would simply be dropped. It seeds an empty stub archive and otherwise
 * stands down: a demo that appended a fourth copy of itself on every dev launch
 * would be indistinguishable from a recorder bug.
 */
function startJournalDemo(): void {
  if (!demoClock || !recorder || !runStore || journalDemo) return
  const existing = runStore.list().length
  if (existing > 0 && process.env['SPECTRA_JOURNAL_DEMO'] !== '1') {
    console.log(
      `[spectra] journal demo skipped — ${existing} run(s) already in ${runStore.dir} ` +
        '(SPECTRA_JOURNAL_DEMO=1 replays it anyway)'
    )
    return
  }
  journalDemo = new JournalDemoDriver({
    recorder,
    clock: demoClock,
    log: (line) => console.log(`[spectra:journal-demo] ${line}`)
  })
  void journalDemo.start()
}

function wireIpc(): void {
  /**
   * Wrap an IPC handler so a bad payload from a renderer degrades that one
   * message instead of throwing out of the ipcMain dispatcher, where it would
   * surface as an uncaughtException with no indication of which channel caused it.
   */
  const on = (channel: string, fn: (e: Electron.IpcMainEvent, ...a: never[]) => void): void => {
    ipcMain.on(channel, (e, ...args) => {
      telemetry.guard(`ipc:${channel}`, () => fn(e, ...(args as never[])), undefined, { channel })
    })
  }

  /**
   * The invoke/response twin of `on`. Same reasoning — a throw must not escape
   * the dispatcher — but the failure mode differs: an unguarded rejection here
   * reaches the renderer as "Error invoking remote method '<channel>'", which
   * names the pipe and hides the cause. The fallback is a value the caller can
   * actually render.
   */
  const handle = <A extends unknown[], R>(
    channel: string,
    fn: (...args: A) => Promise<R>,
    fallback: R
  ): void => {
    ipcMain.handle(channel, (_e, ...args) =>
      telemetry.guardAsync(`ipc:${channel}`, () => fn(...(args as A)), fallback, { channel })
    )
  }

  on(IPC.SetInteractive, (_e, interactive: boolean) => {
    overlay.setInteractive(!!interactive)
  })

  // Renderer-side errors and events. Renderers have no network access of their
  // own, so main is the single egress point for everything reported.
  on(IPC.Telemetry, (_e, ev: RendererTelemetryEvent) => {
    if (!ev || typeof ev.name !== 'string') return
    const base = { surface: ev.surface, ...(ev.props ?? {}) }
    if (ev.kind === 'crumb') {
      telemetry.crumb(`renderer:${ev.surface}`, `${ev.name} ${ev.message ?? ''}`)
    } else if (ev.kind === 'event') {
      telemetry.capture(ev.name, base)
    } else {
      telemetry.issue(`renderer:${ev.name}`, 'error', {
        ...base,
        error_message: ev.message,
        error_stack: ev.stack,
        component_stack: ev.componentStack
      })
    }
  })
  on(IPC.RequestState, (e) => {
    const wc = e.sender
    for (const [key, value] of lastState.entries()) {
      wc.send(IPC.Data, { key, value } as KeyedSnapshot)
    }
    wc.send(IPC.Tracker, trackerState)
    wc.send(IPC.Diagnostics, diagnostics())
    // Replay retained log history and current window state to this window.
    const history = logHistory()
    if (history.length) wc.send(IPC.Log, history)
    if (updater) wc.send(IPC.Update, updater.current)
    if (spireNetManager) wc.send(IPC.SpireNetStatus, spireNetManager.snapshot())
    dashboard.emitMaximized()
  })
  on(IPC.SetScenario, (_e, scenario: StubScenario) => {
    stub?.setScenario(scenario)
    pushDiagnostics()
  })

  handle<[], SpireNetRuntimeState>(
    IPC.SpireNetStatusRequest,
    async () => spireNetManager?.snapshot() ?? unavailableSpireNetState(),
    unavailableSpireNetState()
  )
  const changeHost = async (chooseDirectory: boolean): Promise<SpireNetRuntimeState> => {
    const manager = spireNetManager
    if (!manager) return unavailableSpireNetState()
    if (changingHost || shuttingDown) return manager.snapshot()
    turnMemory.begin('')
    pendingFailure.clear()
    changingHost = true
    try {
      await Promise.all([spireNetHostPool?.dispose(),multiplayerHostPool?.dispose()])
      spireNetHostPool = null
      multiplayerHostPool = null
      multiplayerLastKey=null
      multiplayerStableKey=null
      multiplayerStablePolls=0
      await disposeSpireAdvisorRuntimeAndWait()
      if (shuttingDown) return manager.snapshot()
      return await (chooseDirectory ? manager.chooseGameDirectory() : manager.installOrRepair())
    } finally {
      changingHost = false
      lastHeadlessAttemptKey = null
      tryVerifyLatestCombat()
    }
  }
  handle<[], SpireNetRuntimeState>(
    IPC.SpireNetInstall, () => changeHost(false), unavailableSpireNetState()
  )
  handle<[], SpireNetRuntimeState>(
    IPC.SpireNetChooseGameDir, () => changeHost(true), unavailableSpireNetState()
  )
  handle<[], SpireNetRuntimeState>(
    IPC.SpireNetDownloadModels,
    async () => {
      if (!spireNetManager) return unavailableSpireNetState()
      return spireNetManager.downloadModels()
    },
    unavailableSpireNetState()
  )
  on(IPC.SetSettings, (_e, patch: Partial<Sts2Settings>) => {
    // Single owner for both live and stub modes; persists + re-emits so toggles
    // actually take effect during real play and survive relaunch.
    if (!settingsStore) return
    // Revoke immediately before persisting a disable (even a write failure
    // can produce a log event), and apply the persisted setting before capture.
    if (patch?.enableTelemetry === false) telemetry.setOptOut(true)
    const next = settingsStore.patch(patch)
    if(patch.enableCombatAdvisor!==undefined){
      scryProvider?.setCoopSnapshotEnabled(!coopTrial.locked&&next.enableCombatAdvisor)
      if(!next.enableCombatAdvisor)stopAdvisorComputation()
      else tryVerifyLatestCombat()
    }
    telemetry.setOptOut(!next.enableTelemetry)
    telemetry.capture('settings_changed', { keys: Object.keys(patch ?? {}), patch })
    emitSnapshot({ key: 'sts2.settings', value: next })
  })
  on(IPC.UpdateAction, (_e, cmd: UpdateCommand) => {
    switch (cmd?.action) {
      case 'download':
        void updater?.download(cmd.version)
        break
      case 'install':
        updater?.install()
        break
      case 'cancel':
        updater?.cancel()
        break
      default:
        void updater?.check()
    }
  })

  on(IPC.WindowControl, (_e, action: WindowAction) => {
    dashboard.control(action)
  })

  // The Codex compendium. Lazy on purpose: nothing here touches the network
  // until a renderer asks, so a cold or unreachable spire-codex.com costs the
  // launch nothing. The service resolves `{error}` rather than rejecting, so
  // the fallbacks below only fire if the service itself is missing.
  handle(IPC.CodexCatalog, (kind: CodexCatalogKind) => compendium.catalog(kind), {
    error: 'compendium unavailable'
  })
  handle(IPC.CodexMetrics, (query: MetricsQuery) => compendium.metrics(query), {
    error: 'compendium unavailable'
  })
  handle(IPC.CodexRefresh, (kind: CodexCatalogKind) => compendium.refresh(kind), undefined)

  // ── the run journal ──
  // Same contract as the codex block: resolve `{data}` or `{error}`, never
  // reject. The fallbacks below are what a renderer sees if the guard itself
  // trips, which is why they are messages rather than empty successes — an
  // Archive that cannot tell "no runs" from "the journal is broken" lies.
  const journalUnavailable = 'journal unavailable'
  const withStore = async <T>(
    fn: (store: RunStore) => Promise<T> | T
  ): Promise<JournalResult<T>> => {
    if (!runStore) return { error: journalUnavailable }
    try {
      return { data: await fn(runStore) }
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) }
    }
  }

  handle<[], JournalResult<CatalogEntry[]>>(
    IPC.JournalList,
    () => withStore((store) => store.list()),
    { error: journalUnavailable }
  )
  handle<[string], JournalResult<RunFile>>(
    IPC.JournalGet,
    (id) =>
      withStore(async (store) => {
        const run = await store.getRun(id)
        if (!run) throw new Error(`run ${id} not found`)
        return run
      }),
    { error: journalUnavailable }
  )
  handle<[string], JournalResult<boolean>>(
    IPC.JournalDelete,
    (id) =>
      withStore(async (store) => {
        const deleted = await store.delete(id)
        if (deleted) pushJournal({ kind: 'catalog', entries: store.list() })
        return deleted
      }),
    { error: journalUnavailable }
  )
  // Clears the prior review, queues the run, and resolves the moment it is
  // queued — the pipeline can take minutes (ten replays spaced 4.5 s apart) and
  // its progress reaches the open report as `journal:push` instead.
  handle<[string], JournalResult<AnalysisStatus>>(
    IPC.JournalReanalyze,
    (id) =>
      withStore(async () => {
        if (!analysis) throw new Error(journalUnavailable)
        return analysis.reanalyze(id)
      }),
    { error: journalUnavailable }
  )
  // "Export JSON" in the report header. The run file itself is inside userData
  // where nobody browses, so this writes a copy where the user actually looks
  // and hands back the path for the confirmation line.
  handle<[string], JournalResult<{ path: string; bytes: number }>>(
    IPC.JournalExport,
    (id) =>
      withStore(async (store) => {
        const run = await store.getRun(id)
        if (!run) throw new Error(`run ${id} not found`)
        const text = serializeRun(run)
        const path = join(app.getPath('downloads'), `reliquary-run-${id}.json`)
        await writeFile(path, text, 'utf8')
        telemetry.capture('journal_exported', { bytes: text.length })
        return { path, bytes: Buffer.byteLength(text) }
      }),
    { error: journalUnavailable }
  )
  handle<[{ id: string; resolution: AmbiguityResolution }], JournalResult<{ id: string; merged: boolean }>>(
    IPC.JournalResolveAmbiguity,
    (payload) =>
      withStore(async () => {
        if (!recorder) throw new Error(journalUnavailable)
        if (!payload || typeof payload.id !== 'string') throw new Error('bad payload')
        if (payload.resolution !== 'fresh' && payload.resolution !== 'resumed') {
          throw new Error('resolution must be "fresh" or "resumed"')
        }
        return recorder.resolveAmbiguity(payload.id, payload.resolution)
      }),
    { error: journalUnavailable }
  )

  // Deliberately an allow-list, not a generic opener: a compromised renderer
  // must not be able to launch arbitrary URLs (or file paths) via the shell.
  const EXTERNAL_LINKS = new Set([
    'https://github.com/ProjectBarks/reliquary',
    'https://github.com/YuuLuo/spirenet',
    'https://github.com/YuuLuo/spire-advisor',
    // Attribution: every number in the Codex tab is community data from here,
    // and "view the source" has to be a real link, not a footnote.
    'https://spire-codex.com'
  ])
  /**
   * The codex tab deep-links every entity's page (/cards/{id}, /relics/{id},
   * /potions/{id}) — 900+ exact Set entries would just restate "same origin",
   * so spire-codex.com is allowed by origin instead. Parsed, not prefix-matched:
   * "https://spire-codex.com.evil.tld/…" must not pass.
   */
  const isSpireCodexLink = (url: string): boolean => {
    try {
      return new URL(url).origin === 'https://spire-codex.com'
    } catch {
      return false
    }
  }
  on(IPC.OpenExternal, (_e, url: string) => {
    if (EXTERNAL_LINKS.has(url) || isSpireCodexLink(url)) void shell.openExternal(url)
  })
}

/**
 * Dev-only screenshot capture for the README. Run with SPECTRA_STUB=1 and
 * SPECTRA_CAPTURE=<dir>: captures the dashboard plus the overlay in combat +
 * reward stub scenarios (on a dark backdrop, since the overlay is transparent),
 * then quits.
 */
const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * Wait for the post-run review to settle, so the report is photographed with
 * its findings rather than mid-`pending`. In stub mode there is no advisor and
 * usually no metrics table either, so this resolves as `partial` — the honest
 * state, and the one the screenshot should show.
 */
async function journalIdle(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    const pending = (runStore?.list() ?? []).filter((e) => e.analysisStatus === 'pending')
    if (!pending.length) return
    await delay(250)
  }
}

async function captureScreens(dir: string): Promise<void> {
  const ov = overlay.browserWindow
  const dash = dashboard.browserWindow
  if (!ov || !dash) return
  const ready = (w: BrowserWindow): Promise<void> =>
    w.webContents.isLoading()
      ? new Promise((r) => w.webContents.once('did-finish-load', () => r()))
      : Promise.resolve()
  await Promise.all([ready(ov), ready(dash)])
  // The Journal's views are only worth a screenshot once the scripted stub run
  // has played out; the driver finishes in a few seconds, but "a few" is not a
  // number this rig should guess at. Capped, so a driver that never resolves
  // costs a late screenshot rather than a hung capture run.
  // The demo is started by `startJournalDemo()`, which runs after the deferred
  // `recorder.start()` — i.e. *after* this function has already begun. Reading
  // `journalDemo` here once therefore found null and photographed the Journal
  // mid-script, whichever run happened to be live at second seven. Wait for the
  // driver to exist before waiting for it to finish.
  if (journalDemoWanted()) {
    for (let i = 0; i < 80 && !journalDemo; i++) await delay(250)
  }
  if (journalDemo) {
    await Promise.race([journalDemo.done, delay(90_000)])
    await runStore?.flush()
    await journalIdle()
  }
  await delay(2800) // let webfonts, stub data, and intro animations settle
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'dashboard.png'), (await dash.webContents.capturePage()).toPNG())
  // Optional route walk: SPECTRA_CAPTURE_ROUTES="/codex/browse/cards,/codex/meta/tiers"
  // captures the dashboard at each hash route (filename derived from the route).
  // Exists for verifying multi-view features (the codex tab) without hand-driving
  // the window; harmless when unset.
  const routes = (process.env['SPECTRA_CAPTURE_ROUTES'] ?? '')
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean)
  for (const route of routes) {
    await dash.webContents.executeJavaScript(`window.location.hash = ${JSON.stringify(route)}`)
    await delay(2200) // route render + remote art
    const name = route.replace(/^[#/]+/, '').replace(/[^a-z0-9]+/gi, '-').replace(/-+$/, '')
    writeFileSync(join(dir, `dash-${name || 'root'}.png`), (await dash.webContents.capturePage()).toPNG())
  }
  await ov.webContents.insertCSS(
    '.sts2-overlay{background:radial-gradient(120% 90% at 50% 0%,#241a33,#140f1c 60%,#0c0910)}'
  )
  for (const [scenario, file] of [
    ['combat', 'overlay-combat.png'],
    ['reward', 'overlay-reward.png']
  ] as const) {
    stub?.setScenario(scenario)
    await delay(1600)
    writeFileSync(join(dir, file), (await ov.webContents.capturePage()).toPNG())
  }
  console.log(`[spectra] captured screenshots → ${dir}`)
  app.quit()
}

// Single-instance lock: focus the existing window instead of launching a second
// overlay + scry connection that would fight over the same game. A capture run
// is exempt (it's a short-lived one-shot alongside the real instance).
const devStubEarly = (): boolean => !!process.env['SPECTRA_STUB']

const hasLock = process.env['SPECTRA_CAPTURE'] ? true : app.requestSingleInstanceLock()
if (!hasLock) {
  // Nothing is reported from here. This runs at module load, before
  // `telemetry.init()` — the client does not exist yet, so the old
  // `capture('second_instance_exit')` here was dead code, and PostHog confirms
  // it: 16 `second_instance_focus` events ingested, zero `second_instance_exit`.
  // The surviving instance already reports the same fact with more context.
  app.quit()
}
app.on('second-instance', () => {
  const win = dashboard.browserWindow
  telemetry.capture('second_instance_focus', {
    dashboard_recreated: !win,
    // A dashboard-less process should not exist any more (closing it quits the
    // app), so a recreate here means the quit failed — the same regression the
    // lifecycle watchdog reports. Recovering is still better than a dead icon.
    game_detected: usingScry && processState.detected,
    headless_ms: lifecycle.headlessMs()
  })
  if (win) {
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    return
  }
  // Only reachable if a quit failed to take. Recreate the dashboard so the
  // launch does something visible rather than reading as "won't launch".
  if (!app.isReady()) return
  const created = dashboard.create()
  lifecycle.dashboardOpened()
  dashboard.load(process.env['ELECTRON_RENDERER_URL'])
  created.webContents.once('did-finish-load', () => {
    if (created.isDestroyed()) return
    created.show()
    created.focus()
  })
})

if (hasLock)
  app.whenReady().then(async () => {
  // Load settings before creating the reporter or enqueueing its launch event.
  settingsStore = new SettingsStore()
  telemetry.init(!settingsStore.get().enableTelemetry)
  telemetry.setContext({ hwa_disabled: gpuAccelerationDisabled() })
  installAppTelemetry()

  // No default Electron application menu on a frameless companion app.
  Menu.setApplicationMenu(null)
  globalShortcut.register('CommandOrControl+Shift+F9',()=>void showTrial())
  globalShortcut.register('CommandOrControl+Shift+F10',()=>void finishTrial('freeze'))
  // Capture main-process console output for the in-app Logs tab, then stream new
  // lines to every window. History is replayed per-window on RequestState.
  installLogCapture()
  setLogSink((line) => broadcast(IPC.Log, [line]))

  // Recover from GPU/renderer crashes (the transparent-window device-loss kill).
  installGpuCrashGuard()

  // SpireNet setup is owned by Reliquary. Its game-specific host is built into
  // userData from the user's own local game assemblies, never from bundled game files.
  spireNetManager = new SpireNetManager(
    app.getPath('userData'),
    process.resourcesPath,
    app.getAppPath(),
    app.isPackaged,
    (state) => broadcast(IPC.SpireNetStatus, state)
  )
  try {
    await spireNetManager.initialize()
  } catch (error) {
    console.error('[SpireNet] Could not inspect the installed game or host.', error)
    telemetry.issue('spirenet_initialize_failed', 'error', {}, error)
  }

  // Windows taskbar identity (grouping + correct icon/notifications).
  app.setAppUserModelId('me.brandonbarker.reliquary')

  // The native binary is deliberately NOT loaded here. It lives in the forked
  // reader process, so a segfault inside it cannot take this process — and
  // therefore the windows, the overlay and the crash reporter — down with it.
  // Its load status arrives from the child instead.
  telemetry.setContext({ mode: devStubEarly() ? 'stub' : 'live' })
  // Live is the default. Stub is a developer-only flag, never a silent fallback:
  // if the native module can't load we still run live so the dashboard surfaces
  // the real error instead of masking it with fake data.
  const devStub = devStubEarly()
  usingScry = !devStub
  if (devStub) {
    console.log('[spectra] SPECTRA_STUB dev flag set; using stub data (scenario switcher active).')
  } else {
    console.log('[spectra] live mode; the reader process reports its own status.')
  }

  const devUrl = process.env['ELECTRON_RENDERER_URL']

  const t0 = Date.now()
  const watchLoad = (label: string, win: BrowserWindow | null): void => {
    if (!win) {
      telemetry.issue('window_create_failed', 'fatal', { window: label })
      return
    }
    const timer = setTimeout(
      () => telemetry.issue('window_load_stalled', 'error', { window: label, waited_ms: 15_000 }),
      15_000
    )
    win.webContents.once('did-finish-load', () => {
      clearTimeout(timer)
      telemetry.capture('window_ready', { window: label, ms: Date.now() - t0 })
    })
  }

  dashboard.create()
  lifecycle.dashboardOpened()
  // Armed for the whole session, not just after a close: a dashboard lost any
  // other way (a renderer kill, a future refactor) must be caught too.
  lifecycle.start()
  dashboard.load(devUrl)
  watchLoad('dashboard', dashboard.browserWindow)
  dashboard.browserWindow?.webContents.once('did-finish-load', () => dashboard.show())

  overlay.create()
  overlay.load(process.env['SPECTRA_MOCK'] ? '/mock/tracker' : '/overlay/sts2', devUrl)
  watchLoad('overlay', overlay.browserWindow)
  overlay.browserWindow?.webContents.once('did-finish-load', () => {
    overlay.show()
    pushDiagnostics()
  })

  // Before the provider, so the raw tap has something to hand its polls to.
  wireJournal()
  if (usingScry) wireScry()
  else wireStub()
  wireIpc()

  // The rebuild-by-scan runs off the startup path (audit A10): parsing every
  // run file before the first window paints is how a journal feature becomes a
  // launch regression. Nothing is lost by waiting — the game cannot start a run
  // faster than this, and a sighting arriving early is simply held.
  //
  // Held, though, means *not recorded*, so this must not depend on a window
  // that might never finish loading: the backstop fires regardless.
  let journalStarted = false
  const startJournal = (): void => {
    if (journalStarted) return
    journalStarted = true
    void recorder
      ?.start()
      // Only after the scan: the pipeline's own resume sweep reads the catalog,
      // and before the scan the catalog is whatever the last launch left.
      .then(() => analysis?.start())
      // Last, and deliberately: the first sweep reads the whole history
      // directory and matches it against a catalog that has to exist first.
      // Nothing awaits its result — a merge that lands a second later reaches
      // an open Archive as a `journal:push` like any other change.
      .then(() => saveScribe?.start())
      // Stub mode only, and a no-op everywhere else.
      .then(() => startJournalDemo())
      .catch((err) => {
        telemetry.issue('journal_start_failed', 'error', {}, err)
      })
  }
  if (dashboard.browserWindow) {
    dashboard.browserWindow.webContents.once('did-finish-load', startJournal)
    setTimeout(startJournal, 20_000).unref?.()
  } else {
    startJournal()
  }

  // Seed the renderer with persisted settings (single owner; both modes).
  emitSnapshot({ key: 'sts2.settings', value: settingsStore.get() })

  // Updates from GitHub Releases, strictly user-driven: this only CHECKS on
  // its own, so the UI can announce a new version. Downloading and installing
  // happen exclusively on click, and any listed version can be chosen.
  updater = new UpdateManager((state) => broadcast(IPC.Update, state))
  updater.start()

  const tried: string[] = []
  for (const accel of HIDE_OVERLAY_ACCELERATORS) {
    tried.push(accel)
    if (telemetry.guard('hotkey_register', () => globalShortcut.register(accel, toggleOverlayHidden), false)) {
      hideOverlayAccelerator = accel
      break
    }
  }
  if (!hideOverlayAccelerator) {
    console.warn(
      `[spectra] no hide-overlay hotkey could be registered (tried ${tried.join(', ')}); all are taken by other apps.`
    )
    telemetry.issue('hotkey_register_failed', 'warn', { tried })
  } else {
    console.log(`[spectra] hide-overlay hotkey: ${hideOverlayAccelerator}`)
    if (hideOverlayAccelerator !== HIDE_OVERLAY_ACCELERATORS[0]) {
      telemetry.capture('hotkey_fallback_used', { accelerator: hideOverlayAccelerator, tried })
    }
  }
  pushDiagnostics()

  const captureDir = process.env['SPECTRA_CAPTURE']
  if (captureDir) void captureScreens(captureDir)
}).catch((err) => {
  console.error('[spectra] startup failed', err)
  telemetry.issue('startup_failed', 'fatal', {}, err)
})

let shutdownComplete = false

// `app.quit()` closes every window on its way out, and the dashboard's `closed`
// handler is the user-intent signal for the whole lifecycle. Latch the quit
// first so a teardown close is not counted as "the user closed the dashboard",
// which would both double-count the metric and re-enter quit.
app.on('before-quit', () => lifecycle.markQuitting())

app.on('will-quit', (e) => {
  if (shutdownComplete) return
  e.preventDefault()
  if (shuttingDown) return
  shuttingDown = true
  const finish = (): void => {
    if (shutdownComplete) return
    shutdownComplete = true
    app.quit()
  }
  const deadline = setTimeout(finish, 10_000)
  globalShortcut.unregisterAll()
  lifecycle.dispose()
  const workers = [
    scryProvider?.stop(),
    spireNetHostPool?.dispose(),
    multiplayerHostPool?.dispose(),
    disposeSpireAdvisorRuntimeAndWait(),
    spireNetManager?.dispose()
  ]
  spireNetHostPool = null
  multiplayerHostPool = null
  stub?.stop()
  journalDemo?.stop()
  updater?.stop()
  // Stopped before the synchronous flush, so a mid-flight review cannot dirty
  // the store after it has been written. An analysis interrupted here is
  // `partial` on disk and resumes next launch, which is exactly the contract.
  analysis?.dispose()
  // Before the flush for the same reason as the analysis runner: a sweep that
  // landed a merge after the synchronous write would be lost, and its file is
  // still parked `retry-later` for the next launch either way.
  saveScribe?.dispose()
  telemetry.guard('journal_quit_flush', () => recorder?.flushSync(), undefined)
  recorder?.dispose()
  runStore?.dispose()
  const flush = telemetry.isEnabled()
    ? Promise.race([telemetry.shutdown('will-quit'), new Promise<void>(resolve => setTimeout(resolve, 3000))])
    : Promise.resolve()
  void Promise.allSettled([...workers, flush]).then(results => {
    for (const result of results) {
      if (result.status === 'rejected') console.warn('[shutdown]', result.reason)
    }
    clearTimeout(deadline)
    finish()
  })
})

app.on('window-all-closed', () => app.quit())
