import type { SpireNetShadowRequest, SpireNetShadowSummary } from './SpireNetHostClient'
import type { SpireAdvisorInference } from './SpireAdvisorRuntime'
import type { Sts2CombatAdvisorStep } from '@shared/types'

type Snapshot = NonNullable<SpireNetShadowSummary['decision_snapshot']>
export type PolicyLegalAction = Snapshot['actions'][number]

export function rankActions(inference: SpireAdvisorInference, snapshot: Snapshot) {
  const rows = inference.actions
  const legal = new Map(snapshot.actions.map(action => [action.index, action]))
  if (!rows || rows.length !== snapshot.action_count || inference.n_actions !== snapshot.action_count ||
      legal.size !== rows.length || new Set(rows.map(r => r.row)).size !== rows.length) {
    throw new Error('Policy rows do not match the engine legal actions.')
  }
  return rows.map(row => {
    const action = legal.get(row.row)
    if (!action || !Number.isInteger(row.row) || !Number.isFinite(row.prob) || row.prob < 0) {
      throw new Error('Invalid policy row for this decision.')
    }
    return { action, probability: row.prob, banned: row.banned }
  }).filter(row => !row.banned)
    .sort((a,b) => b.probability - a.probability || a.action.index - b.action.index)
}

export function energyOf(snapshot: Snapshot): number {
  const energy = (snapshot.state.player as { energy?: unknown } | undefined)?.energy
  if (typeof energy !== 'number' || !Number.isFinite(energy) || energy < 0) throw new Error('Invalid engine energy.')
  return energy
}

// Each branch starts from the same verified replay. The model sees the complete
// observation/action history, including the hypothetical choices made so far.
export async function planTurn(
  request: SpireNetShadowRequest, root: SpireNetShadowSummary, first: PolicyLegalAction,
  toStep: (action: PolicyLegalAction, energy: number) => Sts2CombatAdvisorStep,
  run: (request: SpireNetShadowRequest) => Promise<SpireNetShadowSummary>,
  infer: (result: SpireNetShadowSummary) => Promise<SpireAdvisorInference>,
  current: () => boolean,
  publish: (steps: Sts2CombatAdvisorStep[], note: string, complete: boolean) => void
): Promise<void> {
  const start = root.decision_snapshot!
  const steps = [toStep(first, energyOf(start))]
  const seen = new Set([start.state_signature])
  const indices: number[] = [], fingerprints: string[] = []
  let action = first
  const report = (note: string, complete = false): void => {
    if (current()) publish(steps.slice(), note, complete)
  }
  try {
    while (current()) {
      if (action.verb === 'EndTurn') return report('End turn', true)
      if (root.branch_depth !== 0) return report('Run SpireNet repair to enable full turns.')
      if (steps.length >= 24) return report('Preview limit reached')
      report('Planning…')
      indices.push(action.index)
      fingerprints.push(action.fingerprint)
      const next = await run({ ...request, branch_actions: indices.slice(),
        branch_action_fingerprints: fingerprints.slice(), max_steps: indices.length + 1 })
      if (!current()) return
      if (!next.live_state_match || next.branch_depth !== indices.length) {
        throw new Error(next.detail || 'Unverified turn prefix')
      }
      if (next.status === 'turn_finished' || next.status === 'run_won' || next.status === 'won') {
        return report('Turn or combat ends', true)
      }
      const snapshot = next.decision_snapshot
      if (!next.ok || next.status !== 'decision' || !snapshot || !next.trailing_obs ||
          next.policy_history?.length !== root.policy_history!.length + indices.length ||
          !indices.every((index, i) => next.policy_history![root.policy_history!.length + i]?.action === index)) {
        throw new Error(next.detail || 'Incomplete branch observation')
      }
      if (snapshot.state.round_number !== start.state.round_number ||
          snapshot.state.current_side !== start.state.current_side) return report('Turn ends', true)
      if (seen.has(snapshot.state_signature)) return report('Repeated state · partial plan')
      seen.add(snapshot.state_signature)
      const energy = energyOf(snapshot)
      steps[steps.length - 1] = { ...steps[steps.length - 1]!, energyAfter: energy }
      const prediction = await infer(next)
      if (!current()) return
      const best = rankActions(prediction, snapshot)[0]
      if (!best) return report('No further policy choice')
      action = best.action
      steps.push(toStep(action, energy))
    }
  } catch (error) {
    if (current()) {
      console.warn('[SpireNet] Turn preview stopped', String(error))
      report('Partial plan · continuation unavailable')
    }
  }
}
