import {
  SpireNetHostPool,
  type SpireNetShadowRequest,
  type SpireNetShadowSummary
} from './SpireNetHostClient'

export interface EngineDecisionAction {
  index: number
  fingerprint: string
  verb: string
  source_kind: string
  source_index: number
  card_id: string | null
  card_upgrade: number | null
  card_cost: number | null
  card_costs_x: boolean | null
  target_id: number | null
  target_model_id: string | null
  target_hp: number | null
  target_block: number | null
}

export interface EngineDecisionSnapshot {
  decision_kind: string
  action_count: number
  actions: EngineDecisionAction[]
  state_signature: string
  state: {
    round_number: number
    current_side: string
    player: {
      current_hp: number
      max_hp: number
      block: number
      energy: number
      max_energy: number
      stars: number
      powers: Array<{ id: string; amount: number; skip_next_duration_tick: boolean }>
    }
    enemies: Array<{
      combat_id: number | null
      model_id: string
      current_hp: number
      max_hp: number
      block: number
      next_move_id: string | null
      powers: Array<{ id: string; amount: number; skip_next_duration_tick: boolean }>
    }>
    piles: Record<'hand' | 'draw' | 'discard' | 'play' | 'exhaust', Array<{
      id: string
      upgrade_level: number
      enchantment: string | null
      enchantment_amount: number
      enchantment_status: number
      affliction: string | null
      affliction_amount: number
      current_cost: number
      default_cost: number
      costs_x: boolean
    }>>
    potions: Array<string | null>
    relics: Array<{
      id: string
      status: number
      stack_count: number
      is_wax: boolean
      is_melted: boolean
    }>
  }
}

export interface CombatActionRecommendation {
  label: string
  verb: string
  cardId: string | null
  targetId: number | null
  score: number
  sequence: string[]
}

export interface CombatSearchResult {
  recommendation: CombatActionRecommendation | null
  alternatives: CombatActionRecommendation[]
  visitedNodes: number
  transpositionsPruned: number
  depthReached: number
  budgetMs: number
  elapsedMs: number
  complete: boolean
  confidence: 'approximate' | 'uncertain'
  reason: string
}

interface SearchNode {
  prefix: number[]
  fingerprints: string[]
  actions: EngineDecisionAction[]
  rootAction: EngineDecisionAction | null
  snapshot: EngineDecisionSnapshot
  score: number
  seen: Set<string>
}

interface RootEvaluation {
  action: EngineDecisionAction
  score: number
  sequence: string[]
  stateSignature: string
}

