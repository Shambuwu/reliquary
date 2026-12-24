import type { Sts2HeadlessAdvisorState } from '@shared/types'
import type { RawSnapshot } from '../scry/readerProtocol'

/** Only a fresh RunState roster establishes multiplayer here. A solo-looking
 * or missing roster still needs the full checkpoint verifier. */
export function multiplayerAdvisorUpdate(raw: RawSnapshot | null) {
  const count = raw?.nGame?.playerCount
  if (raw?.readFailures?.nGame || typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 1) return null
  return {
    status: 'unavailable' as const,
    diagnosticKind: 'multiplayer' as const,
    detail: 'Multiplayer combat advice is unsupported. The live run reports ' + count + ' players.',
    liveStateMatch: null,
    comparedFields: 0,
    replayEvents: raw?.combatReplay?.eventCount ?? 0,
    gameVersion: raw?.combatReplay?.version ?? null,
    gameCommit: raw?.combatReplay?.gitCommit ?? null,
    rngValidation: null
  }
}

/** Describe only an explicit host status or our independent root proof's
 * known missing-field / different-field result. Never diagnose a retry as
 * a state mismatch or prescribe repair for an unrelated error. */
export function rejectedDiagnosticKind(
  hostStatus: string, hostMatched: boolean | undefined, classProofFailure: string | null
): Sts2HeadlessAdvisorState['diagnosticKind'] {
  if (hostMatched === true && classProofFailure) {
    if (classProofFailure.startsWith('Repair SpireNet to verify ') &&
        classProofFailure.endsWith(' (host decision snapshot omitted the observation).')) return 'host-repair'
    if (classProofFailure.endsWith(' differs from the host decision snapshot. Policy output was not requested.')) return 'state-mismatch'
  }
  return hostStatus === 'state_mismatch' ? 'state-mismatch' : undefined
}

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
    ...(update.status !== undefined ? { diagnosticKind: undefined, ...(previous.multiplayerComparison ? { multiplayerComparison: null } : {}) } : {}),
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
