/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from 'node:assert/strict'
import { recommendationScore } from '@shared/recommendationScore'
import { CodexClient } from './CodexClient'
import { Sts2ScryProvider } from '../scry/provider'
import { readSkipFixture, runSkipGeometryTests } from '../scry/skipGeometry.test'
import { applyCardRecommendation } from '../scry/recommendationPanel'

const neutral = { base: 0.5, score: 0.5, reasons: [], contributions: [] }
const boosted = { base: 0.25, score: 0.5, reasons: ['measured pair'], contributions: [{ id: 'STRIKE', sourceType: 'card', name: 'Strike', lift: 2, winRate: 0.6 }] }
function client(): any {
  const c: any = new CodexClient()
  c.snap = {
    apiVersion: 1, ids: { cards: ['A', 'B', 'C', 'D'], relics: [], potions: [] },
    metrics: { cards: { A: { score: 65 }, B: { score: 70 }, C: {}, D: {} }, relics: {}, potions: {} },
    names: { A: 'A', B: 'B', C: 'C', D: 'D' }, skip: { pick_rate: 12 }
  }
  c.state = 'ready'
  return c
}
const raw = (source = 'cardReward', ids = ['A', 'B']) => ({ source, items: ids.map(id => ({ id, kind: 'card', cx: 0.5, cy: 0.5, w: 0.2, h: 0.4, isHovered: true })) })
function provider(c: any): any {
  const p: any = new Sts2ScryProvider({ emit: () => {}, onProcess: () => {} })
  p.codex = c
  p.character = 'IRONCLAD'
  p.deckSnapshot = ['STRIKE', 'STRIKE']
  p.deckSnapshotComplete = true
  p.deckHash = 'STRIKE:0,STRIKE:0'
  c.contextStats = (item: any) => ({ known: true, rows: [['Score', '65']], score: c.snap.metrics.cards[item.id]?.score ?? null, badge: { score: 65, tier: 'B', pickRate: 44, actWinDelta: null, runWinDelta: 3, winRate: 55, sample: 100, pickLabel: 'Pick', sampleLabel: 'Offers' } })
  return p
}

