/* eslint-disable @typescript-eslint/no-explicit-any */

import { recommendationScore, scoreCoverage, type RecommendationEvidence } from '@shared/recommendationScore'
import { codexHttp } from './http'
import { snapshotSignal } from './snapshotSignal'
import { telemetry } from '../telemetry/Telemetry'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import type { CodexStatus, Sts2ChoiceBadgeStats, Sts2SkipRecommendation } from '@shared/types'
import type { RawItem } from '../scry/readers'

/**
 * Spire Codex advisor client (spire-codex.com).
 *
 * Two jobs, split by the API's 15-req/min-per-endpoint limit:
 *   1. PRIME — fetch whole-table artifacts (the metrics table and vocabulary for
 *      each of cards, relics and potions) once per API snapshot version and cache
 *      them to a flat JSON file in userData. These power synchronous "context
 *      stats" lookups with zero per-pick network cost.
 *   2. ADVISE — deck-conditioned scoring via POST /api/draft-advice, called only
 *      when a *new* offer set is stable (see provider's ScoreCache), never per
 *      poll.
 *
 * Every id is validated against the primed vocabulary before use: the API
 * prettifies unknown ids into plausible card names and returns zeros, so an
 * unvalidated miss would render a fabricated card. Unknown ⇒ "no data".
 */

// ── primed snapshot shape ────────────────────────────────────────────────────

/**
 * Cache format version, independent of the API's data version.
 *
 * The prime path short-circuits when the cached `apiVersion` still matches the
 * API — which is exactly right for data, and exactly wrong after a shape change:
 * a v1 cache holding cards only would keep satisfying that check and the new
 * relic/potion tables would never be fetched. Bump this whenever `Snapshot`
 * changes so old caches are discarded rather than trusted.
 */
const SNAPSHOT_SCHEMA = 5

/**
 * Maximum age of an unversioned snapshot when its observable signal is
 * unchanged. A changed cursor/count can trigger an earlier bounded refresh.
 */
const UNVERSIONED_MAX_AGE_MS = 12 * 60 * 60 * 1000
/** An inexpensive status check while ready, rather than a full table download. */
const READY_STATUS_INTERVAL_MS = 30 * 60 * 1000

/** The three entity families the runs API scores. Also the URL segment. */
type MetricKind = 'cards' | 'relics' | 'potions'

const METRIC_KINDS: MetricKind[] = ['cards', 'relics', 'potions']

/**
 * One row of /api/runs/metrics/{kind}.
 *
 * `elo` and `pick_rate` are nullable and, in practice, populated for cards only —
 * relics and potions come back with both null across every row, because neither
 * is drafted from a ranked offer set the way cards are. Rendering must omit them
 * rather than print a zero that reads as "rated 0".
 */
interface MetricRow {
  tier: string
  score: number
  elo: number | null
  win_rate: number
  pick_rate: number | null
  pick_rate_by_act: Array<number | null>
  lift: number | null
  lift_n: number
  offered: number
  picked: number
  used: number | null
  use_rate: number | null
  picks: number
}

interface ChoiceMetricRow {
  entity_type?: string
  id?: string
  event?: string
  option?: string
  choice?: string
  name?: string
  seen?: number
  bought?: number
  buy_rate?: number | null
  chosen?: number
  share?: number | null
  win_rate?: number | null
  lift?: number | null
  lift_n?: number
  elo?: number | null
  picks?: number
  wins?: number
  offered?: number
  picked?: number
  pick_rate?: number | null
  pick_act?: Array<number | null> | null
  off_act?: Array<number | null> | null
  score?: number | null
}

interface SectionMetrics {
  shops: Record<string, ChoiceMetricRow>
  events: Record<string, ChoiceMetricRow>
  campfires: Record<string, ChoiceMetricRow>
  upgrades: Record<string, ChoiceMetricRow>
}

interface Snapshot {
  schema: number
  apiVersion: number | null
  sourceSignal?: string | null
  builtAt: number
  /** Local epoch ms this snapshot was primed. The freshness clock when the API is unversioned. */
  primedAt?: number
  baselineWinRate: number
  /** Vocabulary per kind — the ids the API will actually answer for. */
  ids: Record<MetricKind, string[]>
  names: Record<string, string>
  /** Non-upgraded metric rows, keyed by kind then id. */
  metrics: Record<MetricKind, Record<string, MetricRow>>
  sections: SectionMetrics
  skip: ChoiceMetricRow | null
  /** population mean/std of card elo & score, for the TRAP z-scores (phase 3). */
  eloMean: number
  eloStd: number
  scoreMean: number
  scoreStd: number
}

/** One offered card's deck-conditioned advice from POST /api/draft-advice. */
export interface DeckAdvice {
  score: number
  base: number
  reasons: string[]
  contributions: Array<{
    id: string
    sourceType: 'card' | 'relic'
    name: string
    lift: number | null
    winRate: number | null
  }>
}

type PickCoachSignal = {
  score: number | null
  commitmentDelta: number | null
  winnerSupport: number | null
}

type PickCoachTarget = {
  winRate: number | null
  similarity: number | null
  share: number | null
}

type PickCoachResult = {
  offers: Record<string, PickCoachSignal>
  target: PickCoachTarget | null
}

export type RunCardAdvice = {
  pair: DeckAdvice | null
  coach: PickCoachSignal | null
  target: PickCoachTarget | null
}

type WatchlistRecommendation = {
  id: string
  name: string
  score: number
  baseScore: number | null
  scoreEvidence: RecommendationEvidence
  synergyLift: number | null
  winnerSupport: number | null
  coachScore: number | null
  commitmentDelta: number | null
  ownedCopies: number
  scoreType: 'synergy' | 'support'
  contributions: Array<{
    id: string
    sourceType: 'card' | 'relic'
    name: string
    lift: number | null
    winRate: number | null
  }>
  reason: string
}

export type WatchlistResult = {
  items: WatchlistRecommendation[]
  /** Transport/malformed-response failure, not a genuine lack of evidence. */
  retryable: boolean
}

type PickCoachOutcome = {
  result: PickCoachResult | null
  retryable: boolean
}

type WatchlistCandidate = {
  id: string
  name: string
  support: number | null
}

export class CodexClient {
  private snap: Snapshot | null = null
  private state: CodexStatus['state'] = 'idle'
  private error: string | null = null
  private priming = false
  private lastStatusCheck: number | null = null
  private snapshotGeneration = 0
  private idsSeen = new Set<string>()
  private idsResolved = new Set<string>()
  /** Character-specific Smith Elo tables, fetched only when a Smith screen is opened. */
  private smithingByCharacter = new Map<string, Record<string, ChoiceMetricRow>>()
  private smithingInFlight = new Map<string, Promise<boolean>>()
  private smithingRetryAt = new Map<string, number>()

  private get file(): string {
    const dir = join(app.getPath('userData'), 'codex')
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    return join(dir, 'snapshot.json')
  }

  status(): CodexStatus {
    return {
      state: this.state,
      apiVersion: this.snap?.apiVersion ?? null,
      cardVocab: this.snap?.ids.cards.length ?? 0,
      relicVocab: this.snap?.ids.relics.length ?? 0,
      potionVocab: this.snap?.ids.potions.length ?? 0,
      idsSeen: this.idsSeen.size,
      idsResolved: this.idsResolved.size,
      error: this.error
    }
  }

