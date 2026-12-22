import {
  searchCombatWithSpireNet,
  type EngineDecisionAction,
  type EngineDecisionSnapshot
} from '../CombatSearchPlanner'
import type { SpireNetShadowRequest, SpireNetShadowSummary, SpireNetHostPool } from '../SpireNetHostClient'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function action(
  index: number,
  fingerprint: string,
  cardId = 'STRIKE',
  overrides: Partial<EngineDecisionAction> = {}
): EngineDecisionAction {
  return {
    index, fingerprint, verb: 'PlayCard', source_kind: 'Card', source_index: index,
    card_id: cardId, card_upgrade: 0, card_cost: 1, card_costs_x: false,
    target_id: 1, target_model_id: 'SLIME', target_hp: 10, target_block: 0,
    decision_kind: 'Combat', selection_kind: null, selection_prompt: null, selection_pile: null,
    source_id: cardId, potion_id: null, target_name: 'Slime', target_side: 'enemy',
    target_is_self: false, target_type: 'AnyEnemy', ...overrides
  }
}

function snapshot(
  signature: string,
  actions: EngineDecisionAction[],
  enemyPowers: Array<{ id: string; amount: number; type: string }> = []
): EngineDecisionSnapshot {
  return {
    decision_kind: 'Combat', action_count: actions.length, actions, state_signature: signature,
    state: {
      round_number: 1, current_side: 'Player',
      player: { current_hp: 50, max_hp: 60, block: 0, energy: 2, max_energy: 3, stars: 0, powers: [] },
      enemies: [{
        combat_id: 1, model_id: 'SLIME', current_hp: 10, max_hp: 10, block: 0, next_move_id: 'SLAM',
        powers: enemyPowers.map(power => ({ ...power, skip_next_duration_tick: false }))
      }],
      allies: [],
      piles: { hand: [], draw: [], discard: [], play: [], exhaust: [] },
      potions: ['HEALING_POTION'], relics: []
    }
  }
}

function baseRequest(): SpireNetShadowRequest {
  return {
    op: 'shadow_run', mode: 'decision', exact_replay: true, save_json: '{}',
    replay_actions: [], replay_events: [], replay_complete: true, replay_event_count: 0,
    checkpoint_present: true, game_version: '0.115.0', game_commit: 'test', model_id_hash: 0,
    replay_header: { next_action_id: 0, next_checksum_id: 0, next_hook_id: 0, choice_ids: [], reward_ids: [] },
    expected_live_state: {}, expected_obs_hash: 0, expected_kind: -1, expected_n_actions: -1, max_steps: 1
  }
}

