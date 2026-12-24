import type { Sts2StatPanel } from '@shared/types'
import { scoreCoverage, type RecommendationEvidence } from '@shared/recommendationScore'

/** A single write from current-offer evidence; other panels never overwrite it. */
export function applyCardRecommendation(panel: Sts2StatPanel, evidence: RecommendationEvidence, reasons: string[] = []): void {
  panel.scoreEvidence = evidence
  panel.score = evidence.score
  panel.deckScored = evidence.synergyLift !== null || evidence.coachScore !== null
  panel.reasons = reasons
  const previous = panel.badge
  panel.badge = {
    ...previous,
    score: evidence.score,
    tier: previous?.tier ?? panel.tier ?? null,
    pickRate: previous?.pickRate ?? null,
    actWinDelta: previous?.actWinDelta ?? null,
    runWinDelta: previous?.runWinDelta ?? null,
    winRate: previous?.winRate ?? null,
    sample: previous?.sample ?? null,
    pickLabel: previous?.pickLabel ?? 'Pick',
    sampleLabel: previous?.sampleLabel ?? 'Offers'
  }
  const derived = new Set(['For your deck', 'Deck score', 'Final deck score', 'Base score', 'Score', 'Score evidence'])
  panel.rows = [
    ['Base score', evidence.baseline === null ? '—' : String(evidence.baseline)],
    ['Final deck score', evidence.score === null ? '—' : String(evidence.score)],
    ['Score evidence', scoreCoverage(evidence)],
    ...panel.rows.filter(([label]) => !derived.has(label))
  ]
}