  /** Local generation, not a fictional upstream version, for run-scoped evidence. */
  cacheIdentity(): string {
    return `${this.snapshotGeneration}:${this.snap?.apiVersion ?? 'unversioned'}`
  }

  /** Prime or refresh; a ready reader checks status at most twice an hour. */
  async prime(): Promise<void> {
    if (this.priming) return
    const elapsed = this.lastStatusCheck === null ? Infinity : Date.now() - this.lastStatusCheck
    if (this.state === 'ready' && elapsed >= 0 && elapsed < READY_STATUS_INTERVAL_MS) return
    this.priming = true
    try {
      if (!this.snap) this.snap = this.loadCache()
      const ss = await this.get('/api/runs/snapshot-status')
      const status = snapshotSignal(ss)
      this.lastStatusCheck = Date.now()
      const { version: wantVersion, building, signal } = status

      const age = Date.now() - (this.snap?.primedAt ?? 0)
      const fresh = !!this.snap && this.snap.apiVersion === wantVersion &&
        this.snap.sourceSignal === signal && age >= 0 &&
        (wantVersion !== null || age < UNVERSIONED_MAX_AGE_MS)
      if (this.snap && fresh) {
        this.state = building ? 'stale' : 'ready'
        this.error = null
        this.log(`prime skip: cache fresh (v${wantVersion}, ${this.snap.ids.cards.length} cards)`)
        return
      }
      if (building) {
        // Mid-rebuild: keep serving the old cache rather than priming into a churn.
        this.state = this.snap ? 'stale' : 'priming'
        this.log(`prime deferred: API rebuilding (want v${wantVersion})`)
        return
      }

      this.log(`prime: fetching aggregates for v${wantVersion}…`)
      this.state = 'priming'
      // Six requests, two per kind: the catalog for display names and the metrics
      // table for tier/score/win-rate. The metrics table is a strict superset of
      // /api/runs/scores/{kind} (verified: every scored id appears in metrics, and
      // metrics additionally carries `tier`), so the scores endpoints are not
      // fetched at all — they were costing a request per prime and being written
      // to the cache without ever being read back.
      const [catalogs, tables, sectionTables, cardScores] = await Promise.all([
        Promise.all(METRIC_KINDS.map((k) => this.get(`/api/${k}`))),
        Promise.all(METRIC_KINDS.map((k) => this.get(`/api/runs/metrics/${k}?bracket=all`))),
        Promise.all([
          this.get('/api/runs/metrics/shops?bracket=all').catch(() => null),
          this.get('/api/runs/metrics/events?bracket=all').catch(() => null),
          this.get('/api/runs/metrics/campfires?bracket=all&lang=eng').catch(() => null),
          this.get('/api/runs/metrics/upgrades?bracket=all').catch(() => null)
        ]),
        this.get('/api/runs/scores/cards?include_skip=true').catch(() => null)
      ])

      // Never replace a useful cache with the empty shells returned during a
      // server transition or a partial response. The APIs are not transactional.
      if (catalogs.some(value => !Array.isArray(asArray(value)) || asArray(value).length === 0) ||
          tables.some(value => !Array.isArray(value?.rows) || value.rows.length === 0)) {
        throw new Error('Incomplete Codex aggregate refresh')
      }
      const sectionNames = ['shops', 'events', 'campfires', 'upgrades'] as const
      if (this.snap && (sectionTables.some((value, i) =>
          Object.keys(this.snap!.sections[sectionNames[i]] ?? {}).length > 0 && !Array.isArray(value?.rows)) ||
          (this.snap.skip !== null && cardScores === null))) {
        throw new Error('Partial Codex aggregate refresh')
      }
      const after = snapshotSignal(await this.get('/api/runs/snapshot-status'))
      if (after.building || after.version !== wantVersion || after.signal !== signal) {
        throw new Error('Codex aggregate changed during refresh')
      }

      const names: Record<string, string> = {}
      const ids = {} as Record<MetricKind, string[]>
      METRIC_KINDS.forEach((kind, i) => {
        const list: string[] = []
        for (const e of asArray(catalogs[i])) {
          if (!e?.id) continue
          list.push(e.id)
          if (e.name) names[e.id] = e.name
        }
        ids[kind] = list
      })

      const metrics = {} as Record<MetricKind, Record<string, MetricRow>>
      const elos: number[] = []
      const scores: number[] = []
      METRIC_KINDS.forEach((kind, i) => {
        const table: Record<string, MetricRow> = {}
        for (const row of tables[i]?.rows ?? []) {
          if (!row?.id || row.upgraded) continue // non-upgraded baseline only
          table[row.id] = {
            tier: row.tier,
            score: row.score,
            elo: numOrNull(row.elo),
            win_rate: row.win_rate,
            pick_rate: numOrNull(row.pick_rate),
            pick_rate_by_act: Array.isArray(row.pick_rate_by_act)
              ? row.pick_rate_by_act.map((v: unknown) => numOrNull(v))
              : [null, null, null],
            lift: numOrNull(row.lift),
            lift_n: Number.isFinite(row.lift_n) ? row.lift_n : 0,
            offered: Number.isFinite(row.offered) ? row.offered : 0,
            picked: Number.isFinite(row.picked) ? row.picked : 0,
            used: numOrNull(row.used),
            use_rate: numOrNull(row.use_rate),
            picks: row.picks
          }
          // The TRAP z-scores compare an item against the population it was
          // drafted from, so only cards contribute to the moments.
          if (kind !== 'cards') continue
          if (Number.isFinite(row.elo)) elos.push(row.elo)
          if (Number.isFinite(row.score)) scores.push(row.score)
        }
        metrics[kind] = table
      })

      if (METRIC_KINDS.some(kind => ids[kind].length === 0 || Object.keys(metrics[kind]).length === 0)) {
        throw new Error('Empty parsed Codex aggregate refresh')
      }

      const indexRows = (value: any, keyOf: (row: any) => string): Record<string, ChoiceMetricRow> => {
        const out: Record<string, ChoiceMetricRow> = {}
        for (const row of value?.rows ?? []) {
          const key = keyOf(row)
          if (key) out[key] = row as ChoiceMetricRow
        }
        return out
      }
      const sections: SectionMetrics = {
        shops: indexRows(sectionTables[0], (row) => `${row.entity_type}:${row.id}`),
        events: indexRows(sectionTables[1], (row) => `${String(row.event ?? '').toUpperCase()}:${String(row.option ?? '').toUpperCase()}`),
        campfires: indexRows(sectionTables[2], (row) => String(row.choice ?? '').toUpperCase()),
        upgrades: indexRows(sectionTables[3], (row) => String(row.id ?? '').toUpperCase())
      }

      const eloM = moments(elos)
      const scoreM = moments(scores)
      const snap: Snapshot = {
        schema: SNAPSHOT_SCHEMA,
        apiVersion: wantVersion,
        sourceSignal: signal,
        builtAt: ss?.built_at ?? 0,
        primedAt: Date.now(),
        baselineWinRate: tables[0]?.baseline_win_rate ?? 0,
        ids,
        names,
        metrics,
        sections,
        skip: cardScores?.SKIP ?? null,
        eloMean: eloM.mean,
        eloStd: eloM.std,
        scoreMean: scoreM.mean,
        scoreStd: scoreM.std
      }
      this.snap = snap
      this.snapshotGeneration++
      this.smithingByCharacter.clear()
      this.smithingInFlight.clear()
      this.smithingRetryAt.clear()
      this.saveCache(snap)
      this.state = 'ready'
      this.error = null
      this.log(
        `prime OK v${wantVersion}: ` +
          METRIC_KINDS.map(
            (k) => `${ids[k].length} ${k} (${Object.keys(metrics[k]).length} rated)`
          ).join(', ') +
          `, baselineWR=${snap.baselineWinRate}`
      )
    } catch (e: any) {
      this.error = e?.message ?? String(e)
      this.state = this.snap ? 'stale' : 'error'
      this.log(`prime FAILED: ${this.error}`)
    } finally {
      this.priming = false
    }
  }