export async function runRecommendationTests(): Promise<void> {
  // Audit reproductions: missing coach fabricated 46, coach-only 100 became 35,
  // and baseline 65 at 2x was 77 in reward panels but 100 in watchlist/Skip.
  assert.equal(Math.round(70 * 0.65 + 0 * 0.35), 46)
  assert.equal(Math.round(0 * 0.65 + 100 * 0.35), 35)
  assert.equal(65 + 12 * Math.log2(2), 77)
  assert.equal(recommendationScore({ baseline: 70 }).score, 70)
  assert.equal(recommendationScore({ coach: 100 }).score, 100)
  assert.equal(recommendationScore({ baseline: 65, pair: boosted }).score, 100)
  assert.equal(recommendationScore({ baseline: 70, pair: neutral }).score, 70)
  assert.equal(recommendationScore({ baseline: 70, coach: 100 }).score, 81)
  assert.equal(recommendationScore({ baseline: 0, coach: 100 }).score, 35, 'real zero remains evidence')
  assert.equal(recommendationScore({ pair: boosted }).score, null, 'take rate/lift alone is not quality')
  assert.equal(recommendationScore({ baseline: NaN, coach: Infinity }).score, null)
  assert.equal(recommendationScore({ baseline: 70, pair: { base: 0, score: 1 } }).score, 70)
  assert.equal(recommendationScore({ baseline: 70, pair: { base: 1, score: NaN } }).synergyLift, null)
  assert.deepEqual(recommendationScore({ baseline: 70 }).weights, { community: 1, coach: 0 })
  assert.deepEqual(recommendationScore({ coach: 100 }).weights, { community: 0, coach: 1 })

  const c = client()
  const requests: any[] = []
  c.post = async (_path: string, body: any) => {
    requests.push(body)
    return { ranked: [{ id: 'A', ...boosted }, { id: 'B', ...neutral }, { id: 'D', base: 0.3, score: null }] }
  }
  c.get = async (path: string) => {
    requests.push(path)
    return path.includes('pick-coach') ? { available: true, offers: [
      { id: 'A', coach_score: 80 }, { id: 'B' }, { id: 'C', coach_score: 100 }
    ], target: { win_rate: 60, similarity: 80, share: 10 } } : { available: true, items: [{ etype: 'cards', id: 'D', name: 'D', support: 95 }] }
  }
  const advice = await c.adviseForRun('IRONCLAD', ['STRIKE', 'STRIKE'], ['RELIC'], ['A', 'B', 'C', 'D'])
  assert.equal(advice.B.coach.score, null, 'missing API coach score is not zero')
  assert.equal(advice.D.pair, null, 'missing API pair score is not zero')
  assert.deepEqual(requests.find(r => typeof r !== 'string').deck, ['cards:STRIKE', 'cards:STRIKE', 'relics:RELIC'])
  assert.ok(requests.some(r => typeof r === 'string' && decodeURIComponent(r).includes('cards=STRIKE,STRIKE')), 'coach keeps duplicates')
  const list = await c.watchlist('IRONCLAD', ['STRIKE', 'STRIKE'], ['RELIC'], 20, ['A', 'B', 'C', 'D'])
  assert.equal(list.find((r: any) => r.id === 'D'), undefined, 'winner support never fabricates a score')
  assert.equal(list.find((r: any) => r.id === 'C').score, 100, 'coach-only candidate survives')
  assert.equal(list.find((r: any) => r.id === 'B').score, 70)
  assert.equal(list.find((r: any) => r.id === 'A').score, 93)
  const skip = await c.skipRecommendation('IRONCLAD', ['STRIKE', 'STRIKE'], ['RELIC'], ['A', 'B'], advice)
  assert.equal(skip.bestCardScore, 93)
  assert.equal(skip.skipScore, null)
  assert.equal(skip.decision, 'UNAVAILABLE')
  const partial = await c.skipRecommendation('IRONCLAD', ['STRIKE'], [], ['A', 'D'], advice)
  assert.equal(partial.decision, 'UNAVAILABLE', 'unknown alternative never yields a verdict')
  assert.equal(partial.ratedOffers, 1)
  assert.equal(partial.totalOffers, 2)
  assert.equal(partial.bestCardScore, 93)
  const duplicates = await c.skipRecommendation('IRONCLAD', ['STRIKE'], [], ['A', 'A', 'D'], advice)
  assert.equal(duplicates.ratedOffers, 2)
  assert.equal(duplicates.totalOffers, 3)
  c.snap.skip = {pick_rate: 0, offered: 100}
  const zero = await c.skipRecommendation('IRONCLAD', ['STRIKE'], [], ['A'], {...advice, A: {...advice.A, target:{winRate:0}}})
  assert.equal(zero.communitySkipRate, 0)
  assert.equal(zero.communitySkipOffers, 100)
  assert.equal(zero.runWinRate, 0, 'genuine numeric zero is preserved, not fabricated')
  c.snap.skip = {}
  const missing = await c.skipRecommendation('IRONCLAD', ['STRIKE'], [], ['A'], {A:{...advice.A,target:null}})
  assert.equal(missing.communitySkipRate, null)
  assert.equal(missing.communitySkipOffers, null)
  assert.equal(missing.runWinRate, null)
  const originalGet = c.get
  for (const value of [0, null, undefined]) {
    c.get = async () => ({available:true,offers:[{id:'A',coach_score:80}],target:{win_rate:value}})
    const parsed = await c.pickCoach('IRONCLAD', ['STRIKE'], [], ['A'])
    assert.equal(parsed.target.winRate, value === 0 ? 0 : null, 'API parser preserves zero without defaulting missing to zero')
  }
  c.get = originalGet
  runSkipGeometryTests()
  const skipProvider = provider(client())
  skipProvider.ensureAdvise = () => ''
  const skipPanel = skipProvider.toLayoutState(readSkipFixture()).panels[0]
  assert.equal(skipPanel.x, .7)
  assert.equal(skipPanel.y, .775)
  assert.equal(skipPanel.w, .2)
  assert.equal(skipPanel.h, .05)
  assert.equal(skipPanel.isCard, false)

  // Exercise the production provider entry point, not a parallel rendering formula.
  const p = provider(c)
  p.ensureAdvise = () => 'current'
  p.adviceCache.set('current', advice)
  p.watchlistCacheHash = p.watchlistKey([])
  p.watchlistCache = [{ id: 'A', score: 100 }]
  for (const source of ['cardReward', 'merchant', 'chooseACard']) {
    const layout = p.toLayoutState(raw(source))
    const panel = layout.panels[0]
    assert.equal(panel.score, 93, source + ' panel score')
    assert.equal(panel.badge.score, 93, source + ' badge score')
    assert.equal(panel.rows.find((r: string[]) => r[0] === 'Final deck score')[1], '93')
    assert.equal(panel.rows.find((r: string[]) => r[0] === 'Base score')[1], '65')
    assert.equal(panel.badge.pickRate, 44)
    assert.equal(panel.badge.runWinDelta, 3)
    assert.equal(panel.scoreEvidence.coverage.length, 3)

    p.watchlistCache = [{ id: 'A', score: 1 }]
    assert.equal(p.toLayoutState(raw(source)).panels[0].badge.score, 93, 'watchlist completion cannot overwrite badge')
    applyCardRecommendation(panel, c.cardRecommendation('A', advice.A))
    assert.equal(panel.rows.filter((r: string[]) => r[0] === 'Base score').length, 1, 'idempotent rows')
  }
  p.watchlistCacheHash = 'old-deck'
  assert.equal(p.toLayoutState(raw()).watchlist.items.length, 0, 'stale watchlist is not shown for a new context')
  assert.equal(p.toLayoutState(raw('grid')).panels[0].badge.score, 65, 'non-additive grid does not receive offer scoring')
  p.adviceCache.clear()
  assert.equal(p.toLayoutState(raw()).panels[0].badge.score, 65, 'pending advice retains community baseline')

  // Cache keys include upgrades, API version and run lifecycle; late old-run work is ignored.
  const q = provider(client())
  let complete: (x: any) => void = () => {}
  q.codex.adviseForRun = () => new Promise(resolve => { complete = resolve })
  q.ensureAdvise('merchant', ['A']); q.ensureAdvise('merchant', ['A'])
  const oldKey = q.ensureAdvise('merchant', ['A'])
  q.resetRunState()
  complete(advice)
  await Promise.resolve(); await Promise.resolve()
  assert.equal(q.adviceCache.size, 0, 'late response cannot repopulate a reset run')
  q.character = 'IRONCLAD'; q.deckSnapshotComplete = true; q.deckSnapshot = ['STRIKE']; q.deckHash = 'STRIKE:0'
  const key0 = q.ensureAdvise('merchant', ['A'])
  q.deckHash = 'STRIKE:1'
  assert.notEqual(q.ensureAdvise('merchant', ['A']), key0, 'upgrade context invalidates advice')
  q.codex.snap.apiVersion = 2
  assert.notEqual(q.watchlistKey([]), p.watchlistKey([]))
  assert.notEqual(q.ensureAdvise('merchant', ['A']), oldKey)
  q.codex.isReady = () => false
  const owned = (upgradeLevel: number) => ({
    deck: [{ id: 'STRIKE', upgradeLevel }, { id: 'STRIKE', upgradeLevel: 0 }],
    deckSize: 2, deckPartial: false, draw: [], hand: [], discard: [], exhaust: [], relics: []
  })
  q.captureDeckSnapshot(owned(0))
  const beforeUpgrade = q.deckHash
  q.captureDeckSnapshot(owned(1))
  assert.notEqual(q.deckHash, beforeUpgrade, 'actual owned-deck reader preserves upgrades in cache identity')
  assert.deepEqual(q.deckSnapshot, ['STRIKE', 'STRIKE'], 'owned duplicates survive normalization')
  assert.deepEqual(q.upgradeableDeckSnapshot, ['STRIKE'], 'Smith candidates stay separate')
  console.log('Recommendation scoring: evidence normalization, API parsing, duplicate context, watchlist/Skip/provider parity, badge ownership and lifecycle passed.')
}

// Pass the real reader output through the production provider for SSR tests.
export function skipLayoutFixture() {
  const p = provider(client())
  p.ensureAdvise = () => ''
  return p.toLayoutState(readSkipFixture())
}
