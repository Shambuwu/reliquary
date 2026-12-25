/**
 * Opt-in, local-only evidence collection for v0.115 map geometry. This is
 * intentionally NOT a route input: raw Godot positions are not proven map
 * marker centres, and State.Travelable is not the final clickable frontier.
 * Source pin: Flaaax/STS2-source @ 838dbced3bf16b02201c549e485af8ba032b5f57,
 * NMapScreen.cs, NMapPoint.cs, MapPointState.cs, MapCoord.cs, RunState.cs.
 */
import type { GodotContext } from './godot'
import type { MapScreenFlagObservation } from './readers'
import { NGame, NRun, ReleaseInfoManager } from './models'
import { ScryGodotObject, ScryObject } from './scryObject'

type Coord = { col: number; row: number }
type Vec = [number, number]
type MapPointObservation = {
  coord: Coord
  /** Source enum: None=0, Travelable=1, Traveled=2, Untravelable=3. */
  state: number
  localVisible: boolean
  position: Vec
  globalPosition: Vec
  size: Vec
}
type MapFlags = { open: boolean; traveling: boolean; travelEnabled: boolean; debugTravel: boolean }
export type MapProbeResult =
  | { status: 'inactive' }
  | { status: 'unavailable'; stage: string }
  | {
      status: 'sample'
      /** No interpretation of the native coordinate origin or pivot yet. */
      geometryVerified: false
      flags: MapFlags
      /** Logical size of NGlobalUi, not the physical desktop bounds. */
      uiSize: Vec
      actIndex: number
      currentCoord: Coord | null
      points: MapPointObservation[]
    }

