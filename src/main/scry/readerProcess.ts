/**
 * The memory reader, running in its own OS process.
 *
 * Everything that touches the native scry module lives here: process detection,
 * the connection, the poll loop, and the raw reads. Nothing else does.
 *
 * The reason is blunt: this code dereferences pointers into a running game's
 * address space. A JS-level failure is catchable, but a bad pointer inside the
 * native module is a segfault, and a segfault in the main process takes the
 * windows, the overlay, the settings and the crash reporter with it. Here it
 * kills one child that the host restarts, and the user sees a two-second gap in
 * the numbers instead of the app vanishing.
 *
 * It emits raw snapshots only. Codex enrichment, settings and IPC stay in the
 * main process, so the boundary matches the one that already existed between
 * readers.ts (raw) and provider.ts (meaning).
 */
import { ScryConnection } from './connection'
import { loadScryModule } from './native'
import { isTransientRead } from './scryObject'
import { readSeatProbe, SeatProbeGate, readMultiplayerCheckpointContext, readCoopObjectContext, type MultiplayerReadStage } from './seatProbe'
import { GuestCheckpointGate, readGuestNativeCheckpoint } from './nativeCheckpoint'
import { MapProbeGate, mapProbeAvailability, readMapProbe, readMapProbeBuild, supportsMapProbe, type MapProbeBuild } from './mapProbe'
import {
  readEnemiesState,
  readCombatReplay,
  readCombatReplayFence,
  resetCombatReplayReadCursor,
  readGameVersion,
  readHoverTips,
  readNGameState,
  readPileState,
  readVisibleItems,
  type MapScreenFlagObservation, type RawCombatReplay
} from './readers'
import { dirname } from 'node:path'
import { readFileSync } from 'node:fs'
import { SnapshotBridge } from './snapshotBridge'
import { PollRecovery } from './pollRecovery'
import type { ReaderToHost, HostToReader, RawReadField } from './readerProtocol'

const DETECT_MS = 2000
const POLL_MS = 250

const conn = new ScryConnection()
const mapProbe = new MapProbeGate()
const seatProbe = new SeatProbeGate()
const guestCheckpointGate = new GuestCheckpointGate()
const snapshotBridge = new SnapshotBridge((phase,value)=>send({type:'capturePhase',phase,value}))
let gameDirectory: string | null = null
let lastCoopSnapshot: RawCombatReplay | null = null
let snapshotEnabled=process.env['RELIQUARY_COOP_SNAPSHOT_ENABLED']==='1'
let coopComputeBusy=process.env['RELIQUARY_COOP_COMPUTE_BUSY']==='1'
let detectTimer: NodeJS.Timeout | null = null
let pollTimer: NodeJS.Timeout | null = null
const recovery = new PollRecovery()
let optionalFailure: { message: string; reportedAt: number } | null = null
let transientReads = 0
let running = false
let lastPid: number | null = null
let mapProbeBuild: MapProbeBuild | null = null

/** Post to the host. Never throws — a dead channel must not kill the reader. */
function send(msg: ReaderToHost): void {
  try {
    process.parentPort?.postMessage(msg)
  } catch {
    /* host is gone; it will restart us */
  }
}

function log(level: 'log' | 'warn' | 'error', text: string): void {
  send({ type: 'log', level, text })
}

function describe(err: unknown): { message: string; stack: string | null; transient: boolean } {
  return {
    message: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? (err.stack ?? '').split('\n').slice(0, 20).join('\n') : null,
    transient: isTransientRead(err)
  }
}

function detect(): void {
  if(snapshotBridge.captureInFlight)return
  try {
    const { proc } = ScryConnection.findGameProcess()
    if (!proc) {
      if (conn.isConnected()) processGone()
      send({ type: 'process', detected: false, pid: null, bounds: null, active: false })
      lastPid = null
      return
    }
    gameDirectory=proc.exePath?dirname(proc.exePath):null
    if(!gameDirectory && process.env['RELIQUARY_COOP_GAME_CONFIG']){
      try {
        const path=JSON.parse(readFileSync(process.env['RELIQUARY_COOP_GAME_CONFIG']!,'utf8')).gameDir
        if(typeof path==='string'&&path.trim())gameDirectory=path
      }catch{ /* no verified path, snapshot sidecar refuses to attach */ }
    }
    send({
      type: 'process',
      detected: true,
      pid: proc.pid,
      bounds: proc.bounds,
      active: proc.active,
      exePath: proc.exePath
    })
    if (!conn.isConnected() || conn.connectedPid !== proc.pid) {
      const ok = conn.connect(proc.pid)
      send({ type: 'connect', ok, pid: proc.pid, error: conn.error })
      if (ok) {
        recovery.reset()
        optionalFailure = null
        lastPid = proc.pid
        mapProbeBuild = null
        send({ type: 'gameVersion', version: safe(() => readGameVersion(conn.getContext()!), null) })
        startPolling()
      }
    }
  } catch (err) {
    log('error', `detect failed: ${describe(err).message}`)
    send({ type: 'error', scope: 'detect', ...describe(err) })
  }
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}

