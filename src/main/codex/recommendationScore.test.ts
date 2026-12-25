/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from 'node:assert/strict'
import { recommendationScore } from '@shared/recommendationScore'
import { CodexClient } from './CodexClient'
import { Sts2ScryProvider } from '../scry/provider'
import { readMerchantGeometryFixture, readSkipFixture, runSkipGeometryTests } from '../scry/skipGeometry.test'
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
const raw = (source = 'cardReward', ids = ['A', 'B']) => ({ source, ...(source === 'cardReward' ? { rewardCardCount: ids.length } : {}), items: ids.map(id => ({ id, kind: 'card', cx: 0.5, cy: 0.5, w: 0.2, h: 0.4, isHovered: true })) })
function provider(c: any): any {
  const p: any = new Sts2ScryProvider({ emit: () => {}, onProcess: () => {} })
  p.codex = c
  p.character = 'IRONCLAD'
  p.deckSnapshot = ['STRIKE', 'STRIKE']
  p.deckSnapshotComplete = true
  p.recommendationContextFresh = true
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
      { id: 'A', coach_score: 80, commitment_delta: 3, winner_support: 100 }, { id: 'B' }, { id: 'C', coach_score: 100, commitment_delta: 5, winner_support: 100 }
    ], target: { win_rate: 60, similarity: 80, share: 10 } } : { available: true, items: [{ etype: 'cards', id: 'D', name: 'D', support: 95 }] }
  }
  const advice = await c.adviseForRun('IRONCLAD', ['STRIKE', 'STRIKE'], ['RELIC'], ['A', 'B', 'C', 'D'])
  assert.equal(advice.B.coach.score, null, 'missing API coach score is not zero')
  assert.equal(advice.D.pair, null, 'missing API pair score is not zero')
  assert.deepEqual(requests.find(r => typeof r !== 'string').deck, ['cards:STRIKE', 'cards:STRIKE', 'relics:RELIC'])
  assert.ok(requests.some(r => typeof r === 'string' && decodeURIComponent(r).includes('cards=STRIKE,STRIKE')), 'coach keeps duplicates')
  const {items:list} = await c.watchlist('IRONCLAD', ['STRIKE', 'STRIKE'], ['RELIC'], 20, ['A', 'B', 'C', 'D'])
  assert.equal(list.find((r: any) => r.id === 'D'), undefined, 'winner support never fabricates a score')
  assert.equal(list.find((r: any) => r.id === 'C').score, 100, 'coach-only candidate survives')
  assert.equal(list.find((r: any) => r.id === 'B').score, 70)
  assert.equal(list.find((r: any) => r.id === 'A').score, 93)
  const skip = await c.skipRecommendation('IRONCLAD', ['STRIKE', 'STRIKE'], ['RELIC'], ['A', 'B'], advice)
  assert.equal(skip.bestCardScore, 93)
  assert.equal(skip.skipScore, null)
  assert.equal(skip.decision, 'UNAVAILABLE')
  assert.equal(skip.guidanceReady, true)
  const partial = await c.skipRecommendation('IRONCLAD', ['STRIKE'], [], ['A', 'D'], advice)
  assert.equal(partial.decision, 'UNAVAILABLE', 'unknown alternative never yields a verdict')
  assert.equal(partial.guidanceReady, false)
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
  p.offerKeyStreak = 3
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
  q.character = 'IRONCLAD'; q.deckSnapshotComplete = true; q.recommendationContextFresh = true; q.deckSnapshot = ['STRIKE']; q.deckHash = 'STRIKE:0'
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

export function merchantLayoutFixture(scale = 1, visible = true) {
  const p = provider(client())
  p.ensureAdvise = () => ''
  return p.toLayoutState(readMerchantGeometryFixture(scale, visible))
}