  isReady(): boolean {
    return !!this.snap
  }

  isKnownCard(id: string): boolean {
    return !!this.snap && id in this.snap.metrics.cards
  }

  displayName(id: string): string | null {
    return this.snap?.names[id] ?? null
  }

  /** Load one character's real Smith-choice ranking, sharing the Codex HTTP rate limit. */
  loadSmithingMetrics(character: string): Promise<boolean> {
    const key = character.trim().toUpperCase().replace(/^THE_/, '')
    if (!key) return Promise.resolve(false)
    if (this.smithingByCharacter.has(key)) return Promise.resolve(true)
    const active = this.smithingInFlight.get(key)
    if (active) return active
    const retryAt = this.smithingRetryAt.get(key) ?? 0
    if (Date.now() < retryAt) return Promise.resolve(false)

    const generation = this.snapshotGeneration
    const request = this.get(
      `/api/runs/metrics/upgrades?bracket=all&character=${encodeURIComponent(key)}`
    )
      .then((res) => {
        if (generation !== this.snapshotGeneration) return false
        if (!Array.isArray(res?.rows)) throw new Error('Invalid Smith metrics')
        const rows: Record<string, ChoiceMetricRow> = {}
        for (const raw of res?.rows ?? []) {
          if (!raw?.id) continue
          const id = String(raw.id).toUpperCase()
          rows[id] = {
            ...raw,
            id,
            elo: numOrNull(raw.elo),
            picks: Number.isFinite(raw.picks) ? Number(raw.picks) : 0,
            wins: Number.isFinite(raw.wins) ? Number(raw.wins) : null,
            win_rate: numOrNull(raw.win_rate)
          } as ChoiceMetricRow
        }
        // An empty but valid response is cached too. It means this character has
        // no ranked Smith observations in the requested cohort, not a network error.
        this.smithingByCharacter.set(key, rows)
        this.smithingRetryAt.delete(key)
        this.log(`Smith metrics loaded for ${key}: ${Object.keys(rows).length} cards`)
        return true
      })
      .catch((err) => {
        if (generation !== this.snapshotGeneration) return false
        this.smithingRetryAt.set(key, Date.now() + 60_000)
        telemetry.issue('codex_smithing_metrics_failed', 'warn', { character: key }, err)
        this.log(`Smith metrics failed for ${key}: ${err instanceof Error ? err.message : String(err)}`)
        return false
      })
      .finally(() => {
        if (this.smithingInFlight.get(key) === request) this.smithingInFlight.delete(key)
      })
    this.smithingInFlight.set(key, request)
    return request
  }

  hasCharacterSmithingMetrics(character: string): boolean {
    const rows = this.smithingByCharacter.get(character.trim().toUpperCase().replace(/^THE_/, ''))
    return !!rows && Object.keys(rows).length > 0
  }

  private smithingMetric(character: string, id: string): ChoiceMetricRow | undefined {
    const key = id.toUpperCase()
    return this.smithingByCharacter.get(character.trim().toUpperCase().replace(/^THE_/, ''))?.[key] ??
      this.snap?.sections.upgrades[key]
  }

  smithingRecommendations(character: string, deckIds: string[], limit = 8): import('@shared/types').Sts2SmithingRecommendation[] {
    const key = character.trim().toUpperCase().replace(/^THE_/, '')
    // Prefer character-specific Smith Elo, but fill cards with no character
    // observations from the all-character table instead of dropping them.
    const rows = {
      ...(this.snap?.sections.upgrades ?? {}),
      ...(this.smithingByCharacter.get(key) ?? {})
    }
    const uniqueIds = [...new Set(deckIds.map((id) => id.toUpperCase()))]
    return uniqueIds
      .map((id) => {
        const row = rows[id]
        if (!row) return null
        return {
          id,
          name: this.displayName(id) ?? prettify(id),
          elo: numOrNull(row.elo),
          picks: Number.isFinite(row.picks) ? Number(row.picks) : 0,
          wins: Number.isFinite(row.wins) ? Number(row.wins) : null,
          winRate: numOrNull(row.win_rate)
        }
      })
      .filter((row): row is import('@shared/types').Sts2SmithingRecommendation => row !== null)
      .sort((a, b) => {
        const eloA = a.elo ?? Number.NEGATIVE_INFINITY
        const eloB = b.elo ?? Number.NEGATIVE_INFINITY
        return eloB - eloA || b.picks - a.picks || a.name.localeCompare(b.name)
      })
      .slice(0, Math.max(1, Math.min(20, limit)))
  }

  /** Localized labels for event and Rest Site options from the section metrics. */
  displayChoiceName(source: string, id: string, contextId?: string): string | null {
    if (!this.snap) return null
    if (source === 'event' && contextId) {
      return this.snap.sections.events[`${contextId.toUpperCase()}:${id.toUpperCase()}`]?.name ?? null
    }
    if (source === 'campfire') {
      return this.snap.sections.campfires[id.toUpperCase()]?.name ?? null
    }
    return null
  }

