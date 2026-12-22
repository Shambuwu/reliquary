import type { Sts2CombatAdvisorStep, Sts2CombatAdvisorStepKind } from '@shared/types'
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
  decision_kind: string
  selection_kind: string | null
  selection_prompt: string | null
  selection_pile: string | null
  source_id: string | null
  potion_id: string | null
  target_name: string | null
  target_side: 'ally' | 'enemy' | null
  target_is_self: boolean
  target_type: string | null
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
      powers: Array<{ id: string; amount: number; type: string; skip_next_duration_tick: boolean }>
    }
    enemies: Array<{
      combat_id: number | null
      model_id: string
      current_hp: number
      max_hp: number
      block: number
      next_move_id: string | null
      powers: Array<{ id: string; amount: number; type: string; skip_next_duration_tick: boolean }>
    }>
    allies: Array<{
      model_id: string
      name: string
      current_hp: number
      max_hp: number
      block: number
      is_player: boolean
      powers: Array<{ id: string; amount: number; type: string; skip_next_duration_tick: boolean }>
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
  sequence: Sts2CombatAdvisorStep[]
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
  rootActionsEvaluated: number
  rootActionsTotal: number
  reason: string
}

interface SearchNode {
  prefix: number[]
  fingerprints: string[]
  steps: Sts2CombatAdvisorStep[]
  rootAction: EngineDecisionAction | null
  snapshot: EngineDecisionSnapshot
  score: number
  seen: Set<string>
}

