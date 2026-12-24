/**
 * Deterministic path-planning foundation. Only the current act's visible
 * geometry/topology is decoded. These are graph coordinates, NOT screen pixels.
 * No encounter prediction, win probability, file access or game mutation.
 */
export const ROOM_TYPES = [
  'monster', 'elite', 'shop', 'rest_site', 'treasure', 'unknown', 'ancient', 'boss'
] as const
export type MapRoomType = typeof ROOM_TYPES[number]
export type RouteObjective = 'safer' | 'rewards'
export type NodeKey = string
export interface MapCoord { col: number; row: number }
export interface MapNode extends MapCoord {
  key: NodeKey
  type: MapRoomType
  children: readonly NodeKey[]
}
export interface CurrentActGraph {
  width: number
  height: number
  nodes: readonly MapNode[]
  start: NodeKey
  terminal: NodeKey
  visited: readonly NodeKey[]
}
export type MapDecodeResult =
  | { ok: true; graph: CurrentActGraph }
  | { ok: false; reason: 'invalid-map' | 'invalid-visited-path' | 'identity-mismatch' | 'unsupported-run' }
export type RoomCounts = Record<MapRoomType, number>
export interface PlannedRoute {
  objective: RouteObjective
  /** Includes current node as the origin if already visited; counts exclude it. */
  path: readonly NodeKey[]
  counts: RoomCounts
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const int = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
const keyOf = ({ col, row }: MapCoord): NodeKey => `${row}:${col}`
function coord(value: unknown, width: number, maxRow: number): MapCoord | null {
  if (!isObject(value) || !int(value.col, 0, width - 1) || !int(value.row, 0, maxRow)) return null
  return { col: value.col, row: value.row }
}
const roomTypes = new Set<string>(ROOM_TYPES)
const fail = (reason: Exclude<MapDecodeResult, { ok: true }>['reason']): MapDecodeResult => ({ ok: false, reason })

/**
 * Strict standard-map contract confirmed against the pinned serialized game
 * shape and public save readers. A future live adapter must independently
 * verify the installed game's schema, current position, and legal frontier.
 */
export function parseStandardActMap(rawMap: unknown, rawVisited: unknown): MapDecodeResult {
  // Bound memory/time even if a corrupted or newer save is encountered.
  if (!isObject(rawMap) || !int(rawMap.width, 1, 32) || !int(rawMap.height, 2, 128) ||
    !Array.isArray(rawMap.points) || rawMap.points.length > 1024 ||
    !isObject(rawMap.start) || !isObject(rawMap.boss)) return fail('invalid-map')
  const { width, height } = rawMap
  const hasSecond = rawMap.second_boss != null
  if (hasSecond && !isObject(rawMap.second_boss)) return fail('invalid-map')
  const maxRow = height + (hasSecond ? 1 : 0)
  const nodes = new Map<NodeKey, MapNode>()

  const decodeNode = (raw: unknown, role: 'body' | 'start' | 'boss' | 'second'): MapNode | null => {
    if (!isObject(raw) || typeof raw.type !== 'string' || !roomTypes.has(raw.type)) return null
    const point = coord(raw.coord, width, maxRow)
    if (!point) return null
    const { row } = point
    if (role === 'body' && (row < 1 || row >= height || raw.type === 'boss' || raw.type === 'ancient')) return null
    if (role === 'start' && (row !== 0 || !['ancient', 'monster'].includes(raw.type))) return null
    if (role === 'boss' && (row !== height || raw.type !== 'boss')) return null
    if (role === 'second' && (row !== height + 1 || raw.type !== 'boss')) return null
    const childrenRaw = raw.children ?? []
    if (!Array.isArray(childrenRaw) || childrenRaw.length > width) return null
    const children: NodeKey[] = []
    for (const child of childrenRaw) {
      const childCoord = coord(child, width, maxRow)
      // Standard rooms connect exactly to the next row. Do not invent edges
      // from nearby coordinates; only serialized edges are considered.
      if (!childCoord || childCoord.row !== row + 1) return null
      children.push(keyOf(childCoord))
    }
    if (children.length !== new Set(children).size) return null
    children.sort()
    const node: MapNode = { ...point, key: keyOf(point), type: raw.type as MapRoomType, children }
    if (nodes.has(node.key)) return null
    nodes.set(node.key, node)
    return node
  }

  const start = decodeNode(rawMap.start, 'start')
  const boss = decodeNode(rawMap.boss, 'boss')
  const second = hasSecond ? decodeNode(rawMap.second_boss, 'second') : null
  if (!start || !boss || (hasSecond && !second)) return fail('invalid-map')
  for (const point of rawMap.points) if (!decodeNode(point, 'body')) return fail('invalid-map')
  const terminal = second ?? boss
  // No unsupported dead end, extra branch after either boss, or dangling target.
  if (terminal.children.length !== 0 ||
    (second && (boss.children.length !== 1 || boss.children[0] !== second.key))) return fail('invalid-map')
  for (const n of nodes.values()) {
    if (n.key !== terminal.key && n.children.length === 0) return fail('invalid-map')
    if (n.children.some(child => !nodes.has(child))) return fail('invalid-map')
  }
  if (rawMap.start_coords != null) {
    if (!Array.isArray(rawMap.start_coords) || rawMap.start_coords.length > width) return fail('invalid-map')
    const keys: NodeKey[] = []
    for (const value of rawMap.start_coords) {
      const c = coord(value, width, maxRow)
      if (!c || c.row !== 1 || !nodes.has(keyOf(c))) return fail('invalid-map')
      keys.push(keyOf(c))
    }
    if (new Set(keys).size !== keys.length) return fail('invalid-map')
    if (keys.length && (keys.length !== start.children.length || keys.some(k => !start.children.includes(k)))) return fail('invalid-map')
  }
  // Reject disconnected islands. With forward-only edges and a single terminal
  // this also proves that every reachable node has a path to the final boss.
  const seen = new Set<NodeKey>()
  const stack = [start.key]
  while (stack.length) {
    const k = stack.pop()!
    if (seen.has(k)) continue
    seen.add(k)
    stack.push(...nodes.get(k)!.children)
  }
  if (seen.size !== nodes.size) return fail('invalid-map')

  if (!Array.isArray(rawVisited) || rawVisited.length > maxRow + 1) return fail('invalid-visited-path')
  const visited: NodeKey[] = []
  for (const value of rawVisited) {
    const c = coord(value, width, maxRow)
    if (!c) return fail('invalid-visited-path')
    const k = keyOf(c)
    const previous = visited[visited.length - 1]
    if ((!previous && k !== start.key) || (previous && !nodes.get(previous)?.children.includes(k))) {
      return fail('invalid-visited-path')
    }
    visited.push(k)
  }
  return { ok: true, graph: { width, height, start: start.key, terminal: terminal.key, visited,
    nodes: [...nodes.values()].sort((a, b) => a.row - b.row || a.col - b.col) } }
}

const counts = (): RoomCounts => ({ monster: 0, elite: 0, shop: 0, rest_site: 0,
  treasure: 0, unknown: 0, ancient: 0, boss: 0 })

/** Lexicographic objectives, not fitted weights or a prediction of success. */
export function objectiveVector(c: RoomCounts, objective: RouteObjective): readonly number[] {
  return objective === 'safer'
    ? [-c.elite, c.rest_site, -c.monster, -c.unknown, c.treasure, c.shop]
    : [c.elite, c.monster, c.treasure, c.rest_site, c.shop, -c.unknown]
}

function better(a: PlannedRoute, b: PlannedRoute): boolean {
  const x = objectiveVector(a.counts, a.objective)
  const y = objectiveVector(b.counts, b.objective)
  for (let i = 0; i < x.length; i++) {
    if (x[i] !== y[i]) return x[i]! > y[i]!
  }
  // Fixed coordinate order, independent of JSON/object iteration order.
  for (let i = 0; i < Math.min(a.path.length, b.path.length); i++) {
    if (a.path[i] !== b.path[i]) return a.path[i]! < b.path[i]!
  }
  return a.path.length < b.path.length
}

/**
 * Dynamic programming over increasing rows in the validated current-act DAG.
 * Suffix objectives are additive, so the lexicographically best suffix at each
 * node is optimal under the selected explicit room-count preference. This says
 * nothing about the unknown enemies, drops, card rewards, or actual HP outcome.
 */
export function optimizeRoute(graph: CurrentActGraph, objective: RouteObjective): PlannedRoute | null {
  const visitedCurrent = graph.visited[graph.visited.length - 1]
  const origin = visitedCurrent ?? graph.start
  if (visitedCurrent === graph.terminal) return null
  const best = new Map<NodeKey, PlannedRoute>()
  const ordered = [...graph.nodes].sort((a, b) => b.row - a.row || a.col - b.col)
  for (const node of ordered) {
    const own = counts()
    own[node.type]++
    if (node.key === graph.terminal) {
      best.set(node.key, { objective, path: [node.key], counts: own })
      continue
    }
    let choice: PlannedRoute | undefined
    for (const child of node.children) {
      const suffix = best.get(child)
      if (!suffix) continue
      const combined = { ...suffix.counts }
      combined[node.type]++
      const candidate = { objective, path: [node.key, ...suffix.path], counts: combined }
      if (!choice || better(candidate, choice)) choice = candidate
    }
    if (choice) best.set(node.key, choice)
  }
  const route = best.get(origin)
  if (!route) return null
  if (!visitedCurrent) return route
  const current = graph.nodes.find(n => n.key === origin)
  if (!current) return null
  // Keep the origin for the eventual overlay line, but do not count it twice.
  return { ...route, counts: { ...route.counts, [current.type]: route.counts[current.type] - 1 } }
}

/** These facts must come from the verified live map reader, not the save itself. */
export interface LiveMapIdentity {
  runStartTime: number
  actIndex: number
  playerCount: number
  standardRun: boolean
  gameVersion: string
  /** Null means the live relic list could not be completely read. */
  relicIds: readonly string[] | null
  mapOpen: boolean
  travelEnabled: boolean
  isTraveling: boolean
  /** Null means confirmed pre-start, not a missing or failed native read. */
  currentCoord: MapCoord | null
  legalNextCoords: readonly MapCoord[]
}

/**
 * Select ONLY the current act of a matched single-player save, and cross-check
 * the resulting legal frontier against the live screen before using its route.
 * The current act's room types are visible map information; never use seeds,
 * encounter internals, future act maps, or the save's potentially old HP.
 *
 * Not wired into live capture yet: current v0.115 runtime coordinates and
 * travelability still need validation from the native reader.
 */
export function parseMatchedCurrentAct(save: unknown, live: LiveMapIdentity): MapDecodeResult {
  if (!live.standardRun || live.playerCount !== 1 ||
    !['0.115.0', 'v0.115.0'].includes(live.gameVersion) ||
    !Array.isArray(live.relicIds) || live.relicIds.some(id =>
      typeof id !== 'string' || !id.trim() || id.trim().toUpperCase() === 'WINGED_BOOTS')) {
    return fail('unsupported-run')
  }
  if (!live.mapOpen || !live.travelEnabled || live.isTraveling) return fail('identity-mismatch')
  if (!int(live.runStartTime, 1, Number.MAX_SAFE_INTEGER) || !int(live.actIndex, 0, 10) ||
    !isObject(save) || save.start_time !== live.runStartTime || save.current_act_index !== live.actIndex ||
    !Array.isArray(save.players) || save.players.length !== 1) return fail('identity-mismatch')
  // Exact v0.115 active-run schema (not the history .run schema). Standard
  // games serialize mode/custom flag and an explicit modifiers list; missing
  // or newer contracts must be validated before enabling live planning.
  if (save.schema_version !== 22 || save.game_mode !== 'standard' || save.is_custom_game !== false ||
    !Array.isArray(save.modifiers) || save.modifiers.length !== 0 || save.dailyTime != null) {
    return fail('unsupported-run')
  }
  if (!Array.isArray(save.acts) || !isObject(save.acts[live.actIndex])) return fail('invalid-map')
  const rawAct = save.acts[live.actIndex] as Record<string, unknown>
  const parsed = parseStandardActMap(rawAct.saved_map, save.visited_map_coords === undefined ? [] : save.visited_map_coords)
  if (!parsed.ok) return parsed
  const graph = parsed.graph
  const origin = graph.visited[graph.visited.length - 1]
  const maxRow = graph.nodes[graph.nodes.length - 1]!.row
  if (live.currentCoord === null) {
    if (origin != null) return fail('identity-mismatch')
  } else {
    const current = coord(live.currentCoord, graph.width, maxRow)
    if (!current || keyOf(current) !== origin) return fail('identity-mismatch')
  }
  if (!Array.isArray(live.legalNextCoords)) return fail('identity-mismatch')
  const expected = origin == null ? [graph.start] : graph.nodes.find(n => n.key === origin)!.children
  const actual: NodeKey[] = []
  for (const value of live.legalNextCoords) {
    const c = coord(value, graph.width, maxRow)
    if (!c) return fail('identity-mismatch')
    actual.push(keyOf(c))
  }
  if (actual.length !== expected.length || new Set(actual).size !== actual.length ||
    actual.some(k => !expected.includes(k))) return fail('identity-mismatch')
  return parsed
}