// A small/currently unrepresented deck can have no nearby winning neighbours.
// Upstream maps that absent support to zero when constructing coach_score.
export async function runContextCoverageTests() {
  const c = client()
  c.snap.metrics.cards = { A:{score:80}, B:{score:55}, C:{score:35}, D:{score:0} }
  c.post = async (_path:string, body:any) => ({ranked:body.offered.map((id:string)=>({id,...neutral}))})
  const decks = {starter:['STRIKE','STRIKE','DEFEND'], established:['STRIKE','STRIKE','B','B','C','C']}
  const response = (support:number|null, delta:number|null, score:number) => ({available:true,
    offers:['A','B','C','D'].map(id=>({id,coach_score:score,commitment_delta:delta,winner_support:support}))})
  // A neutral pair does not lower the independent quality baseline. Missing
  // winner evidence must not introduce an extra 35% penalty, at any run phase.
  for(const deck of Object.values(decks)) {
    c.get = async () => response(null,0,0)
    const advice = await c.adviseForRun('IRONCLAD',deck,[],['A','B','C','D'])
    assert.equal(advice.A.coach.score,null)
    for(const [id,baseline] of [['A',80],['B',55],['C',35],['D',0]] as const) {
      const evidence=c.cardRecommendation(id,advice[id])
      assert.equal(evidence.score,baseline)
      assert.ok(!evidence.coverage.includes('coach'))
    }
    const p=provider(c);p.deckSnapshot=deck;p.offerKeyStreak=3;p.ensureAdvise=()=> 'current';p.adviceCache.set('current',advice)
    for(const source of ['cardReward','merchant','chooseACard']) {
      assert.equal(p.toLayoutState(raw(source,['A'])).panels[0].score,80)
    }
    const {items:list}=await c.watchlist('IRONCLAD',deck,[],20,['A','B','C','D'])
    assert.equal(list.find((r:any)=>r.id==='A')?.score,80)
    const skip=await c.skipRecommendation('IRONCLAD',deck,[],['A','B'],advice)
    assert.equal(skip.bestCardScore,80)
    assert.equal(skip.skipScore,null)
  }
  // With a complete target-fit + winner-support composite, retain the existing
  // score even when it is genuinely zero. No blanket starter/Act-1 floor.
  c.get=async()=>response(0,0,0)
  let advice=await c.adviseForRun('IRONCLAD',decks.starter,[],['A'])
  assert.equal(c.cardRecommendation('A',advice.A).score,52)
  c.get=async()=>response(40,2,40)
  advice=await c.adviseForRun('IRONCLAD',decks.established,[],['A'])
  assert.equal(c.cardRecommendation('A',advice.A).score,66)
  // A real negative pair remains meaningful; absence of coach is not a bonus.
  c.post=async()=>({ranked:[{id:'A',base:.5,score:.25,reasons:[{from:'cards:C',lift:.5}]}]})
  c.get=async()=>response(null,0,0)
  advice=await c.adviseForRun('IRONCLAD',decks.established,[],['A'])
  assert.equal(c.cardRecommendation('A',advice.A).score,40)
  for(const [support,delta] of [[null,2],[40,null],[undefined,0],[NaN,0],[101,0]] as any[]) {
    c.get=async()=>response(support,delta,20)
    const coach=await c.pickCoach('IRONCLAD',decks.starter,[],['A'])
    assert.equal(coach.offers.A.score,null,'Incomplete/malformed composite omitted')
  }
  console.log('Context coverage: starter/established decks, baseline preservation, real zero, negative pairs, duplicates and reward/shop/watchlist/Skip parity passed.')
  // Renderer receives the actual parsed evidence, not a separately reconstructed score.
  c.post=async()=>({ranked:[{id:'A',...neutral}]})
  c.get=async()=>response(null,0,0)
  advice=await c.adviseForRun('IRONCLAD',decks.starter,[],['A'])
  const p=provider(c);p.offerKeyStreak=3;p.ensureAdvise=()=> 'current';p.adviceCache.set('current',advice)
  return p.toLayoutState(raw('cardReward',['A'])).panels[0]
}

/** Exercise the settled real client/provider flow, including reward-holder count,
 * pending result, and a cache hit for an offer that is no longer fully visible. */