export async function runHeadlessPlannerTests(): Promise<void> {
  const root = snapshot('root-state', [
    action(0, 'strike', 'STRIKE'),
    action(1, 'defend', 'DEFEND'),
    action(2, 'neutralize', 'NEUTRALIZE', { card_cost: 0 }),
    action(3, 'potion', 'FIRE_POTION', {
      verb: 'UsePotion', source_kind: 'PotionSlot', source_id: 'FIRE_POTION',
      potion_id: 'FIRE_POTION', card_id: null, target_type: 'AnyEnemy'
    })
  ])
  const pool = {
    workerCount: 2,
    run: async (request: SpireNetShadowRequest): Promise<SpireNetShadowSummary> => {
      const fp = request.branch_action_fingerprints?.[0]
      const weak = fp === 'neutralize'
      const damage = fp === 'strike' || weak
      const successor = snapshot('successor-' + fp, [],
        weak ? [{ id: 'WEAK_POWER', amount: 1, type: 'Debuff' }] : [])
      if (damage) successor.state.enemies[0]!.current_hp = 7
      if (fp === 'defend') successor.state.player.block = 5
      return { ok: true, status: 'decision', detail: 'test successor', decision_snapshot: successor }
    }
  } as unknown as SpireNetHostPool
  const result = await searchCombatWithSpireNet(pool, baseRequest(), root, {
    budgetMs: 1_000, maxNodes: 2, beamWidth: 2, maxDepth: 1
  })
  assert(result.visitedNodes === 4, 'Every legal root action must be evaluated even when maxNodes is lower.')
  assert(result.rootActionsEvaluated === 4, 'All scored opening actions must be counted.')
  assert(result.rootActionsTotal === 4, 'All legal opening actions must be counted.')
  assert(result.recommendation?.cardId === 'NEUTRALIZE', 'Neutralize Weak must affect the recommendation score.')
  assert(result.recommendation?.sequence[0]?.kind === 'play-card', 'Card plays must be structured steps.')
  assert(result.recommendation?.sequence[0]?.targetSide === 'enemy', 'Enemy targets must be preserved.')
  assert(result.recommendation?.sequence[0]?.targetName === 'Slime', 'Target names must be preserved.')

  const energyRoot = snapshot('energy-root', [
    action(0, 'turbo', 'TURBO', { card_cost: 1 })
  ])
  energyRoot.state.player.energy = 3
  const energyPool = {
    workerCount: 1,
    run: async (request: SpireNetShadowRequest): Promise<SpireNetShadowSummary> => {
      const prefix = request.branch_action_fingerprints?.join('>')
      if (prefix === 'turbo') {
        const afterTurbo = snapshot('after-turbo', [
          action(0, 'energy-potion', 'ENERGY_POTION', {
            verb: 'UsePotion', source_kind: 'PotionSlot', source_id: 'ENERGY_POTION',
            potion_id: 'ENERGY_POTION', card_id: null, target_type: 'Self', target_is_self: true
          })
        ])
        afterTurbo.state.player.energy = 4
        afterTurbo.state.potions = ['ENERGY_POTION']
        return { ok: true, status: 'decision', detail: 'Turbo generated energy', decision_snapshot: afterTurbo }
      }
      if (prefix === 'turbo>energy-potion') {
        const afterPotion = snapshot('after-energy-potion', [
          action(0, 'three-cost-card', 'THREE_COST_CARD', { card_cost: 3 })
        ])
        afterPotion.state.player.energy = 6
        afterPotion.state.potions = [null]
        return { ok: true, status: 'decision', detail: 'Energy potion generated energy', decision_snapshot: afterPotion }
      }
      if (prefix === 'turbo>energy-potion>three-cost-card') {
        const afterCard = snapshot('after-three-cost-card', [])
        afterCard.state.player.energy = 3
        afterCard.state.potions = [null]
        afterCard.state.enemies[0]!.current_hp = 0
        return { ok: true, status: 'decision', detail: 'Three-energy card paid by accumulated resources', decision_snapshot: afterCard }
      }
      throw new Error('Unexpected energy test branch: ' + prefix)
    }
  } as unknown as SpireNetHostPool
  const energyResult = await searchCombatWithSpireNet(
    energyPool, baseRequest(), energyRoot,
    { budgetMs: 1_000, maxNodes: 8, beamWidth: 4, maxDepth: 3 }
  )
  const energySequence = energyResult.recommendation?.sequence ?? []
  assert(energySequence.length === 3, 'Energy-generating cards and potions must be included in the finite action sequence.')
  assert(energySequence[0]?.cardId === 'TURBO' && energySequence[0]?.energyBefore === 3 && energySequence[0]?.energyAfter === 4,
    'The card energy refund must use the engine-reported 3-to-4 energy transition.')
  assert(energySequence[1]?.potionId === 'ENERGY_POTION' && energySequence[1]?.energyBefore === 4 && energySequence[1]?.energyAfter === 6,
    'The energy potion must appear as an action and report its 4-to-6 energy transition.')
  assert(energySequence[2]?.cardId === 'THREE_COST_CARD' && energySequence[2]?.energyBefore === 6 && energySequence[2]?.energyAfter === 3,
    'The three-energy card must only appear after the actual engine reports six energy.')

  const discard = action(0, 'discard-hand-card', 'DAGGER_SPRAY', {
    verb: 'SelectCard', decision_kind: 'CardSelect', selection_kind: 'HandDiscard',
    selection_prompt: 'DISCARD_CARDS', selection_pile: 'Hand'
  })
  const discardPool = {
    workerCount: 1,
    run: async (): Promise<SpireNetShadowSummary> => ({
      ok: true, status: 'decision', detail: 'discard choice', decision_snapshot: snapshot('discard-next', [])
    })
  } as unknown as SpireNetHostPool
  const discardResult = await searchCombatWithSpireNet(
    discardPool, baseRequest(), snapshot('discard-root', [discard]),
    { budgetMs: 1_000, maxNodes: 1, beamWidth: 1, maxDepth: 1 }
  )
  assert(discardResult.recommendation?.sequence[0]?.kind === 'discard-card', 'HandDiscard must be labeled as discard.')
  assert(discardResult.recommendation?.sequence[0]?.cardId === 'DAGGER_SPRAY', 'Discarded card identity must be included.')

  const potion = action(0, 'potion-use', 'FIRE_POTION', {
    verb: 'UsePotion', source_kind: 'PotionSlot', source_id: 'FIRE_POTION',
    potion_id: 'FIRE_POTION', card_id: null, target_side: 'enemy', target_name: 'Slime'
  })
  const potionPool = {
    workerCount: 1,
    run: async (): Promise<SpireNetShadowSummary> => ({
      ok: true, status: 'decision', detail: 'potion branch', decision_snapshot: snapshot('potion-next', [])
    })
  } as unknown as SpireNetHostPool
  const potionResult = await searchCombatWithSpireNet(
    potionPool, baseRequest(), snapshot('potion-root', [potion]),
    { budgetMs: 1_000, maxNodes: 1, beamWidth: 1, maxDepth: 1 }
  )
  assert(potionResult.recommendation?.sequence[0]?.kind === 'use-potion', 'Potions must be in the recommendation sequence.')
  assert(potionResult.recommendation?.sequence[0]?.potionId === 'FIRE_POTION', 'Potion identity must be carried.')
}