  /**
   * Synchronous global context stats for one offered item (phase 1). Returns the
   * stat rows plus tier/score/confidence, or a known:false marker when the id is
   * not in the vocabulary. No network — reads the primed snapshot only.
   *
   * known:false is reserved for a genuinely unknown *id*, never a whole kind:
   * cards, relics and potions are all primed with metrics, and event/ancient
   * choices resolve through whichever table owns their id.
   */
  contextStats(item: RawItem, source = '', roomType = '', character = ''): {
    rows: Array<[string, string]>
    badge: Sts2ChoiceBadgeStats | null
    tier: string | null
    score: number | null
    confidence: 'high' | 'med' | 'low'
    known: boolean
    trap: number | null
    /** Which table answered, for the provider's per-item debug line. */
    matched: MetricKind | null
  } | null {
    if (!this.snap || !item.id) return null
    const id = item.id
    const kind = METRIC_KIND_OF[item.kind]

    const snap = this.snap
    const rows: Array<[string, string]> = []
    if (item.cost != null) rows.push(['Cost', `${item.cost}g`])
    const unknown = {
      rows,
      badge: null,
      tier: null,
      score: null,
      confidence: 'low',
      known: false,
      trap: null,
      matched: null
    } as const

    // SKIP is a first-class card-reward option in Spire Codex's score
    // table. It has a real skip frequency and denominator, but no score or
    // win-rate outcome, so render only the measurements the API publishes.
    if (source === 'cardReward' && id.toUpperCase() === 'SKIP' && snap.skip) {
      const skip = snap.skip
      const skipRate = skip.pick_rate ?? null
      const skipped = skip.picked ?? skip.picks ?? null
      const offered = skip.offered ?? null
      const badge: Sts2ChoiceBadgeStats = {
        score: null,
        tier: null,
        pickRate: skipRate,
        actWinDelta: null,
        runWinDelta: null,
        winRate: null,
        sample: offered,
        pickLabel: 'Pick',
        sampleLabel: 'Rewards offered'
      }
      const skipRows: Array<[string, string]> = [
        ['Skip rate', skipRate == null ? '—' : `${skipRate.toFixed(1)}%`],
        ['Rewards skipped', skipped == null ? '—' : fmtCount(skipped)],
        ['Card reward offers', offered == null ? '—' : fmtCount(offered)],
        ['Act win-rate impact', 'Not published by the Spire Codex API'],
        ['Run win-rate impact', 'Not published by the Spire Codex API']
      ]
      if (Array.isArray(skip.pick_act)) {
        const byAct = skip.pick_act
          .map((value, index) => {
            const total = skip.off_act?.[index]
            return value == null || total == null || total === 0
              ? null
              : `Act ${index + 1} ${(Number(value) / Number(total) * 100).toFixed(1)}%`
          })
          .filter((value): value is string => value !== null)
        if (byAct.length) skipRows.splice(1, 0, ['Skip rate by act', byAct.join(' · ')])
      }
      return {
        rows: skipRows,
        badge,
        tier: null,
        score: null,
        confidence: confidenceFor(offered ?? 0),
        known: true,
        trap: null,
        matched: null
      }
    }

    const firstSee = !this.idsSeen.has(id)
    this.idsSeen.add(id)

    // Which tables may answer for this item. A card/relic/potion has exactly one.
    // An event or ancient choice has no kind of its own — but its id very often
    // IS an entity id: the ancient options hand out a specific relic or potion,
    // and the option's TextKey ends in that entity's id (PRECISE_SCISSORS is a
    // relic, not a bespoke choice token). Short-circuiting on `!kind` used to
    // print "No Codex data" under a header the very same snapshot had already
    // named, so choices probe all three tables instead. That is unambiguous:
    // cards, relics and potions share no ids (verified across the live
    // snapshot — zero collisions in any pair). Genuinely non-entity options
    // (REMOVE_CARD, GAIN_GOLD…) match nothing and still degrade honestly.
    const probe: MetricKind[] = kind ? [kind] : METRIC_KINDS

    let m: MetricRow | undefined
    let hitKind: MetricKind | undefined
    let hitId = id
    for (const k of probe) {
      const row = snap.metrics[k][id]
      if (row) {
        m = row
        hitKind = k
        break
      }
    }

    // Tolerant second pass. The exact id is what we expect and what the live
    // data has always produced, so this never runs on a healthy path — it
    // exists because "the whole kind shows no data" is the failure we keep
    // chasing, and a build that starts handing us "relics:FROZEN_EGG" or
    // "FrozenEgg" should degrade to a logged rescue rather than a silent blank
    // panel. Every rescue is logged loudly BECAUSE it means the reader and the
    // snapshot disagree about id form, which is a bug to fix upstream, not a
    // state to settle into.
    if (!m) {
      for (const variant of idVariants(id)) {
        for (const k of probe) {
          const row = snap.metrics[k][variant]
          if (row) {
            m = row
            hitKind = k
            hitId = variant
            break
          }
        }
        if (m) break
      }
      if (m && hitKind) {
        this.log(
          `RESCUED ${item.kind} id "${id}" → "${hitId}" in ${hitKind} ` +
            `(reader/snapshot id form disagree — fix upstream)`
        )
        if (firstSee) {
          telemetry.issue('codex_id_normalized', 'warn', {
            kind: item.kind,
            table: hitKind,
            raw_shape: idShape(id),
            matched_shape: idShape(hitId)
          })
        }
      }
    }

    const eventMetric = source === 'event' && item.contextId
      ? snap.sections.events[`${item.contextId.toUpperCase()}:${id.toUpperCase()}`]
      : undefined
    const campfireMetric = source === 'campfire'
      ? snap.sections.campfires[id.toUpperCase()]
      : undefined
    const roomChoiceMetric = eventMetric ?? campfireMetric

    // Normal event and Rest Site options are not necessarily entity ids. Use
    // the option-specific tables when the choice itself has no card/relic data.
    if (roomChoiceMetric && (!m || !hitKind)) {
      const chosen = roomChoiceMetric.chosen ?? null
      const share = roomChoiceMetric.share ?? null
      const winRate = roomChoiceMetric.win_rate ?? null
      const lift = roomChoiceMetric.lift ?? null
      const isCampfire = !!campfireMetric
      const label = isCampfire ? 'Rest Site choices' : 'Event choices'
      const choiceRows: Array<[string, string]> = [
        ['Choice share', share == null ? '—' : `${share.toFixed(1)}%`],
        ['Win rate', winRate == null ? '—' : `${winRate.toFixed(1)}%`],
        ['Run win-rate lift', lift == null ? '—' : `${lift > 0 ? '+' : ''}${lift.toFixed(1)} pp`],
        ['Act win-rate impact', 'Not available in the Spire Codex API'],
        [label, chosen == null ? '—' : fmtCount(chosen)]
      ]
      const badge: Sts2ChoiceBadgeStats = {
        score: null,
        tier: null,
        pickRate: share,
        actWinDelta: null,
        runWinDelta: lift,
        winRate,
        sample: chosen,
        pickLabel: 'Choose',
        sampleLabel: label
      }
      return {
        rows: choiceRows,
        badge,
        tier: null,
        score: null,
        confidence: confidenceFor(chosen ?? 0),
        known: true,
        trap: null,
        matched: null
      }
    }

    if (!m || !hitKind) {
      if (firstSee) {
        // Nearest-miss diagnostics: each of these is a different upstream bug,
        // and from the symptom alone they are indistinguishable.
        const notes: string[] = []
        const ci = probe
          .flatMap((k) => Object.keys(snap.metrics[k]).map((key) => [k, key] as const))
          .find(([, key]) => key.toLowerCase() === id.toLowerCase())
        if (ci) notes.push(`case-insensitive match "${ci[1]}" in ${ci[0]}`)
        if (/^[A-Za-z_]+[:./]/.test(id)) notes.push(`looks namespace-prefixed`)
        if (id !== id.trim()) notes.push(`has surrounding whitespace`)
        if (id in snap.names) notes.push(`present in names ("${snap.names[id]}") but in no metrics table`)
        const inOther = METRIC_KINDS.filter((k) => !probe.includes(k) && id in snap.metrics[k])
        if (inOther.length) notes.push(`but IS in ${inOther.join('/')} (wrong kind mapping?)`)

        this.log(
          `UNRESOLVED ${item.kind} id "${id}" — not in ${probe
            .map((k) => `${snap.ids[k].length}-${k}`)
            .join('/')} vocab` + (notes.length ? ` · ${notes.join(' · ')}` : ' · no near miss')
        )
        telemetry.issue('codex_unresolved_id', 'warn', {
          kind: item.kind,
          id_shape: idShape(id),
          id_len: id.length,
          table_miss: probe.join('/'),
          near_miss: notes.length ? notes.join('; ') : 'none'
        })
      }
      return { ...unknown, rows }
    }
    if (firstSee) {
      this.log(
        `resolved ${item.kind} "${id}"${item.kind === 'choice' ? ` as ${hitKind}` : ''} → ` +
          `tier ${m.tier}, score ${m.score}`
      )
    }
    this.idsResolved.add(id)

    // Shop shelves have their own offered/bought denominator and buyer outcomes.
    // Never substitute general relic/card pick rate for a shop buy rate.
    const isShop = source === 'merchant'
    const isSmith = source === 'grid' && roomType === 'restSite' && hitKind === 'cards'
    const isEventChoice = !!roomChoiceMetric
    const shop = isShop ? snap.sections.shops[`${hitKind}:${hitId}`] : undefined
    const smith = isSmith ? this.smithingMetric(character, hitId) : undefined
    // Untapped's compact "Pick" field is the overall choice rate.
    // Per-act pick splits are supplementary detail, not act win impact.
    const pickRate = isEventChoice
      ? roomChoiceMetric?.share ?? null
      : isShop
        ? shop?.buy_rate ?? null
        : hitKind === 'potions'
          ? m.use_rate
          : isSmith
            ? null
            : m.pick_rate
    const runWinDelta = isEventChoice
      ? roomChoiceMetric?.lift ?? null
      : isShop
        ? shop?.lift ?? null
        : isSmith
          ? null
          : m.lift
    const winRate = isEventChoice
      ? roomChoiceMetric?.win_rate ?? null
      : isShop
        ? shop?.win_rate ?? null
        : isSmith
          ? smith?.win_rate ?? null
          : m.win_rate
    const sample = isEventChoice
      ? roomChoiceMetric?.chosen ?? null
      : isShop
        ? shop?.seen ?? null
        : isSmith
          ? smith?.picks ?? null
          : hitKind === 'cards'
            ? m.offered
            : hitKind === 'potions'
              ? m.used
              : m.picks
    const pickLabel = isEventChoice ? 'Choose' : isShop ? 'Buy' : isSmith ? 'Upgrade' : hitKind === 'potions' ? 'Use' : item.kind === 'choice' ? 'Choose' : 'Pick'
    const sampleLabel = isEventChoice ? (campfireMetric ? 'Rest Site choices' : 'Event choices') : isShop ? 'Shelf appearances' : isSmith ? 'Smith picks' : hitKind === 'cards' ? 'Offers' : hitKind === 'potions' ? 'Uses' : 'Picks'

    // Keep the detail tooltip transparent about what the API actually measures.
    rows.push(['Tier', m.tier], ['Score', String(m.score)])
    if (m.elo != null) rows.push(['Elo', m.elo.toFixed(0)])
    rows.push(['Win rate', winRate == null ? '—' : `${winRate.toFixed(1)}%`])
    if (pickRate != null) rows.push([isEventChoice ? 'Choice share' : isShop ? 'Buy rate' : hitKind === 'potions' ? 'Use rate' : 'Pick rate', `${pickRate.toFixed(1)}%`])
    if (hitKind === 'cards') {
      const byAct = m.pick_rate_by_act
        .map((value, index) => value == null ? null : `Act ${index + 1} ${value.toFixed(1)}%`)
        .filter((value): value is string => value !== null)
      if (byAct.length) rows.push(['Pick rate by act', byAct.join(' · ')])
    }
    if (smith) {
      rows.push(['Upgrade Elo', smith.elo == null ? '—' : smith.elo.toFixed(0)])
      rows.push(['Smith win rate', smith.win_rate == null ? '—' : `${smith.win_rate.toFixed(1)}%`])
    } else if (runWinDelta != null) {
      rows.push(['Run win-rate lift', `${runWinDelta > 0 ? '+' : ''}${runWinDelta.toFixed(1)} pp`])
    }
    rows.push(['Act win-rate impact', 'Not available in the Spire Codex API'])
    rows.push([sampleLabel, sample == null ? '—' : fmtCount(sample)])

    const badge: Sts2ChoiceBadgeStats = {
      score: Number.isFinite(m.score) ? m.score : null,
      tier: m.tier ?? null,
      pickRate: pickRate ?? null,
      // Spire Codex does not publish an act-win-rate delta. Keep this empty
      // rather than relabeling per-act pick rate or all-run lift as Act WR.
      actWinDelta: null,
      runWinDelta: runWinDelta ?? null,
      winRate: winRate ?? null,
      sample: sample ?? null,
      pickLabel,
      sampleLabel,
      ...(isSmith ? {
        smithing: true,
        smithElo: numOrNull(smith?.elo),
        smithPicks: Number.isFinite(smith?.picks) ? Number(smith?.picks) : null
      } : {})
    }

    return {
      rows,
      badge,
      tier: m.tier,
      score: m.score,
      confidence: confidenceFor(sample ?? m.picks),
      known: true,
      trap: this.trapIndex(m),
      matched: hitKind
    }
  }