function processGone(): void {
  snapshotBridge.reset()
  lastCoopSnapshot=null
  gameDirectory=null
  conn.disconnect()
  mapProbeBuild = null
  mapProbe.shouldSample(false, false, Date.now())
  if (pollTimer) clearTimeout(pollTimer)
  pollTimer = null
  recovery.reset()
  optionalFailure = null
  send({ type: 'processGone' })
}

function startPolling(): void {
  if (pollTimer) return
  const tick = (): void => {
    if (!running || !conn.isConnected()) {
      pollTimer = null
      return
    }
    try {
      snapshotBridge.readNativeWhenIdle(poll)
    } catch (err) {
      // poll() handles read errors; this only catches a throw from the error
      // path itself, which must never stop the loop.
      send({ type: 'error', scope: 'pollTick', ...describe(err) })
    } finally {
      if (running && conn.isConnected()) pollTimer = setTimeout(tick, POLL_MS)
      else pollTimer = null
    }
  }
  pollTimer = setTimeout(tick, POLL_MS)
}

function poll(): void {
  const pollStart=performance.now()
  const context = conn.getContext()
  if (!context) return

  // Each read stands alone. They used to be several expressions inside one
  // object literal, so a dead pointer while reading room state threw before
  // the other three were evaluated and the whole snapshot was dropped — the
  // card recommendations vanished because something unrelated failed. A read
  // that fails now costs only its own field.
  let failures = 0
  let firstError: unknown = null
  const readFailures: Partial<Record<RawReadField, true>> = {}
  const read = <T>(field: RawReadField, fn: () => T): T | null => {
    try {
      return fn()
    } catch (err) {
      failures++
      readFailures[field] = true
      if (!firstError) firstError = err
      return null
    }
  }

  // Fence the core live-state reads with the replay writer's identity and event
  // count. A replay event can be appended while the pile/enemy readers run,
  // otherwise producing a complete but impossible cross-tick state (for
  // example, a round-2 hand paired with a round-3 replay).
  const replayFenceBefore = safe(() => readCombatReplayFence(context), null)
  const mapProbeEnabled = process.env['SPECTRA_MAP_PROBE'] === '1'
  let observedMapFlags: MapScreenFlagObservation | null = null
  const snapshot = {
    nGame: read('nGame', () => readNGameState(context,
      mapProbeEnabled ? flags => { observedMapFlags = flags } : undefined)),
    pile: read('pile', () => readPileState(context)),
    enemies: read('enemies', () => readEnemiesState(context)),
    items: read('items', () => readVisibleItems(context)),
    // Deliberately NOT counted as a failure when it throws: this read exists
    // only to nudge a panel sideways, and letting it raise the error streak
    // would let a cosmetic nicety restart the connection that the deck tracker
    // and the advice depend on. `readHoverTips` reports its own failures in
    // `diag`, so a null here means it threw outright — a fifth kind of break
    // worth naming separately.
    hoverTips: safe(() => readHoverTips(context), {
      version: null,
      text: [],
      card: [],
      partial: true,
      diag: 'readHoverTips threw'
    }),
    // The game's own action replay is supplemental combat evidence. A failed
    // replay read must never degrade the four existing core snapshot readers.
    combatReplay: safe(() => readCombatReplay(context), {
      status: 'unavailable' as const,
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
      deltaComplete: false,
      replayReset: false,
      checksumCount: 0,
      diag: 'readCombatReplay threw'
    })
  }
  const replay = snapshot.combatReplay
  let multiplayerReadStage: MultiplayerReadStage | null = null
  const mpCandidate = replay.status === 'recording' && snapshot.nGame?.playerCount!=null &&
    snapshot.nGame.playerCount>=2 && snapshot.nGame.playerCount<=4 && snapshot.enemies?.isCombatInProgress === true
  const multiplayerContext = snapshotEnabled && mpCandidate ? readMultiplayerCheckpointContext(context, replay, stage => { multiplayerReadStage=stage }) : null
  // The fallback capture's live-side fence is based on actual player objects,
  // not native JS numbers. Only needed where full exact proof is unavailable.
  const snapshotCandidate = snapshotEnabled && mpCandidate && snapshot.enemies?.currentSide===1
  const objectContext = snapshotCandidate && (!multiplayerContext || !replay.deltaComplete || multiplayerContext.saveOwner==='guest')
    ? readCoopObjectContext(context,replay) : null
  const replayFenceAfter = safe(() => readCombatReplayFence(context), null)
  const replayFenceStable =
    replayFenceBefore?.token === replayFenceAfter?.token &&
    replayFenceBefore?.eventCount === replayFenceAfter?.eventCount &&
    (replay.status !== 'recording' ||
      (replay.replayToken === replayFenceAfter?.token && replay.eventCount === replayFenceAfter?.eventCount)) &&
    (replay.status !== 'inactive' || replayFenceAfter === null)
  if (!replayFenceStable) {
    // readCombatReplay may already have advanced its incremental cursor. Reset
    // it so the next stable poll replays the full prefix instead of losing the
    // events from this rejected cross-tick read.
    resetCombatReplayReadCursor()
    snapshot.combatReplay = {
      ...replay,
      events: [],
      deltaComplete: false,
      replayReset: false,
      diag: 'Combat state changed while the raw snapshot was being read; retrying the complete replay prefix on the next poll.'
    }
  }

  // Exact private roster evidence is discarded if the corresponding core
  // local values or the shared replay fence disagree. It never enters RawSnapshot.
  const localMetrics = multiplayerContext?.metrics[multiplayerContext.localSeat]
  const local = snapshot.enemies?.player
  const matchedContext = replayFenceStable && localMetrics && local &&
    localMetrics.currentHp === local.currentHp && localMetrics.maxHp === local.maxHp &&
    localMetrics.block === local.block && localMetrics.energy === local.energy &&
    localMetrics.maxEnergy === local.maxEnergy && localMetrics.stars === local.stars
    ? multiplayerContext : null
  // A full MCR checkpoint graph may take longer than a normal poll. Only
  // guests need this path; retry no more often than every three seconds.
  const localObject = objectContext?.live.find(row=>row.address===objectContext.localAddress)
  const coopObjects = replayFenceStable && localObject && local &&
    localObject.currentHp===local.currentHp && localObject.maxHp===local.maxHp &&
    localObject.block===local.block && localObject.energy===local.energy &&
    localObject.maxEnergy===local.maxEnergy && localObject.stars===local.stars ? objectContext : null
  if (multiplayerContext && !matchedContext) multiplayerReadStage='changed'
  if (replay.status === 'inactive' || replay.replayReset) guestCheckpointGate.reset()
  const guestToken = matchedContext?.saveOwner === 'guest' ? matchedContext.replayToken : null
  const guestCheckpoint = matchedContext && guestCheckpointGate.shouldRead(guestToken, Date.now(), !coopComputeBusy)
    ? readGuestNativeCheckpoint(context, replay, matchedContext) : null
  if (guestCheckpoint) guestCheckpointGate.accept(guestCheckpoint.replayToken)
  // If the original bridge cannot read an exact co-op ID/checkpoint/event,
  // asynchronously acquire a Windows PSS snapshot. It must match every
  // independently sampled live object and metric on a subsequent poll.
  // Never publish the lossless events in RawSnapshot or the renderer.
  const pid=conn.connectedPid
  const recovered=snapshotCandidate && coopObjects && pid && gameDirectory &&
      (!matchedContext || !replay.deltaComplete || matchedContext.saveOwner==='guest')
    ? snapshotBridge.observe(replay,coopObjects,pid,gameDirectory,Date.now(),!coopComputeBusy) : null
  if(!snapshotCandidate&&!mpCandidate || !snapshotEnabled) snapshotBridge.reset()
  const repeated=recovered && recovered.replay===lastCoopSnapshot
  lastCoopSnapshot=recovered?.replay??null
  const verifiedCoopReplay=repeated
    ? {...recovered!.replay,eventsFrom:recovered!.replay.eventCount,events:[],replayReset:false}
    : recovered?.replay??null
  send({ type:'snapshot',...snapshot,readFailures,
    trialTimings:{poll:performance.now()-pollStart,...snapshotBridge.takeTimings()},
    multiplayerContext:recovered?.proof??matchedContext,
    guestCheckpoint:recovered?(repeated?null:recovered.checkpoint):guestCheckpoint,
    multiplayerReadStage:recovered?null:(snapshotCandidate && snapshotBridge.stage ? snapshotBridge.stage : multiplayerReadStage),
    multiplayerSnapshotDetail:snapshotCandidate?snapshotBridge.detail:null,
    verifiedCoopReplay })
  // Capture can begin within this poll; do not run optional native probes or a
  // recovery reconnect after launching it. Subsequent polls wait for close.
  if(snapshotBridge.captureInFlight)return
  // Debug-only, read-only capture. Never a core read failure or a source for
  // actionable advice; no probe at all on the normal retail poll path.
  if (seatProbe.shouldSample(process.env['SPECTRA_SEAT_PROBE'] === '1',
    replayFenceStable && replay.status === 'recording' &&
      ((replay.checkpointPlayerCount ?? 0) > 1 || (snapshot.nGame?.playerCount ?? 0) > 1),
    replay.replayToken, Date.now())) {
    send({ type: 'seatProbe', observation: readSeatProbe(context, replay) })
  }
  const currentMapOpen = mapProbeAvailability(!!readFailures.nGame, observedMapFlags)
  if (mapProbe.shouldSample(mapProbeEnabled, currentMapOpen, Date.now())) {
    // At attach, release info can still be loading. A later opt-in bounded
    // sample may recover it; never guess a version or read other builds.
    if (mapProbeBuild === null) mapProbeBuild = readMapProbeBuild(context)
    const observation = supportsMapProbe(mapProbeBuild)
      ? readMapProbe(context)
      : {status:'unavailable' as const, stage:mapProbeBuild === null ? 'build-unreadable' : 'unsupported-build'}
    if (mapProbe.changed(observation)) send({ type: 'mapProbe', observation })
  }

  const failedFields = Object.keys(readFailures) as RawReadField[]
  const { errorStreak, action } = recovery.observe(failedFields)
  if (failures === 0) {
    optionalFailure = null
    return
  }
  const d = describe(firstError)
  if (d.transient) transientReads++
  // Offer-only failures remain visible as readFailures.items on each raw
  // snapshot. Deduplicate their warning separately, rather than spamming
  // telemetry and tearing down a healthy deck/combat connection every 5s.
  if (errorStreak === 0) {
    const now = Date.now()
    if (optionalFailure?.message === d.message && now - optionalFailure.reportedAt < 30_000) return
    optionalFailure = { message: d.message, reportedAt: now }
  } else optionalFailure = null
  send({ type: 'readFailed', ...d, errorStreak, transientTotal: transientReads, fields: failedFields })
  if (action === 'restart') {
    log('warn', `restarting scry connection after ${errorStreak} core failures`)
    conn.restart()
  } else if (action === 'redetect') {
    log('warn', `re-detecting game after ${errorStreak} core failures`)
    processGone()
  }
}

