import type { Sts2HeadlessAdvisorState } from '@shared/types'

/**
 * Merge an advisor update. Keep reference and timestamp for semantically equal
 * wire state: repeated idle/preparing/rejected polls are not new information.
 * This is only a publication gate; it must not gate replay accumulation,
 * freshness verification or any of the state machine's transitions.
 */
export function mergeHeadlessAdvisorState(
  previous: Sts2HeadlessAdvisorState,
  update: Partial<Omit<Sts2HeadlessAdvisorState, 'updatedAt'>>,
  now = Date.now()
): Sts2HeadlessAdvisorState {
  const clearOldRecommendation = update.status !== undefined &&
    update.status !== 'searching' &&
    update.status !== 'recommended' &&
    update.recommendation === undefined
  const next = {
    ...previous,
    ...update,
    ...(clearOldRecommendation ? {
      turnNote: undefined,
      recommendation: null,
      alternatives: [],
      searchNodes: 0,
      rootActionsEvaluated: 0,
      rootActionsTotal: 0,
      searchDepth: 0,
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
    } : {}),
    updatedAt: previous.updatedAt
  }
  // Both objects inherit the previous timestamp. Comparing their serializable
  // payload includes actual recommendations and all diagnostics, not only status.
  if (JSON.stringify(next) === JSON.stringify(previous)) return previous
  return { ...next, updatedAt: now }
}