const DEFAULT_BUDGET_MS = 9_000
const DEFAULT_MAX_NODES = 112
const DEFAULT_BEAM_WIDTH = 10
const DEFAULT_MAX_DEPTH = 7

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function number(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function labelAction(action: EngineDecisionAction): string {
  if (action.card_id) {
    const upgrade = action.card_upgrade ? '+' + action.card_upgrade : ''
    const target = action.target_model_id ? ' → ' + action.target_model_id : ''
    return action.card_id + upgrade + target
  }
  if (action.verb === 'UsePotion') {
    const target = action.target_model_id ? ' → ' + action.target_model_id : ''
    return 'Use potion ' + (action.source_index + 1) + target
  }
  if (action.verb === 'DiscardPotion') return 'Discard potion ' + (action.source_index + 1)
  if (action.verb === 'EndTurn') return 'End turn'
  if (action.verb === 'UndoEndTurn') return 'Undo end turn'
  return action.verb + (action.target_model_id ? ' → ' + action.target_model_id : '')
}

function scoreSnapshot(snapshot: EngineDecisionSnapshot, terminalStatus?: string): number {
  const player = snapshot.state.player
  const enemies = snapshot.state.enemies
  const hp = number(player.current_hp)
  const maxHp = Math.max(1, number(player.max_hp, 1))
  const block = number(player.block)
  const energy = number(player.energy)
  const stars = number(player.stars)
  const enemyHp = enemies.reduce((sum, enemy) => sum + Math.max(0, number(enemy.current_hp)), 0)
  const enemyMaxHp = enemies.reduce((sum, enemy) => sum + Math.max(0, number(enemy.max_hp)), 0)
  const deadEnemies = enemies.filter(enemy => number(enemy.current_hp) <= 0).length
  const livingEnemies = enemies.filter(enemy => number(enemy.current_hp) > 0).length
  const potions = snapshot.state.potions.filter(Boolean).length

  if (terminalStatus === 'wiped' || hp <= 0) return -1_000_000_000
  if (terminalStatus === 'won' || terminalStatus === 'run_won' || livingEnemies === 0) {
    return 1_000_000_000 + hp * 1_000 + block * 10
  }

  // Survival and HP preservation dominate. Enemy progress and retained resources
  // break ties. All combat effects and the resulting state came from the game engine.
  return 200_000_000
    + hp * 1_000
    + (maxHp - hp) * -700
    + deadEnemies * 100_000
    - enemyHp * 20
    + block * 30
    + energy * 14
    + stars * 10
    + potions * 35
    + (enemyMaxHp - enemyHp) * 4
}

function makeRequest(
  base: SpireNetShadowRequest,
  mode: 'decision' | 'branch',
  prefix: number[] = [],
  fingerprints: string[] = []
): SpireNetShadowRequest {
  return {
    ...base,
    mode,
    branch_actions: prefix,
    branch_action_fingerprints: fingerprints
  }
}

function terminalScore(summary: SpireNetShadowSummary): number | null {
  if (summary.status === 'won' || summary.status === 'run_won') return 1_000_000_000 + number(summary.hp_after) * 1_000
  if (summary.status === 'wiped') return -1_000_000_000
  return null
}

function recommendationFromEvaluation(evaluation: RootEvaluation): CombatActionRecommendation {
  return {
    label: labelAction(evaluation.action),
    verb: evaluation.action.verb,
    cardId: evaluation.action.card_id,
    targetId: evaluation.action.target_id,
    score: evaluation.score,
    sequence: evaluation.sequence
  }
}

/**
 * Bounded beam search over independent SpireNet host processes. Every child
 * replays the same verified live MCR prefix, then applies its branch prefix
 * through the host's actual legal-action list. Search quality is approximate
 * because the node, depth and wall-time budgets are bounded.
 */
export async function searchCombatWithSpireNet(
  pool: SpireNetHostPool,
  liveRequest: SpireNetShadowRequest,
  rootSnapshot: EngineDecisionSnapshot,
  options: {
    budgetMs?: number
    maxNodes?: number
    beamWidth?: number
    maxDepth?: number
  } = {}
): Promise<CombatSearchResult> {
  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES
  const beamWidth = options.beamWidth ?? DEFAULT_BEAM_WIDTH
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH
  const started = Date.now()
  const deadline = started + budgetMs

  if (rootSnapshot.actions.length === 0) {
    return {
      recommendation: null,
      alternatives: [],
      visitedNodes: 0,
      transpositionsPruned: 0,
      depthReached: 0,
      budgetMs,
      elapsedMs: Date.now() - started,
      complete: true,
      confidence: 'uncertain',
      reason: 'The current engine decision has no legal actions.'
    }
  }

  let frontier: SearchNode[] = [{
    prefix: [],
    fingerprints: [],
    actions: [],
    rootAction: null,
    snapshot: rootSnapshot,
    score: scoreSnapshot(rootSnapshot),
    seen: new Set([rootSnapshot.state_signature])
  }]
  const bestByRoot = new Map<string, RootEvaluation>()
  // Keep transposition pruning scoped to a root action. Different first moves
  // that converge to the same state still need independent evaluations.
  const transpositions = new Map<string, number>()
  let visitedNodes = 0
  let transpositionsPruned = 0
  let depthReached = 0
  let complete = true

  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth++) {
    if (Date.now() >= deadline || visitedNodes >= maxNodes) {
      complete = false
      break
    }

    const nextFrontier: SearchNode[] = []
    const tasks: Array<{ parent: SearchNode; action: EngineDecisionAction }> = []
    for (const node of frontier) {
      for (const action of node.snapshot.actions) {
        tasks.push({ parent: node, action })
      }
    }

    let offset = 0
    while (offset < tasks.length && Date.now() < deadline && visitedNodes < maxNodes) {
      const capacity = Math.max(1, pool.workerCount)
      const batch = tasks.slice(offset, offset + capacity)
      offset += batch.length

      const batchPromise = Promise.all(batch.map(async task => {
        const prefix = [...task.parent.prefix, task.action.index]
        const fingerprints = [...task.parent.fingerprints, task.action.fingerprint]
        const request = makeRequest(liveRequest, 'branch', prefix, fingerprints)
        const summary = await pool.run(request)
        return { task, prefix, fingerprints, summary }
      }))
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined
      const remainingMs = Math.max(1, deadline - Date.now())
      const timed = await Promise.race([
        batchPromise.then(results => ({ timedOut: false as const, results })),
        new Promise<{ timedOut: true; results: never[] }>(resolve => {
          timeoutHandle = setTimeout(() => resolve({ timedOut: true, results: [] }), remainingMs)
        })
      ])
      if (timeoutHandle) clearTimeout(timeoutHandle)
      if (timed.timedOut) {
        complete = false
        break
      }
      const results = timed.results

      for (const result of results) {
        visitedNodes++
        const rootAction = result.task.parent.rootAction ?? result.task.action
        const actionSequence = [...result.task.parent.actions, result.task.action]
        const summary = result.summary
        let childScore: number
        let childSnapshot: EngineDecisionSnapshot | null = summary.decision_snapshot as EngineDecisionSnapshot | null ?? null

        const terminal = terminalScore(summary)
        if (terminal !== null) {
          childScore = terminal
        } else if (summary.status === 'decision' && childSnapshot) {
          childScore = scoreSnapshot(childSnapshot)
          const signature = childSnapshot.state_signature
          if (result.task.parent.seen.has(signature)) {
            transpositionsPruned++
            continue
          }
          const transpositionKey = rootAction.fingerprint + '|' + signature
          const prior = transpositions.get(transpositionKey)
          if (prior !== undefined && prior >= childScore) {
            transpositionsPruned++
            continue
          }
          transpositions.set(transpositionKey, childScore)
          const seen = new Set(result.task.parent.seen)
          seen.add(signature)
          nextFrontier.push({
            prefix: result.prefix,
            fingerprints: result.fingerprints,
            actions: actionSequence,
            rootAction,
            snapshot: childSnapshot,
            score: childScore,
            seen
          })
        } else {
          // A worker mismatch, unsupported action, or incomplete transition is
          // not scored as a plausible result.
          continue
        }

        const rootKey = rootAction.fingerprint
        const sequence = actionSequence.map(labelAction)
        const existing = bestByRoot.get(rootKey)
        if (!existing || childScore > existing.score) {
          bestByRoot.set(rootKey, {
            action: rootAction,
            score: childScore,
            sequence,
            stateSignature: summary.decision_snapshot?.state_signature ?? ''
          })
        }
      }

      if (Date.now() >= deadline || visitedNodes >= maxNodes) {
        complete = false
        break
      }
    }

    depthReached = depth + 1
    nextFrontier.sort((a, b) => b.score - a.score)
    frontier = nextFrontier.slice(0, beamWidth)
  }

  // Reaching the configured depth cap is truncation, not exhaustive completion.
  if (frontier.length > 0 && depthReached >= maxDepth) {
    complete = false
  }

  const evaluations = [...bestByRoot.values()].sort((a, b) => b.score - a.score)
  if (evaluations.length === 0) {
    return {
      recommendation: null,
      alternatives: [],
      visitedNodes,
      transpositionsPruned,
      depthReached,
      budgetMs,
      elapsedMs: Date.now() - started,
      complete: false,
      confidence: 'uncertain',
      reason: 'No branch produced a verified successor decision or terminal combat result.'
    }
  }

  const best = evaluations[0]!
  const alternatives = evaluations.slice(1, 4).map(recommendationFromEvaluation)
  return {
    recommendation: recommendationFromEvaluation(best),
    alternatives,
    visitedNodes,
    transpositionsPruned,
    depthReached,
    budgetMs,
    elapsedMs: Date.now() - started,
    complete,
    confidence: 'approximate',
    reason: complete
      ? 'Bounded engine-backed beam search. All evaluated transitions used the pinned game assembly; this is not a proof of global optimality.'
      : 'Search stopped at its node or time budget. Recommendations are approximate and limited to the explored branches.'
  }
}