interface RootEvaluation {
  action: EngineDecisionAction
  score: number
  sequence: Sts2CombatAdvisorStep[]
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

function humanizeModelId(id: string | null | undefined): string {
  return (id ?? '').replace(/[_-]+/g, ' ').toLowerCase().replace(/\b\w/g, value => value.toUpperCase()).trim()
}

function actionKind(action: EngineDecisionAction): Sts2CombatAdvisorStepKind {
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

function labelAction(action: EngineDecisionAction, kind = actionKind(action)): string {
  const card = humanizeModelId(action.card_id ?? action.source_id)
  const potion = humanizeModelId(action.potion_id ?? action.source_id)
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
    default: return humanizeModelId(action.verb) || action.verb
  }
}

function actionStep(
  action: EngineDecisionAction,
  energyBefore: number,
  energyAfter: number | null
): Sts2CombatAdvisorStep {
  const kind = actionKind(action)
  return {
    kind, label: labelAction(action, kind), verb: action.verb, decisionKind: action.decision_kind,
    selectionKind: action.selection_kind, selectionPrompt: action.selection_prompt,
    selectionPile: action.selection_pile, sourceKind: action.source_kind, sourceIndex: action.source_index,
    sourceId: action.source_id, cardId: action.card_id, cardUpgrade: action.card_upgrade,
    potionId: action.potion_id ?? (kind === 'use-potion' || kind === 'discard-potion' ? action.source_id : null),
    targetId: action.target_id, targetModelId: action.target_model_id, targetName: action.target_name,
    targetSide: action.target_side, targetIsSelf: action.target_is_self, targetType: action.target_type,
    energyBefore, energyAfter
  }
}

function cappedPowerValue(power: { id: string; amount: number; type: string }, side: 'enemy' | 'player' | 'ally'): number {
  const stacks = Math.min(10, Math.abs(number(power.amount)))
  if (stacks === 0) return 0
  if (power.type === 'Debuff') {
    // Game ModelDb slugifies class names: WeakPower -> WEAK_POWER (not WEAK).
    const perStack = power.id.includes('WEAK') ? 145
      : power.id.includes('VULNERABLE') ? 90
        : power.id.includes('POISON') ? 18 : 58
    return side === 'enemy' ? stacks * perStack : -stacks * (side === 'player' ? 105 : 82)
  }
  if (power.type === 'Buff') return side === 'enemy' ? -stacks * 28 : stacks * (side === 'player' ? 32 : 46)
  return 0
}

function scoreSnapshot(snapshot: EngineDecisionSnapshot, terminalStatus?: string): number {
  const player = snapshot.state.player
  const enemies = snapshot.state.enemies
  const allies = snapshot.state.allies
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
  const enemyPowerValue = enemies.reduce((sum, enemy) =>
    sum + enemy.powers.reduce((value, power) => value + cappedPowerValue(power, 'enemy'), 0), 0)
  const playerPowerValue = player.powers.reduce((sum, power) => sum + cappedPowerValue(power, 'player'), 0)
  const allyPowerValue = allies.reduce((sum, ally) =>
    sum + ally.powers.reduce((value, power) => value + cappedPowerValue(power, 'ally'), 0), 0)

  if (terminalStatus === 'wiped' || hp <= 0) return -1_000_000_000
  if (terminalStatus === 'won' || terminalStatus === 'run_won' || livingEnemies === 0) {
    return 1_000_000_000 + hp * 1_000 + block * 10
  }
  // All effects are executed by the real game engine; rank resulting status effects too.
  return 200_000_000 + hp * 1_000 + (maxHp - hp) * -700
    - enemyHp * 20 + deadEnemies * 100_000 + block * 30 + energy * 14 + stars * 10
    + potions * 8 + (enemyMaxHp - enemyHp) * 4
    + enemyPowerValue + playerPowerValue + allyPowerValue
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
  options: { budgetMs?: number; maxNodes?: number; beamWidth?: number; maxDepth?: number } = {}
): Promise<CombatSearchResult> {
  const budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_NODES
  const beamWidth = options.beamWidth ?? DEFAULT_BEAM_WIDTH
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH
  const started = Date.now()
  const deadline = started + budgetMs
  const rootActionsTotal = rootSnapshot.actions.length

  if (rootActionsTotal === 0) return {
    recommendation: null, alternatives: [], visitedNodes: 0, transpositionsPruned: 0,
    depthReached: 0, budgetMs, elapsedMs: Date.now() - started, complete: true,
    confidence: 'uncertain', rootActionsEvaluated: 0, rootActionsTotal: 0,
    reason: 'The current engine decision has no legal actions.'
  }

  const root: SearchNode = {
    prefix: [], fingerprints: [], steps: [], rootAction: null, snapshot: rootSnapshot,
    score: scoreSnapshot(rootSnapshot), seen: new Set([rootSnapshot.state_signature])
  }
  let frontier: SearchNode[] = []
  const bestByRoot = new Map<string, RootEvaluation>()
  const transpositions = new Map<string, number>()
  let visitedNodes = 0, transpositionsPruned = 0, depthReached = 0
  let rootActionsEvaluated = 0, branchFailures = 0, complete = true

  const evaluate = (
    task: { parent: SearchNode; action: EngineDecisionAction },
    summary: SpireNetShadowSummary,
    nextFrontier: SearchNode[]
  ): void => {
    visitedNodes++
    const rootAction = task.parent.rootAction ?? task.action
    const scoreTerminal = terminalScore(summary)
    const childSnapshot = summary.decision_snapshot as EngineDecisionSnapshot | null | undefined
    const energyBefore = task.parent.snapshot.state.player.energy
    const energyAfter = childSnapshot?.state.player.energy ?? null
    if (!Number.isFinite(energyBefore) || energyBefore < 0 ||
        (childSnapshot && (energyAfter === null || !Number.isFinite(energyAfter) || energyAfter < 0))) {
      branchFailures++
      return
    }
    const actionSequence = [...task.parent.steps, actionStep(task.action, energyBefore, energyAfter)]
    let childScore: number
    if (scoreTerminal !== null) childScore = scoreTerminal
    else if (summary.status === 'decision' && childSnapshot) childScore = scoreSnapshot(childSnapshot)
    else { branchFailures++; return }

    const rootKey = rootAction.fingerprint
    const current = bestByRoot.get(rootKey)
    if (!current || childScore > current.score) {
      bestByRoot.set(rootKey, {
        action: rootAction, score: childScore, sequence: actionSequence,
        stateSignature: childSnapshot?.state_signature ?? ''
      })
    }
    // Root action has been scored. Cycle/transposition pruning only stops deeper expansion.
    if (!childSnapshot || scoreTerminal !== null) return
    const signature = childSnapshot.state_signature
    if (task.parent.seen.has(signature)) { transpositionsPruned++; return }
    const key = rootKey + '|' + signature
    const prior = transpositions.get(key)
    if (prior !== undefined && prior >= childScore) { transpositionsPruned++; return }
    transpositions.set(key, childScore)
    const seen = new Set(task.parent.seen)
    seen.add(signature)
    nextFrontier.push({
      prefix: [...task.parent.prefix, task.action.index],
      fingerprints: [...task.parent.fingerprints, task.action.fingerprint],
      steps: actionSequence, rootAction, snapshot: childSnapshot, score: childScore, seen
    })
  }

  // First pass: every legal opener is evaluated, even if it is late in hand order
  // or the deeper-search node budget is small.
  const roots = rootSnapshot.actions.map(action => ({ parent: root, action }))
  const batchSize = Math.max(1, pool.workerCount)
  for (let offset = 0; offset < roots.length; offset += batchSize) {
    const results = await Promise.all(roots.slice(offset, offset + batchSize).map(async task => {
      try {
        const summary = await pool.run(makeRequest(
          liveRequest, 'branch', [task.action.index], [task.action.fingerprint]
        ))
        return { task, summary: summary as SpireNetShadowSummary | null }
      } catch { return { task, summary: null } }
    }))
    for (const result of results) {
      if (!result.summary) { visitedNodes++; branchFailures++; continue }
      const existed = bestByRoot.has(result.task.action.fingerprint)
      evaluate(result.task, result.summary, frontier)
      if (!existed && bestByRoot.has(result.task.action.fingerprint)) rootActionsEvaluated++
    }
  }
  depthReached = 1

  const nodeLimit = Math.max(maxNodes, rootActionsTotal)
  if (Date.now() >= deadline || visitedNodes >= nodeLimit) complete = false
  frontier.sort((a, b) => b.score - a.score)
  frontier = frontier.slice(0, beamWidth)

  // Second pass: beam search deeper branches after all root actions have been tested.
  for (let depth = 1; depth < maxDepth && frontier.length > 0; depth++) {
    if (Date.now() >= deadline || visitedNodes >= nodeLimit) { complete = false; break }
    const nextFrontier: SearchNode[] = []
    const tasks: Array<{ parent: SearchNode; action: EngineDecisionAction }> = []
    for (const node of frontier) for (const action of node.snapshot.actions) tasks.push({ parent: node, action })

    let offset = 0
    while (offset < tasks.length && Date.now() < deadline && visitedNodes < nodeLimit) {
      const batch = tasks.slice(offset, offset + Math.max(1, pool.workerCount))
      offset += batch.length
      const requestBatch = Promise.all(batch.map(async task => {
        try {
          const summary = await pool.run(makeRequest(
            liveRequest, 'branch', [...task.parent.prefix, task.action.index],
            [...task.parent.fingerprints, task.action.fingerprint]
          ))
          return { task, summary: summary as SpireNetShadowSummary | null }
        } catch { return { task, summary: null } }
      }))
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined
      const remaining = Math.max(1, deadline - Date.now())
      const timed = await Promise.race([
        requestBatch.then(results => ({ timedOut: false as const, results })),
        new Promise<{ timedOut: true; results: never[] }>(resolve => {
          timeoutHandle = setTimeout(() => resolve({ timedOut: true, results: [] }), remaining)
        })
      ])
      if (timeoutHandle) clearTimeout(timeoutHandle)
      if (timed.timedOut) { complete = false; break }
      for (const result of timed.results) {
        if (result.summary) evaluate(result.task, result.summary, nextFrontier)
        else { visitedNodes++; branchFailures++ }
      }
      if (Date.now() >= deadline || visitedNodes >= nodeLimit) { complete = false; break }
    }
    depthReached = depth + 1
    nextFrontier.sort((a, b) => b.score - a.score)
    frontier = nextFrontier.slice(0, beamWidth)
  }

  if (frontier.length > 0 && depthReached >= maxDepth) complete = false
  if (branchFailures > 0) complete = false
  const evaluations = [...bestByRoot.values()].sort((a, b) => b.score - a.score)
  const suffix = branchFailures > 0 ? ' ' + branchFailures + ' branch(es) did not produce a verified successor.' : ''
  if (evaluations.length === 0) return {
    recommendation: null, alternatives: [], visitedNodes, transpositionsPruned, depthReached,
    budgetMs, elapsedMs: Date.now() - started, complete: false, confidence: 'uncertain',
    rootActionsEvaluated, rootActionsTotal,
    reason: 'No legal opening action produced a verified successor decision or terminal combat result.' + suffix
  }
  return {
    recommendation: recommendationFromEvaluation(evaluations[0]!),
    alternatives: evaluations.slice(1, 4).map(recommendationFromEvaluation),
    visitedNodes, transpositionsPruned, depthReached, budgetMs,
    elapsedMs: Date.now() - started, complete, confidence: 'approximate',
    rootActionsEvaluated, rootActionsTotal,
    reason: (complete
      ? 'Every legal opening action was evaluated, followed by bounded engine-backed beam search. All transitions used the pinned game assembly; this is not a proof of global optimality.'
      : 'Every legal opening action was attempted; deeper search stopped at its node or time budget. Scores are approximate and limited to evaluated branches.')
      + suffix
  }
}
