import {
  searchCombatWithSpireNet,
  type EngineDecisionAction,
  type EngineDecisionSnapshot
} from '../CombatSearchPlanner'
import type { SpireNetShadowRequest, SpireNetShadowSummary, SpireNetHostPool } from '../SpireNetHostClient'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function action(index: number, fingerprint: string): EngineDecisionAction {
  return {
    index,
    fingerprint,
    verb: 'PlayCard',
    source_kind: 'Card',
    source_index: index,
    card_id: 'STRIKE',
    card_upgrade: 0,
    card_cost: 1,
    card_costs_x: false,
    target_id: 1,
    target_model_id: 'SLIME',
    target_hp: 10,
    target_block: 0
  }
}

function snapshot(signature: string, actions: EngineDecisionAction[]): EngineDecisionSnapshot {
  return {
    decision_kind: 'Combat',
    action_count: actions.length,
    actions,
    state_signature: signature,
    state: {
      round_number: 1,
      current_side: 'Player',
      player: {
        current_hp: 50,
        max_hp: 60,
        block: 0,
        energy: 2,
        max_energy: 3,
        stars: 0,
        powers: []
      },
      enemies: [{
        combat_id: 1,
        model_id: 'SLIME',
        current_hp: 10,
        max_hp: 10,
        block: 0,
        next_move_id: 'SLAM',
        powers: []
      }],
      piles: { hand: [], draw: [], discard: [], play: [], exhaust: [] },
      potions: [],
      relics: []
    }
  }
}

export async function runHeadlessPlannerTests(): Promise<void> {
  const root = snapshot('root-state', [
    action(0, 'first-root-action'),
    action(1, 'second-root-action')
  ])
  const converged = snapshot('same-successor-state', [])

  const pool = {
    workerCount: 2,
    run: async (_request: SpireNetShadowRequest): Promise<SpireNetShadowSummary> => ({
      ok: true,
      status: 'decision',
      detail: 'test successor',
      decision_snapshot: converged
    })
  } as unknown as SpireNetHostPool

  const result = await searchCombatWithSpireNet(pool, {
    op: 'shadow_run',
    mode: 'decision',
    exact_replay: true,
    save_json: '{}',
    replay_actions: [],
    replay_events: [],
    replay_complete: true,
    replay_event_count: 0,
    checkpoint_present: true,
    game_version: '0.113.1',
    game_commit: 'd09d48e5',
    model_id_hash: 0,
    replay_header: {
      next_action_id: 0,
      next_checksum_id: 0,
      next_hook_id: 0,
      choice_ids: [],
      reward_ids: []
    },
    expected_live_state: {},
    expected_obs_hash: 0,
    expected_kind: -1,
    expected_n_actions: -1,
    max_steps: 1
  }, root, {
    budgetMs: 1_000,
    maxNodes: 2,
    beamWidth: 2,
    maxDepth: 1
  })

  assert(result.visitedNodes === 2, 'Both convergent root branches must be evaluated.')
  assert(result.recommendation?.verb === 'PlayCard', 'The best root action must remain available.')
  assert(result.alternatives.length === 1, 'A convergent successor must not erase the other root action.')
  assert(!result.complete, 'Hitting the configured depth cap must remain an incomplete search.')
}