class MapProbeFailure extends Error {
  constructor(readonly stage: string) { super(stage) }
}
function attempt<T>(stage: string, fn: () => T): T {
  try { return fn() } catch (error) {
    if (error instanceof MapProbeFailure) throw error
    throw new MapProbeFailure(stage)
  }
}
const MAX_SLOTS = 256
const MAX_ROW = 129
const MAX_COL = 31
const int = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
const finite = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1_000_000
const vec = (value: unknown, positiveSize = false): Vec => {
  if (!Array.isArray(value) || value.length !== 2 || !finite(value[0]) || !finite(value[1]) ||
    (positiveSize && (value[0] <= 0 || value[1] <= 0))) throw new Error('Invalid vector')
  // Copy native data immediately; do not retain game objects.
  return [value[0], value[1]]
}
function identity(obj: ScryObject): string {
  const value = obj.baseAddress
  if (typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'bigint') throw new Error('Invalid identity')
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) throw new Error('Invalid numeric identity')
  const id = String(value)
  if (!id || id === '0' || /^0x0+$/i.test(id)) throw new Error('Null identity')
  return id
}
function coordinate(obj: unknown): Coord {
  if (!obj || typeof obj !== 'object') throw new Error('Invalid coordinate')
  const wrapped = new ScryObject(obj)
  const col = wrapped.number('col')
  const row = wrapped.number('row')
  if (!int(col, 0, MAX_COL) || !int(row, 0, MAX_ROW)) throw new Error('Invalid coordinate')
  return { col, row }
}
function flags(screen: ScryObject): MapFlags {
  return {
    open: attempt('map-open-flag', () => screen.boolean('IsOpen') as boolean),
    traveling: attempt('map-traveling-flag', () => screen.boolean('IsTraveling') as boolean),
    travelEnabled: attempt('map-travel-enabled-flag', () => screen.boolean('IsTravelEnabled') as boolean),
    debugTravel: attempt('map-debug-travel-flag', () => screen.boolean('IsDebugTravelEnabled') as boolean)
  }
}
function visited(state: ScryObject): { size: number; revision: number; current: Coord | null } {
  const list = new ScryObject(state.object('_visitedMapCoords'))
  const revision = list.number('_version')
  const size = list.number('_size')
  if (!int(revision, -2147483648, 2147483647) || !int(size, 0, MAX_ROW + 1)) throw new Error('Invalid visited list')
  const items = list.array('_items', { nullable: true })
  if ((size > 0 && !items) || (items && items.length < size)) throw new Error('Short visited list')
  const current = size === 0 ? null : coordinate(items?.at(size - 1))
  if (list.number('_version') !== revision || list.number('_size') !== size) throw new Error('Changed visited list')
  return { size, revision, current }
}
function mapDictionary(screen: ScryObject): { used: number; free: number; revision: number; points: MapPointObservation[] } {
  const dictionary = attempt('map-dictionary', () => new ScryObject(screen.object('_mapPointDictionary')))
  const used = attempt('map-dictionary-count', () => dictionary.number('_count'))
  const free = attempt('map-dictionary-free-count', () => dictionary.number('_freeCount'))
  const revision = attempt('map-dictionary-version', () => dictionary.number('_version'))
  if (!int(used, 1, MAX_SLOTS) || !int(free, 0, used - 1) ||
    !int(revision, -2147483648, 2147483647)) throw new Error('Invalid dictionary')
  const entries = attempt('map-dictionary-entries', () => dictionary.array('_entries'))
  if (!entries || entries.length < used) throw new Error('Short dictionary')
  const points: MapPointObservation[] = []
  const coords = new Set<string>()
  let holes = 0
  for (let i = 0; i < used; i++) {
    // .NET removes reference values from free entries. For this diagnostic,
    // a hole is accepted only if the total exactly agrees with _freeCount.
    const raw = attempt('map-dictionary-slot', () => entries.at(i))
    if (!raw) throw new Error('Unreadable entry')
    const entry = new ScryObject(raw)
    const value = attempt('map-slot-value', () => entry.object('value', true))
    if (!value) {
      holes++
      continue
    }
    const key = attempt('map-slot-key-coordinate', () => coordinate(entry.object('key')))
    const node = new ScryGodotObject(value)
    const point = attempt('map-point-coordinate', () => {
      // Point is an auto-property declared on the abstract NMapPoint base.
      // Like the replay index getter, Scry on a concrete subtype may expose
      // its C# auto-property backing field instead of the public getter.
      let model: unknown
      try { model = node.object('Point') }
      catch { model = node.object('<Point>k__BackingField') }
      return coordinate(new ScryObject(model).object('coord'))
    })
    if (point.col !== key.col || point.row !== key.row) throw new Error('Key/point mismatch')
    const id = `${key.row}:${key.col}`
    if (coords.has(id)) throw new Error('Duplicate coordinate')
    coords.add(id)
    const st = attempt('map-point-state', () => {
      const raw = node.field('_state', true)
      // The existing replay/arrow reader supports this exact boxed CLR enum
      // member; no default when a native representation is unreadable.
      const state = typeof raw === 'object' && raw !== null
        ? new ScryObject(raw).number('value__') : raw
      if (!int(state, 0, 3)) throw new Error('Invalid point state')
      return state
    })
    const control = attempt('map-point-control', () => node.getControl())
    const localVisible = attempt('map-point-visibility', () => {
      const value: unknown = control.isVisible()
      if (typeof value !== 'boolean') throw new Error('Invalid visibility')
      return value
    })
    const size = attempt('map-point-size', () => {
      const value = vec(control.getSize())
      if (value[0] < 0 || value[1] < 0) throw new Error('Invalid size')
      return value
    })
    points.push({coord:key, state:st, localVisible,
      position:attempt('map-point-position', () => vec(control.getPosition())),
      globalPosition:attempt('map-point-global-position', () => vec(control.getGlobalPosition())), size})
  }
  if (holes !== free || points.length !== used - free) throw new Error('Incomplete dictionary')
  if (dictionary.number('_version') !== revision || dictionary.number('_count') !== used ||
      dictionary.number('_freeCount') !== free) throw new Error('Changed dictionary')
  points.sort((a,b) => a.coord.row - b.coord.row || a.coord.col - b.coord.col)
  return { used, free, revision, points }
}

/** Strict bounded sample. A source-shaped fixture is not proof that the native
 * bridge supports these getters on the installed game. Never emit addresses,
 * native exception strings, run IDs, seed, future-act maps or save data. */