export async function runSkipGuidanceTests() {
  async function fixture(scores: Array<number | undefined>, ids = ['A','B','C'], context = true) {
    const c = client()
    c.snap.metrics.cards = Object.fromEntries(ids.map((id,i)=>[id,{score:scores[i]}]))
    c.snap.skip = {pick_rate:30.4,offered:54927791}
    const p = provider(c)
    const selection = raw('cardReward', ids)
    selection.items.push({...readSkipFixture().items[0]} as any)
    const advice = Object.fromEntries(ids.map(id=>[id,{pair:context?neutral:null,coach:null,target:null}]))
    const key = p.ensureAdvise('cardReward', ids)
    p.adviceCache.set(key,advice)
    p.toLayoutState(selection)
    const pending = p.toLayoutState(selection)
    assert.equal(pending.skipRecommendationPending,true)
    await Promise.resolve()
    const layout = p.toLayoutState(selection)
    assert.equal(layout.skipRecommendationPending,false)
    const result = layout.skipRecommendation
    assert.ok(result)
    assert.equal(result.skipScore,null)
    assert.equal(result.decision,'UNAVAILABLE')
    // Unreadable/hidden card or invalid bounds must invalidate guidance even
    // when the same visible IDs match a previously settled cache entry.
    assert.equal(p.toLayoutState({...selection,rewardCardCount:ids.length+1}).skipRecommendation,null)
    assert.equal(p.toLayoutState({...selection,items:selection.items.map((it:any,i:number)=>i===0?{...it,id:null}:it)}).skipRecommendation,null)
    assert.equal(p.toLayoutState({...selection,items:selection.items.map((it:any,i:number)=>i===0?{...it,w:0}:it)}).skipRecommendation,null)
    // A replacement batch for the same context key must not inherit the
    // earlier guidance. This can happen when the bounded advice cache evicts.
    p.adviceCache.set(key,{...advice})
    assert.equal(p.toLayoutState(selection).skipRecommendation,null)
    await Promise.resolve()
    p.toLayoutState(selection)
    p.deckSnapshotComplete = false
    assert.equal(p.toLayoutState(selection).skipRecommendation,null)
    p.deckSnapshotComplete = true
    p.adviceCache.clear()
    // Guard against reusing a result with an evicted or unready evidence batch.
    p.adviceInFlight.add(key)
    assert.equal(p.toLayoutState(selection).skipRecommendation,null)
    return { recommendation:result, pending:pending.skipRecommendationPending }
  }
  const low = await fixture([17,12,8])
  assert.equal(low.recommendation.guidanceReady,true)
  const strong = await fixture([78,65,35])
  assert.equal(strong.recommendation.guidanceReady,true)
  const mid = await fixture([77,35,0])
  const weakBoundary = await fixture([35,17,0])
  const belowBoundary = await fixture([34,17,0])
  const zero = await fixture([0,0,0])
  assert.equal(zero.recommendation.bestCardScore,0)
  const partial = await fixture([17,undefined,0])
  assert.equal(partial.recommendation.guidanceReady,false)
  const noContext = await fixture([17,12,8],undefined,false)
  assert.equal(noContext.recommendation.guidanceReady,false)
  const duplicates = await fixture([17,17,0],['A','A','B'])
  assert.equal(duplicates.recommendation.ratedOffers,3)
  assert.equal(duplicates.recommendation.guidanceReady,true)
  console.log('Skip guidance: settled production offer, missing/hidden/invalid/stale data, boundaries, zero and duplicates passed.')
  return {low,strong,mid,weakBoundary,belowBoundary,zero,partial,noContext,duplicates}
}

/** Exercise the actual ReaderHost → provider contract. A failed field can carry
 * last-good data, while a successful partial read contains real but short lists.
 * Neither is admissible evidence for current recommendations. */