// ── lifecycle ─────────────────────────────────────────────────────────────

process.parentPort?.on('message', (e) => {
  const msg = e.data as HostToReader
  try {
    if (msg?.type === 'start' && !running) {
      running = true
      detect()
      detectTimer = setInterval(detect, DETECT_MS)
      send({ type: 'ready', pid: process.pid })
    } else if(msg?.type==='coopSnapshotEnabled') {
      snapshotEnabled=msg.enabled===true
      if(!snapshotEnabled){snapshotBridge.reset();lastCoopSnapshot=null}
    } else if(msg?.type==='coopComputeBusy') {
      coopComputeBusy=msg.busy===true
      if(coopComputeBusy)snapshotBridge.pauseCapture()
    } else if (msg?.type === 'stop') {
      running = false
      if (detectTimer) clearInterval(detectTimer)
      if (pollTimer) clearTimeout(pollTimer)
      detectTimer = pollTimer = null
      snapshotBridge.reset()
      conn.disconnect()
    }
  } catch (err) {
    send({ type: 'error', scope: 'command', ...describe(err) })
  }
})

// A throw that escapes anything above would otherwise take this process down
// silently; report it first so the host learns why it is about to restart us.
process.on('uncaughtException', (err) => {
  send({ type: 'error', scope: 'uncaught', ...describe(err) })
})
process.on('unhandledRejection', (reason) => {
  send({ type: 'error', scope: 'unhandledRejection', ...describe(reason) })
})

// Report whether the native binary is even loadable before anything else: it
// is the difference between "no game yet" and "this install is broken", and
// only this process can answer it now.
{
  const mod = loadScryModule()
  send({ type: 'moduleStatus', loaded: !!mod.module, error: mod.error })
}

send({ type: 'spawned', pid: process.pid, lastPid })