  /**
   * Cards carried by nearby winning decks that this run does not own yet.
   * Uses the nightly run-vector index. The provider caches settled results by
   * deck/relic/catalog context and backs off retryable transport failures.
   */
  async watchlist(
    character: string,
    deck: string[],
    relics: string[] = [],
    limit = 20,
    candidateIds: string[] = []
  ): Promise<WatchlistResult | null> {
    if (!character || (!deck.length && !relics.length) || !candidateIds.length) return { items: [], retryable: false }
    const params = new URLSearchParams({
      character: character.trim().toUpperCase().replace(/^THE_/, ''),
      limit: String(Math.max(1, Math.min(20, limit)))
    })
    if (deck.length) params.set('cards', [...new Set(deck)].join(','))
    if (relics.length) params.set('relics', [...new Set(relics)].join(','))
    try {
      // The nearby-winner endpoint supplies an empirical support signal, but
      // caps the response at 20. Spiresmith presents a broader draft pool, so
      // augment that shortlist with every draftable card of this character.
      // candidateIds is the authoritative character-card whitelist: in
      // particular, colorless cards from nearby winning decks must not leak
      // into either the synergy list or the general card recommendations.
      let nearbyItems: any[] = []
      let nearbyRetryable = false
      try {
        const res = await this.get(`/api/runs/deck-advisor?${params.toString()}`)
        if (res?.available === true && Array.isArray(res.items)) {
          nearbyItems = res.items
        } else if (res?.available === false) {
          this.log('deck-advisor unavailable; using Codex card baselines without winner-support context')
        } else {
          nearbyRetryable = true
          this.log('deck-advisor response malformed; retaining available evidence')
        }
      } catch (e: any) {
        nearbyRetryable = true
        this.log(`deck-advisor FAILED; using Codex card baselines: ${e?.message ?? e}`)
      }

      const ownedCounts = new Map<string, number>()
      for (const rawId of deck) {
        const id = rawId.toUpperCase()
        ownedCounts.set(id, (ownedCounts.get(id) ?? 0) + 1)
      }
      const owned = new Set(ownedCounts.keys())
      const allowedCandidates = new Set(candidateIds.map((id) => id.toUpperCase()))
      const pool = new Map<string, WatchlistCandidate>()
      for (const item of nearbyItems) {
        if (item?.etype !== 'cards' || typeof item.id !== 'string') continue
        const id = item.id.toUpperCase()
        // The nearby-winner API can return colorless or otherwise out-of-pool
        // cards. Owned cards are re-added below from the active character pool.
        if (owned.has(id) || !allowedCandidates.has(id)) continue
        pool.set(id, {
          id,
          name: typeof item.name === 'string' ? item.name : this.displayName(id) ?? prettify(id),
          support: typeof item.support === 'number' ? item.support : null
        })
      }
      for (const rawId of candidateIds) {
        const id = rawId.toUpperCase()
        if (!id || pool.has(id)) continue
        // Include owned cards too. A duplicate survives only if live pairwise
        // evidence says it has positive net synergy with the rest of the run.
        pool.set(id, {
          id,
          name: this.displayName(id) ?? prettify(id),
          support: null
        })
      }
      const candidates = [...pool.values()]
      if (!candidates.length) return { items: [], retryable: nearbyRetryable }

      // One draft-advice request scores the whole character card pool. Its
      // score/base ratio is the product of measured pairwise lifts from cards
      // and relics already held; 1.0× is neutral.
      const held = [
        ...deck.map((id) => `cards:${id}`),
        ...relics.map((id) => `relics:${id}`)
      ]
      const [advice, coachOutcome] = await Promise.all([
        this.advise(held, candidates.map((item) => item.id)),
        this.fetchPickCoach(character, deck, relics, candidates.map((item) => item.id))
      ])
      const coach = coachOutcome.result

      const recommendations: Array<WatchlistRecommendation | null> = candidates.map((item) => {
        const a = advice?.[item.id]
        const build = coach?.offers[item.id]
        const codexBase = this.snap?.metrics?.cards?.[item.id]?.score
        const evidence = recommendationScore({ baseline: codexBase, pair: a, coach: build?.score })
        const { score, baseline: baseScore, synergyLift, coachScore } = evidence
        if (score === null) return null
        const ownedCopies = ownedCounts.get(item.id) ?? 0
        const commitmentDelta = build?.commitmentDelta ?? null

        const hasPositivePair = (a?.contributions ?? []).some(
          (entry) => entry.lift != null && entry.lift > 1
        )
        const isSynergy = hasPositivePair

        // Already-owned cards are not general "look for" suggestions. Keep an
        // owned card only when another copy has positive pair evidence AND the
        // combined effect across the rest of the run remains net-positive.
        if (ownedCopies > 0 && (!isSynergy || synergyLift === null || synergyLift <= 1)) return null

        const winnerSupport = build?.winnerSupport ?? item.support
        const reason =
          `Community baseline ${baseScore === null ? 'unavailable' : baseScore}; ` +
          `pairwise lift ${synergyLift === null ? 'unavailable' : synergyLift.toFixed(2) + '×'}. ` +
          (coachScore === null ? '' : `Archetype coach ${coachScore}/100. `) +
          scoreCoverage(evidence) +
          (winnerSupport == null ? '' : ` Present in ${Math.round(winnerSupport)}% of nearby winning decks (support, not score).`) +
          (ownedCopies > 0 ? ` Already own ${ownedCopies}; another copy has measured positive synergy.` : '')

        return {
          id: item.id,
          name: item.name,
          score,
          baseScore,
          scoreEvidence: evidence,
          synergyLift,
          winnerSupport,
          coachScore,
          commitmentDelta,
          ownedCopies,
          scoreType: isSynergy ? 'synergy' as const : 'support' as const,
          contributions: a?.contributions ?? [],
          reason
        }
      })
      return {
        items: recommendations
          .filter((item): item is WatchlistRecommendation => item !== null)
          .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)),
        retryable: nearbyRetryable || advice === null || coachOutcome.retryable
      }
    } catch (e: any) {
      this.log(`watchlist FAILED: ${e?.message ?? e}`)
      return null
    }
  }

  /** Honor the shared HTTP budget when retrying an incomplete watchlist. */
  watchlistCooling(): boolean {
    return ['/api/runs/deck-advisor', '/api/draft-advice', '/api/runs/pick-coach']
      .some(path => codexHttp.cooling(path))
  }

  private async pickCoach(
    character: string, deck: string[], relics: string[], offered: string[]
  ): Promise<PickCoachResult | null> {
    return (await this.fetchPickCoach(character, deck, relics, offered)).result
  }

  /**
   * Score cards against the nearest winning archetype for this character/build.
   * /api/runs/pick-coach accepts at most five offered cards per request; process
   * the full character pool in small waves to respect its 120/minute limit.
   */
  private async fetchPickCoach(
    character: string,
    deck: string[],
    relics: string[],
    offered: string[]
  ): Promise<PickCoachOutcome> {
    const char = character.trim().toUpperCase().replace(/^THE_/, '')
    if (!char || !offered.length || (!deck.length && !relics.length)) return { result: null, retryable: false }

    // Preserve repeated cards: duplicate counts change the deck vector and its archetype fit.
    const cards = deck.map((id) => id.toUpperCase())
    const heldRelics = [...new Set(relics.map((id) => id.toUpperCase()))]
    const chunks: string[][] = []
    for (let i = 0; i < offered.length; i += 5) chunks.push(offered.slice(i, i + 5))

    const result: Record<string, PickCoachSignal> = {}
    let target: PickCoachTarget | null = null
    let successfulBatches = 0
    let retryable = false
    for (let i = 0; i < chunks.length; i += 4) {
      const wave = chunks.slice(i, i + 4)
      const rows = await Promise.all(wave.map(async (chunk) => {
        const params = new URLSearchParams({
          character: char,
          offer: chunk.join(',')
        })
        if (cards.length) params.set('cards', cards.join(','))
        if (heldRelics.length) params.set('relics', heldRelics.join(','))
        try {
          const response = await this.get(`/api/runs/pick-coach?${params.toString()}`)
          if (response?.available === false) return null
          if (response?.available !== true || !Array.isArray(response.offers)) {
            retryable = true
            return null
          }
          return { offers: response.offers, target: response.target ?? null }
        } catch (err: any) {
          retryable = true
          this.log(`pick-coach failed for [${chunk.join(', ')}]: ${err?.message ?? err}`)
          return null
        }
      }))
      for (const batch of rows) {
        if (!batch) continue
        successfulBatches++
        if (batch.target && typeof batch.target === 'object') {
          target = {
            winRate: numOrNull(batch.target.win_rate),
            similarity: numOrNull(batch.target.similarity),
            share: numOrNull(batch.target.share)
          }
        }
        for (const row of batch.offers) {
          if (typeof row?.id !== 'string') continue
          const commitmentDelta = numOrNull(row.commitment_delta)
          const winnerSupport = numOrNull(row.winner_support)
          // Upstream sums positive commitment delta and winner support, using
          // zero for missing terms. A partial composite is not a full rating.
          // Keep real zero terms; omit an incomplete coach from the shared blend.
          const complete = commitmentDelta !== null && winnerSupport !== null &&
            winnerSupport >= 0 && winnerSupport <= 100
          result[row.id.toUpperCase()] = {
            score: complete ? numOrNull(row.coach_score) : null,
            commitmentDelta,
            winnerSupport
          }
        }
      }
    }
    if (!successfulBatches) {
      this.log(`pick-coach unavailable for ${char}; keeping pairwise-only recommendations`)
      return { result: null, retryable }
    }
    this.log(`pick-coach loaded ${Object.keys(result).length}/${offered.length} ${char} candidates`)
    return { result: { offers: result, target }, retryable }
  }

  /**
   * Return card-rating context while withholding Skip utility and a choice.
   * Neither community ratings nor archetype similarity evaluate unchanged deck
   * versus each addition on a common outcome scale.
   */
  async skipRecommendation(
    character: string,
    deck: string[],
    relics: string[],
    offered: string[],
    runAdvice: Record<string, RunCardAdvice> | null
  ): Promise<Sts2SkipRecommendation | null> {
    const ids = offered.map((id) => id.trim().toUpperCase()).filter(Boolean)
    if (!ids.length || (!deck.length && !relics.length)) return null

    if (!runAdvice) return null
    const ranked = ids.map((id) => {
      const evidence = this.cardRecommendation(id, runAdvice[id])
      if (evidence.score === null) return null
      return { id, name: this.displayName(id) ?? prettify(id), score: evidence.score, evidence }
    }).filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    // Partial ratings are useful context only when coverage remains explicit.
    // They never become a Skip verdict.
    const target = Object.values(runAdvice).find((item) => item.target)?.target

    const best = ranked[0]
    if (!best) return null
    // No unchanged-deck utility exists on the same scale as these card ratings.
    return {
      skipScore: null,
      runWinRate: target?.winRate ?? null,
      archetypeSimilarity: target?.similarity ?? null,
      bestCardId: best.id,
      bestCardName: best.name,
      bestCardScore: best.score,
      scoreEvidence: best.evidence,
      communitySkipRate: numOrNull(this.snap?.skip?.pick_rate),
      communitySkipOffers: numOrNull(this.snap?.skip?.offered),
      ratedOffers: ranked.length,
      totalOffers: ids.length,
      guidanceReady: ids.length >= 2 && ranked.length === ids.length &&
        ranked.every(({ id, evidence }) => this.isKnownCard(id) && evidence.baseline !== null &&
          (evidence.synergyLift !== null || evidence.coachScore !== null)),
      decision: 'UNAVAILABLE'
    }
  }

  cardRecommendation(id: string, advice?: RunCardAdvice): RecommendationEvidence {
    return recommendationScore({
      baseline: this.snap?.metrics?.cards?.[id]?.score,
      pair: advice?.pair,
      coach: advice?.coach?.score
    })
  }

  /** Reward/shop and Skip share one settled evidence batch for this run/offer. */
  async adviseForRun(character: string, deck: string[], relics: string[], offered: string[]): Promise<Record<string, RunCardAdvice> | null> {
    const [pair, coach] = await Promise.all([
      this.advise([...deck.map(id => `cards:${id}`), ...relics.map(id => `relics:${id}`)], offered),
      this.pickCoach(character, deck, relics, offered)
    ])
    if (pair === null && coach === null) return null
    return Object.fromEntries(offered.map(id => [id, { pair: pair?.[id] ?? null, coach: coach?.offers[id] ?? null, target: coach?.target ?? null }]))
  }

  /**
   * Deck-conditioned advice for an offer set (phase 2). One POST to
   * /api/draft-advice; the model is deck-aware and not subject to the pairings
   * top-12 cap. Returns a per-offered-id map, or null on failure.
   *
   * `score`/`base` are conditional/overall take rates, not card quality or
   * win probabilities. `reasons` are objects
   * `{ from:"cards:ID", lift, winrate }`, not strings — we flatten them to
   * "Name 80%" here so the renderer never sees a raw object.
   */
  async advise(deck: string[], offer: string[]): Promise<Record<string, DeckAdvice> | null> {
    if (!offer.length) return null
    const body = { deck: deck.map((id) => id.includes(':') ? id : `cards:${id}`), offered: offer }
    this.log(`advise → deck=${deck.length} offer=[${offer.join(', ')}]`)
    try {
      const res = await this.post('/api/draft-advice', body)
      if (!Array.isArray(res?.ranked)) {
        this.log('advise FAILED: missing ranked array')
        return null
      }
      const ranked: any[] = res.ranked
      const out: Record<string, DeckAdvice> = {}
      for (const r of ranked) {
        if (typeof r?.id !== 'string' || !Number.isFinite(r.score) || !Number.isFinite(r.base) || r.base <= 0 || r.score < 0) continue
        out[r.id] = {
          score: r.score,
          base: r.base,
          reasons: this.formatReasons(r.reasons),
          contributions: this.formatReasonDetails(r.reasons)
        }
      }
      this.log(
        `advise ← ${ranked.length} ranked: ` +
          ranked
            .map((r) => `${r.id} score=${num(r.score)} base=${num(r.base)} Δ=${num((r.score ?? 0) - (r.base ?? 0))}`)
            .join(' | ')
      )
      return out
    } catch (e: any) {
      this.log(`advise FAILED: ${e?.message ?? e}`)
      return null
    }
  }

  /** Keep structured source contributions for the in-game synergy hover panel. */
  private formatReasonDetails(raw: any): Array<{
    id: string
    sourceType: 'card' | 'relic'
    name: string
    lift: number | null
    winRate: number | null
  }> {
    if (!Array.isArray(raw)) return []
    const out: Array<{
      id: string
      sourceType: 'card' | 'relic'
      name: string
      lift: number | null
      winRate: number | null
    }> = []
    for (const r of raw) {
      if (!r || typeof r !== 'object' || !r.from) continue
      const from = String(r.from)
      const sourceType = from.startsWith('relics:') ? 'relic' : 'card'
      const id = from.replace(/^(cards|relics):/, '')
      out.push({
        id,
        sourceType,
        name: this.displayName(id) ?? prettify(id),
        lift: numOrNull(r.lift),
        winRate: numOrNull(r.winrate)
      })
    }
    return out.sort((a, b) => (b.lift ?? 0) - (a.lift ?? 0)).slice(0, 5)
  }

  /** Flatten draft-advice reason objects to readable "Name 80%" strings. */
  private formatReasons(raw: any): string[] {
    if (!Array.isArray(raw)) return []
    const out: string[] = []
    for (const r of raw) {
      if (typeof r === 'string') {
        out.push(r)
        continue
      }
      if (r && typeof r === 'object' && r.from) {
        const id = String(r.from).replace(/^(cards|relics):/, '')
        const name = this.displayName(id) ?? prettify(id)
        const lift = typeof r.lift === 'number' ? ` · ${r.lift.toFixed(1)}× lift` : ''
        const wr = typeof r.winrate === 'number' ? ` · ${(r.winrate * 100).toFixed(0)}% win rate` : ''
        out.push(`${name}${lift}${wr}`)
      }
    }
    return out
  }

  private log(msg: string): void {
    if (process.env['SPECTRA_DEBUG']) console.log(`[codex] ${msg}`)
  }

  // ── TRAP: revealed-preference (elo) vs outcome (score) divergence ──
  private trapIndex(m: MetricRow): number | null {
    // Needs elo, so it is a card-only signal — the moments are card-only too.
    if (m.elo == null) return null
    if (!this.snap || this.snap.eloStd <= 0 || this.snap.scoreStd <= 0) return null
    const zElo = (m.elo - this.snap.eloMean) / this.snap.eloStd
    const zScore = (m.score - this.snap.scoreMean) / this.snap.scoreStd
    return Number((zElo - zScore).toFixed(2))
  }

  // ── persistence ──
  private loadCache(): Snapshot | null {
    try {
      if (!existsSync(this.file)) return null
      const raw = JSON.parse(readFileSync(this.file, 'utf8'))
      // Schema first: a cache written by an older build can carry a current
      // apiVersion, which would satisfy the freshness check and pin the app to
      // a shape that no longer has the tables it now reads.
      if (
        (raw?.schema !== 2 && raw?.schema !== 3 && raw?.schema !== 4 && raw?.schema !== SNAPSHOT_SCHEMA) ||
        !Array.isArray(raw.ids?.cards) ||
        !raw.metrics?.cards
      ) {
        return null
      }
      // Preserve the last known global stats from schema 2 when offline. The
      // new section endpoints simply remain empty until a successful re-prime.
      const migrated = raw.schema !== SNAPSHOT_SCHEMA
      for (const kind of METRIC_KINDS) {
        const table = raw.metrics?.[kind] ?? {}
        for (const row of Object.values(table) as any[]) {
          row.pick_rate_by_act ??= [null, null, null]
          row.lift ??= null
          row.lift_n ??= 0
          row.offered ??= 0
          row.picked ??= 0
          row.used ??= null
          row.use_rate ??= null
        }
      }
      raw.sections ??= { shops: {}, events: {}, campfires: {}, upgrades: {} }
      raw.skip ??= null
      if (migrated) {
        raw.primedAt = 0
        raw.sourceSignal = undefined
        if (raw.apiVersion === 0) raw.apiVersion = null
      }
      raw.schema = SNAPSHOT_SCHEMA
      return raw as Snapshot
    } catch {
      return null
    }
  }

  private saveCache(snap: Snapshot): void {
    try {
      writeFileSync(this.file, JSON.stringify(snap))
    } catch {
      // non-fatal: we just re-prime next launch
    }
  }

  // ── HTTP ──
  // Rate-limit handling, timeouts and the codex_* telemetry all live in
  // `http.ts` now, on an instance shared with the compendium service so the
  // 15-req/min-per-endpoint budget is counted once for the whole process.
  private get(path: string): Promise<any> {
    return codexHttp.get(path)
  }
  private post(path: string, body: unknown): Promise<any> {
    return codexHttp.post(path, body)
  }
}