export async function runFreshReaderRecommendationTests() {
  const c = client()
  c.snap.metrics.cards = { A: {score:17}, B: {score:12}, C: {score:8} }
  c.adviseForRun = async () => ({ A:{pair:neutral,coach:null,target:null}, B:{pair:neutral,coach:null,target:null}, C:{pair:neutral,coach:null,target:null} })
  c.watchlist = async () => ({items:[{ id:'A', score:17 }],retryable:false})
  const p = provider(c)
  let layout: any
  p.cb.emit = ({key,value}:any) => { if (key === 'sts2.layoutState') layout = value }
  const owned = (ids = ['STRIKE','STRIKE'], relics: string[] | null = [], relicsReadable = true) => ({
    deck: ids.map(id=>({id,upgradeLevel:0})), deckSize:ids.length, deckPartial:false,
    draw:[], hand:[], play:[], discard:[], exhaust:[], relics,
    availability:{counts:{},compositions:{},relics:relicsReadable}
  })
  const items = raw('cardReward',['A','B','C'])
  items.items.push({...readSkipFixture().items[0]} as any)
  const snapshot = {type:'snapshot', nGame:{characterId:'IRONCLAD',roomType:'combat'}, pile:owned(), items, enemies:null}
  const tick = async (delta: any = {}) => {
    p.onReaderMessage({...snapshot,...delta})
    await Promise.resolve()
    await Promise.resolve()
    return layout
  }
  for(let i=0;i<6;i++) await tick()
  assert.ok(layout.skipRecommendation?.guidanceReady,'baseline current complete offer must settle')
  // Identical card IDs on another surface are not fresh reward polls.
  for(let i=0;i<2;i++) await tick({items:raw('merchant',['A','B','C'])})
  for(let i=0;i<2;i++) {
    const recovering = await tick()
    assert.equal(recovering.skipRecommendation,null,'merchant polls cannot settle a reward')
    assert.deepEqual(recovering.panels.find((panel:any)=>panel.id==='A').scoreEvidence.coverage,['community'])
  }
  assert.ok((await tick()).skipRecommendation?.guidanceReady)
  const goodContext = p.deckHash
  assert.ok(layout.watchlist.items.length,'baseline watchlist available')
  assert.ok(layout.panels.find((panel:any)=>panel.id==='A').scoreEvidence.coverage.includes('pairwise'))
  assert.equal((await tick({readFailures:{pile:true}})).skipRecommendation,null,'held pile cannot support actionable Skip')
  assert.equal(layout.watchlist.items.length,0,'held deck cannot support current watchlist')
  assert.equal(layout.watchlist.pending,false,'held context does not show a new request')
  assert.deepEqual(layout.panels.find((panel:any)=>panel.id==='A').scoreEvidence.coverage,['community'],'community rating stays available, contextual evidence withheld')
  assert.equal(p.deckHash,goodContext,'hold last authoritative deck, not as fresh evidence')
  for(let i=0;i<2;i++) {
    assert.equal((await tick()).skipRecommendation,null,'recovery requires consecutive fresh polls')
    assert.deepEqual(layout.panels.find((panel:any)=>panel.id==='A').scoreEvidence.coverage,['community'])
  }
  assert.ok((await tick()).skipRecommendation?.guidanceReady,'same context cache reusable after fresh recovery')
  const failures = [
    {readFailures:{items:true}},
    {readFailures:{nGame:true}},
    {nGame:null},
    {nGame:{characterId:null}},
    {pile:null},
    {pile:{...owned(['STRIKE']),deckSize:2,deckPartial:true}},
    {pile:{...owned(['STRIKE']),deckSize:2,deckPartial:false}},
    {pile:owned(['STRIKE',''])},
    {pile:owned(['STRIKE','STRIKE'],null,false)},
    {pile:owned(['STRIKE','STRIKE'],['PARTIAL_RELIC'],false)},
    {pile:owned(['STRIKE','STRIKE'],[''],true)},
    {items:{...items,rewardCardCount:4}},
    {items:{...items,items:items.items.map((it:any,i:number)=>i===0?{...it,w:0}:it)}},
    {items:null}
  ]
  for (const bad of failures) {
    await tick(bad)
    assert.ok(!layout.skipRecommendation,'invalid/held input must abstain: '+JSON.stringify(bad))
    for(let i=0;i<2;i++) assert.equal((await tick()).skipRecommendation,null,'invalid poll resets offer debounce')
    assert.ok((await tick()).skipRecommendation?.guidanceReady,'recover fresh matching evidence')
  }
  // An unrelated read fault must not suppress healthy recommendation inputs.
  assert.ok((await tick({readFailures:{enemies:true}})).skipRecommendation?.guidanceReady)
  // A changed deck and real relic inventory must settle their own cache key;
  // an old response or held panel never grants a verdict for the replacement.
  let finishAdvice: (value:any)=>void = () => {}
  c.adviseForRun = () => new Promise(resolve => { finishAdvice = resolve })
  const newPile = owned(['NEW_CARD','STRIKE'],['NEW_RELIC'])
  for(let i=0;i<3;i++) assert.equal((await tick({pile:newPile})).skipRecommendation,null)
  await tick({pile:newPile,readFailures:{pile:true}})
  finishAdvice({A:{pair:neutral,coach:null,target:null},B:{pair:neutral,coach:null,target:null},C:{pair:neutral,coach:null,target:null}})
  await Promise.resolve()
  assert.equal((await tick({pile:newPile,readFailures:{pile:true}})).skipRecommendation,null,'late response while held cannot authorize guidance')
  for(let i=0;i<3;i++) await tick({pile:newPile})
  assert.ok((await tick({pile:newPile})).skipRecommendation?.guidanceReady,'new fresh context gets its own settled evidence')
  assert.deepEqual(p.relicSnapshot,['NEW_RELIC'])
  // Genuine empty relic inventory is complete; an empty owned deck is not a
  // fallback to the previous run's cards.
  await tick({pile:owned([],[])})
  assert.deepEqual(p.deckSnapshot,[])
  assert.equal(p.deckHash,'')
  assert.equal(layout.skipRecommendation,null)
  console.log('ReaderHost held/partial/missing snapshots cannot authorize current Skip or run-conditioned data; fresh recovery verified.')
}

