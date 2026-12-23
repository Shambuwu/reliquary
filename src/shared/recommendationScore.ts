/** One heuristic score contract for additive card recommendations. Not a win probability. */
export interface RecommendationEvidence {
  score: number | null
  baseline: number | null
  pairwiseScore: number | null
  synergyLift: number | null
  coachScore: number | null
  /** Observed inputs, not a statistical confidence interval or success probability. */
  coverage: Array<'community' | 'pairwise' | 'coach'>
  weights: { community: number; coach: number }
  confidence: 'uncalibrated'
}

function rating(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null
}

/** Retain the existing 65/35 policy; missing evidence never contributes a zero. */
export function recommendationScore(input: {
  baseline?: number | null
  pair?: { base: number; score: number } | null
  coach?: number | null
}): RecommendationEvidence {
  const baseline = rating(input.baseline)
  const coachScore = rating(input.coach)
  const pair = input.pair
  const synergyLift = pair && Number.isFinite(pair.base) && pair.base > 0 &&
    Number.isFinite(pair.score) && pair.score >= 0 && Number.isFinite(pair.score / pair.base)
    ? pair.score / pair.base : null
  const coverage: RecommendationEvidence['coverage'] = []
  if (baseline !== null) coverage.push('community')
  if (synergyLift !== null) coverage.push('pairwise')
  if (coachScore !== null) coverage.push('coach')
  // The take-rate ratio only adjusts a measured community baseline. It is not
  // itself a card rating; winner support and take rate are never substitutes.
  const pairwiseScore = baseline === null ? null : Math.max(0, Math.min(100,
    baseline * (synergyLift === null ? 1 : Math.max(0.25, Math.min(4, synergyLift)))))
  const communityWeight = pairwiseScore === null ? 0 : 0.65
  const coachWeight = coachScore === null ? 0 : 0.35
  const total = communityWeight + coachWeight
  const weights = { community: total ? communityWeight / total : 0, coach: total ? coachWeight / total : 0 }
  const score = total === 0 ? null : Math.round(
    (pairwiseScore ?? 0) * weights.community + (coachScore ?? 0) * weights.coach)
  return { score, baseline, pairwiseScore, synergyLift, coachScore, coverage, weights, confidence: 'uncalibrated' }
}

export function scoreCoverage(evidence: RecommendationEvidence): string {
  return `${evidence.coverage.length}/3 sources: ${evidence.coverage.join(', ') || 'none'}; heuristic, uncalibrated`
}