// ── helpers ──

/**
 * Which metrics table answers for an item. `null` means "not known from the kind
 * alone" — not "unrateable": a choice's id is looked up across all three tables
 * (see contextStats), because ancient options are usually a relic or potion by
 * another name.
 */
const METRIC_KIND_OF: Record<RawItem['kind'], MetricKind | null> = {
  card: 'cards',
  relic: 'relics',
  potion: 'potions',
  choice: null
}

/**
 * Plausible alternate spellings of an id, most-likely first, for the tolerant
 * rescue pass. Deliberately conservative: only reversible transforms of *form*
 * (namespace prefix, case, separator), never anything that could turn one
 * entity's id into another's.
 */
function idVariants(id: string): string[] {
  const out: string[] = []
  const push = (v: string): void => {
    if (v && v !== id && !out.includes(v)) out.push(v)
  }
  const trimmed = id.trim()
  push(trimmed)
  // "relics:FROZEN_EGG", "RELIC.FROZEN_EGG", "potions/FIRE_POTION"
  const stripped = trimmed.replace(/^[A-Za-z_]+[:./]/, '')
  push(stripped)
  for (const base of [trimmed, stripped]) {
    push(base.toUpperCase())
    push(base.replace(/[-\s]+/g, '_').toUpperCase())
    // PascalCase / camelCase -> UPPER_SNAKE ("FrozenEgg" -> "FROZEN_EGG")
    push(
      base
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/[-\s]+/g, '_')
        .toUpperCase()
    )
  }
  return out
}