/** Real client → provider: transport failures are distinct from settled empty. */
export async function runWatchlistRetryTests() {
  const c = client()
  c.snap.metrics.cards = { A:{score:80}, B:{}, C:{score:0}, D:{}, E:{}, F:{} }
  c.get = async () => ({available:false})
  c.post = async () => ({ranked:[]})
  const noNearby = await c.watchlist('IRONCLAD',['STRIKE'],[],20,['A','C'])
  assert.equal(noNearby.retryable,false,'explicit no nearby data is not a request error')
  assert.deepEqual(noNearby.items.map((r:any)=>[r.id,r.score,r.synergyLift]),[['A',80,null],['C',0,null]])
  assert.deepEqual(await c.watchlist('IRONCLAD',['STRIKE'],[],20,['B']),{items:[],retryable:false},'genuine empty result is settled')
  c.get = async (path:string) => {
    if (path.includes('deck-advisor')) throw Error('temporary network failure')
    if (path.includes('offer=F')) throw Error('one coach batch failed')
    return {available:true,offers:[{id:'B',coach_score:76,commitment_delta:2,winner_support:50}]}
  }
  c.post = async () => { throw Error('temporary pairwise failure') }
  const partial = await c.watchlist('IRONCLAD',['STRIKE'],[],20,['A','B','C','D','E','F'])
  assert.equal(partial.retryable,true,'failed endpoints and partial coach batches remain retryable')
  assert.deepEqual(partial.items.map((r:any)=>[r.id,r.score,r.baseScore,r.synergyLift]),[['A',80,80,null],['B',76,null,null],['C',0,0,null]])
  assert.deepEqual(partial.items.find((r:any)=>r.id==='B').scoreEvidence.coverage,['coach'])
  // Malformed envelopes should not masquerade as an empty successful result.
  c.get=async(path:string)=>path.includes('deck-advisor')?{available:true,items:[]}:{available:true}
  c.post=async()=>({wrong:[]})
  assert.equal((await c.watchlist('IRONCLAD',['STRIKE'],[],20,['A'])).retryable,true)
  assert.equal(await c.advise(['STRIKE'],['A']),null,'malformed draft advice is not a ranked empty array')
  c.get=async()=>({available:false})
  c.post=async()=>({ranked:[]})
  assert.equal((await c.watchlist('IRONCLAD',['STRIKE'],[],20,['A'])).retryable,false)

  const p = provider(c)
  let calls = 0
  let now = 1000000
  const originalNow = Date.now
  Date.now = () => now
  let response:any = null
  let cooling = false
  let pendingResolve: ((value:any)=>void) | null = null
  c.watchlistCooling=()=>cooling
  c.watchlist = async () => {
    calls++
    if (response instanceof Error) throw response
    if (response === 'deferred') return new Promise(resolve=>{pendingResolve=resolve})
    return response
  }
  const owned = { deck:[{id:'STRIKE',upgradeLevel:0}], deckSize:1, deckPartial:false,
    draw:[], hand:[], play:[], discard:[], exhaust:[], relics:[], availability:{relics:true} }
  const poll = async (pile:any = owned, readFailures:any = {}) => {
    p.onReaderMessage({type:'snapshot',nGame:{characterId:'IRONCLAD',roomType:'combat'},pile,items:null,enemies:null,readFailures})
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    return p.currentWatchlist()
  }
  try {
    assert.equal((await poll()).retrying,true,'null response does not settle current key')
    assert.equal(calls,1)
    for(let i=0;i<10;i++) await poll()
    assert.equal(calls,1,'failed response must not trigger per-poll requests')
    now+=60001
    cooling=true
    await poll()
    assert.equal(calls,1,'honor shared endpoint cooldown')
    cooling=false
    response=new Error('request rejected')
    assert.equal((await poll()).retrying,true)
    assert.equal(calls,2,'retry after cooldown without a deck change')
    now+=60001
    await poll()
    assert.equal(calls,2,'exponential backoff after second failure')
    now+=60000
    response=partial
    const partialLayout=await poll()
    assert.equal(calls,3)
    assert.deepEqual(partialLayout.items,partial.items,'real baseline/coach rows retained while retrying')
    assert.equal(partialLayout.retrying,true)
    now+=240001
    assert.deepEqual(await poll(owned,{pile:true}),{items:[],pending:false},'held context hides watchlist even when retry due')
    assert.equal(calls,3)
    response={items:[],retryable:false}
    const settled=await poll()
    assert.equal(calls,4)
    assert.deepEqual(settled,{items:[],pending:false},'true empty success settles without retry')
    now+=300001
    await poll()
    assert.equal(calls,4,'no more requests for settled empty')
    // A changed complete deck starts its own request; a superseded response
    // must not settle the original key forever or show under the changed deck.
    const other={...owned,deck:[{id:'NEW_CARD',upgradeLevel:0}]}
    response='deferred'
    await poll(other)
    assert.equal(calls,5)
    assert.notEqual(pendingResolve,null)
    await poll(owned)
    assert.equal(calls,5,'single in-flight request')
    ;(pendingResolve as any)(partial)
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    assert.equal(p.currentWatchlist().retrying,undefined,'old context never installs partial results')
    response={items:noNearby.items,retryable:false}
    assert.deepEqual((await poll(owned)).items,noNearby.items,'return to original key safely requests again')
    assert.equal(calls,6)
    // New run invalidates the old promise as well.
    response='deferred'
    await poll(other)
    p.resetRunState()
    ;(pendingResolve as any)(partial)
    await Promise.resolve(); await Promise.resolve()
    assert.deepEqual(p.currentWatchlist(),{items:[],pending:false})
    console.log('Watchlist: null/throw, partial transport, explicit no data/empty, cooldown, backoff, stale response, held context and run reset passed.')
    return {partial:partial.items, noNearby:noNearby.items}
  } finally { Date.now=originalNow }
}