export function readMapProbe(context: GodotContext): MapProbeResult {
  let stage = 'scene'
  try {
    const run = NGame.getInstance(context).getCurrentScene()
    if (!run || run.className !== NRun.ClassName) return {status:'inactive'}
    const nrun = run as NRun
    const ui = nrun.GlobalUi
    const state = nrun._state
    if (!ui || !state) return {status:'inactive'}
    stage = 'flags'
    const screen = ui.MapScreen
    const before = flags(screen)
    if (!before.open || before.traveling) return {status:'inactive'}
    stage = 'identity'
    if (identity(new ScryObject(screen.object('_runState'))) !== identity(state)) {
      return { status:'unavailable', stage:'identity' }
    }
    const act = state._currentActIndex
    if (!int(act, 0, 10)) throw new Error('Invalid act')
    stage = 'visited'
    const beforeVisited = visited(state)
    stage = 'viewport'
    const uiSize = vec(ui.getSize(), true)
    stage = 'dictionary-point-geometry'
    const sample = mapDictionary(screen)
    // Even when dictionary version is unchanged, its values' mutable state and
    // positions can move during a scroll or transition. Re-sample, do not claim
    // stable geometry from just a matching collection revision.
    const repeated = mapDictionary(screen)
    stage = 'stability'
    const liveRun = NGame.getInstance(context).getCurrentScene()
    const liveState = liveRun?.className === NRun.ClassName ? (liveRun as NRun)._state : null
    const liveScreen = liveRun?.className === NRun.ClassName ? (liveRun as NRun).GlobalUi?.MapScreen : null
    if (!liveRun || !liveState || !liveScreen || identity(liveRun) !== identity(nrun) ||
        identity(liveState) !== identity(state) || identity(liveScreen) !== identity(screen) ||
        JSON.stringify(sample) !== JSON.stringify(repeated) ||
        JSON.stringify(visited(state)) !== JSON.stringify(beforeVisited) ||
        JSON.stringify(flags(screen)) !== JSON.stringify(before) ||
        JSON.stringify(vec(ui.getSize(), true)) !== JSON.stringify(uiSize) ||
        state._currentActIndex !== act ||
        identity(new ScryObject(screen.object('_runState'))) !== identity(state)) {
      return {status:'unavailable',stage}
    }
    if (beforeVisited.current && !sample.points.some(p=>p.coord.col===beforeVisited.current!.col && p.coord.row===beforeVisited.current!.row)) {
      return {status:'unavailable',stage:'current-coordinate'}
    }
    return {status:'sample',geometryVerified:false,flags:before,uiSize,actIndex:act,
      currentCoord:beforeVisited.current,points:sample.points}
  } catch (error) {
    return {status:'unavailable',stage:error instanceof MapProbeFailure ? error.stage : stage}
  }
}

/** Probe is deliberately absent in the normal poll loop. When opted in, bound
 * native work to one attempt per 2.5 seconds and log only changed observations.
 * Closing the map invalidates the previous sample and resets the clock. */
/** Only confirmed closed or an identified non-run scene can reset the
 * budget. Traveling, a failed read or an absent scene during loading cannot. */
export function mapProbeAvailability(readFailed: boolean,
  observed: MapScreenFlagObservation | null): boolean | null {
  if (readFailed) return null
  if (observed?.open === false) return false
  if (observed?.open === true && observed.traveling === false) return true
  return null
}

export type MapProbeBuild = { version: string; commit: string }
export function readMapProbeBuild(context: GodotContext): MapProbeBuild | null {
  try {
    const info = ReleaseInfoManager.getInstance(context)?.ReleaseInfo
    const version = info?.Version
    let commit: string | null = null
    if (info) {
      try { commit = info.string('Commit') }
      catch { commit = info.string('<Commit>k__BackingField') }
    }
    if (!version || !commit) return null
    return {version, commit}
  } catch {
    return null
  }
}

export function supportsMapProbe(build: MapProbeBuild | null): boolean {
  return !!build && (build.version === '0.115.0' || build.version === 'v0.115.0') &&
    /^5b7e59a8(?:[a-f0-9]{32})?$/i.test(build.commit)
}

export class MapProbeGate {
  private lastAt: number | null = null
  private lastPayload = ''
  private emitted = 0
  shouldSample(enabled: boolean, currentMapOpen: boolean | null, now: number): boolean {
    if (!enabled || currentMapOpen === false) {
      this.lastAt = null
      this.lastPayload = ''
      this.emitted = 0
      return false
    }
    // A held/failed read is neither open nor closed. Keep the throttle and
    // sample cap so transient failures cannot accidentally reset them.
    if (currentMapOpen === null || this.emitted >= 8) return false
    if (this.lastAt !== null && now - this.lastAt < 2500) return false
    this.lastAt = now
    return true
  }
  changed(result: MapProbeResult): boolean {
    if (result.status === 'inactive') {
      this.lastPayload = ''
      return false
    }
    const payload = JSON.stringify(result)
    if (payload === this.lastPayload) return false
    this.lastPayload = payload
    this.emitted++
    return true
  }
}