/**
 * The *shape* of an id, for telemetry. Never the id itself: an unresolved id is
 * usually a real unreleased entity name, and the shape is the whole diagnosis
 * anyway ("we sent lowerCamel, the table holds UPPER_SNAKE").
 */
function idShape(id: string): string {
  const prefix = /^[A-Za-z_]+[:./]/.test(id) ? 'prefixed:' : ''
  const body = id.replace(/^[A-Za-z_]+[:./]/, '')
  if (/^[A-Z0-9]+(_[A-Z0-9]+)*$/.test(body)) return `${prefix}UPPER_SNAKE`
  if (/^[a-z0-9]+(_[a-z0-9]+)*$/.test(body)) return `${prefix}lower_snake`
  if (/^[a-z][a-zA-Z0-9]*$/.test(body)) return `${prefix}lowerCamel`
  if (/^[A-Z][a-zA-Z0-9]*$/.test(body)) return `${prefix}PascalCase`
  if (/^[a-z0-9]+(-[a-z0-9]+)*$/.test(body)) return `${prefix}kebab`
  return `${prefix}other`
}

function asArray(v: any): any[] {
  if (Array.isArray(v)) return v
  if (v && typeof v === 'object') return v.cards ?? v.relics ?? v.potions ?? v.data ?? []
  return []
}

/** Keep real numbers, turn the API's nulls (and any NaN) into an explicit null. */
function numOrNull(v: any): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** Compact fixed-3 for log lines; tolerant of undefined/NaN. */
function num(n: any): string {
  return typeof n === 'number' && Number.isFinite(n) ? n.toFixed(3) : '—'
}

/** "SOME_CARD_ID" -> "Some Card Id" fallback when a display name is missing. */
function prettify(id: string): string {
  return id
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim()
}

function confidenceFor(picks: number): 'high' | 'med' | 'low' {
  if (picks >= 2000) return 'high'
  if (picks >= 300) return 'med'
  return 'low'
}

function fmtCount(n: number): string {
  if (!Number.isFinite(n)) return '—'
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`
  return String(n)
}

function moments(xs: number[]): { mean: number; std: number } {
  const n = xs.length
  if (!n) return { mean: 0, std: 0 }
  const mean = xs.reduce((a, b) => a + b, 0) / n
  const variance = xs.reduce((a, b) => a + (b - mean) * (b - mean), 0) / n
  return { mean, std: Math.sqrt(variance) }
}