export async function runAggregateRefreshTests(): Promise<void> {
  const oldNow = Date.now
  let now = 1760000000000
  Date.now = () => now
  try {
    const c: any = new CodexClient()
    c.loadCache = () => null
    c.saveCache = () => {}
    let status: any = { building: false, built_at: null, data_through: '2026-12-24 00:20:27.553000', total_runs: 3452920 }
    let score = 65
    let broken = false
    let transition = false
    const requests: string[] = []
    c.get = async (path: string) => {
      requests.push(path)
      if (path.endsWith('snapshot-status')) return { ...status }
      if (/^\/api\/(cards|relics|potions)$/.test(path)) return [{id:'A', name:'A'}]
      if (/\/metrics\/(cards|relics|potions)\?/.test(path)) {
        if (transition) status = {...status, total_runs:status.total_runs+1}
        return { rows: broken ? [] : [{id:'A',score,tier:'B',win_rate:40}], baseline_win_rate:30 }
      }
      if (path.includes('/scores/cards')) return { SKIP:{pick_rate:30,offered:100} }
      return { rows: [] }
    }
    // Reproduce the original stale-stat bug even when prime is explicitly
    // called: a changed live cursor previously hit the 12-hour version-0 cache.
    await c.prime()
    now+=30*60_000
    score=70
    status={...status,total_runs:3453000}
    await c.prime()
    assert.equal(c.snap.metrics.cards.A.score,70,'changed lake aggregate cursor/count must not reuse old v0 scores')
    score=65
    status={...status,total_runs:3453100}
    now+=30*60_000
    await c.prime()
    assert.equal(c.status().state, 'ready')
    assert.equal(c.status().apiVersion,null,'unversioned status is not a fabricated numeric version')
    assert.equal(c.snap.metrics.cards.A.score,65)
    const firstIdentity=c.cacheIdentity()
    const firstRequests=requests.length
    await c.prime()
    assert.equal(requests.length,firstRequests,'ready checks throttled even when reconnecting')
    now+=30*60_000
    await c.prime()
    assert.equal(requests.length,firstRequests+1,'unchanged status only checks the cheap endpoint')
    assert.equal(c.cacheIdentity(),firstIdentity)
    const p=provider(c)
    let settleAdvice: (x:any)=>void=()=>{}
    c.adviseForRun=()=>new Promise(resolve=>{settleAdvice=resolve})
    p.ensureAdvise('merchant',['A']);p.ensureAdvise('merchant',['A'])
    const oldKey=p.ensureAdvise('merchant',['A'])
    p.watchlistCache=[{id:'A',score:93}]
    p.watchlistCacheHash=p.watchlistKey([])
    let settleSmith: (x:any)=>void=()=>{}
    const originalGet=c.get
    c.get=(path:string)=>path.includes('character=')?new Promise(resolve=>{settleSmith=resolve}):originalGet(path)
    const oldSmith=c.loadSmithingMetrics('IRONCLAD')
    score=83
    status={...status,data_through:'2026-12-24 01:20:27.553000',total_runs:3453500}
    now+=30*60_000
    await c.prime()
    assert.equal(c.snap.metrics.cards.A.score,83,'observed changed cursor triggers actual refresh')
    assert.notEqual(c.cacheIdentity(),firstIdentity,'unversioned replacement advances local generation')
    settleAdvice({A:{pair:boosted,coach:null,target:null}})
    settleSmith({rows:[{id:'A',elo:999,picks:99}]})
    assert.equal(await oldSmith,false,'old-generation Smith callback rejected')
    await Promise.resolve(); await Promise.resolve()
    assert.equal(p.adviceCache.has(oldKey),false,'old-generation advice rejected before next poll')
    const newLayout=p.toLayoutState(raw('merchant',['A']))
    assert.equal(p.offerKeyStreak,1,'fresh refresh requires new same-surface debounce')
    assert.equal(newLayout.watchlist.items.length,0,'old-generation watchlist hidden')
    assert.equal(p.deckSnapshotComplete,true,'aggregate refresh preserves authoritative deck')
    assert.equal(c.hasCharacterSmithingMetrics('IRONCLAD'),false)
    c.get=(path:string)=>path.includes('character=')?Promise.resolve({rows:[{id:'A',elo:100,picks:20}]}):originalGet(path)
    assert.equal(await c.loadSmithingMetrics('IRONCLAD'),true)
    assert.equal(c.smithingByCharacter.get('IRONCLAD').A.elo,100)
    const currentIdentity=c.cacheIdentity()
    // A changed status is a hint, not a transaction token; fail closed on
    // observed mid-fetch changes and preserve useful prior tables.
    status={...status,total_runs:3453600}
    now+=30*60_000
    broken=true
    await c.prime()
    assert.equal(c.status().state,'stale')
    assert.equal(c.cacheIdentity(),currentIdentity)
    assert.equal(c.snap.metrics.cards.A.score,83)
    broken=false;transition=true
    await c.prime()
    assert.equal(c.status().state,'stale')
    assert.equal(c.cacheIdentity(),currentIdentity)
    transition=false
    await c.prime()
    assert.equal(c.status().state,'ready')
    assert.notEqual(c.cacheIdentity(),currentIdentity)
    const recovered=c.cacheIdentity()
    now+=12*60*60_000
    await c.prime()
    assert.notEqual(c.cacheIdentity(),recovered,'unversioned age ceiling refresh even with unchanged cursor')
    status={building:true}
    now+=30*60_000
    const count=requests.length
    await c.prime()
    assert.equal(c.status().state,'stale')
    assert.equal(requests.length,count+1,'rebuilding never requests tables')
    status={bad:true}
    await c.prime()
    assert.equal(c.status().state,'stale','malformed status cannot replace known cache')
    // Restore from a known cache when completely offline after launch.
    const offline:any=new CodexClient()
    offline.loadCache=()=>c.snap;offline.get=async()=>{throw Error('offline')}
    await offline.prime()
    assert.equal(offline.status().state,'stale')
    assert.equal(offline.snap.metrics.cards.A.score,83)
    console.log('Codex aggregate refresh: actual lake status, bounded ready checks, generation fences, partial/rebuilding/mid-fetch rejection and offline cache passed.')
  } finally { Date.now=oldNow }
}
