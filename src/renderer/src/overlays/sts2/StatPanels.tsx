import { hasVisibleCardBounds } from '@shared/cardBadgeBounds'
import { scoreCoverage } from '@shared/recommendationScore'
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import styled, { keyframes } from 'styled-components'
import type { Sts2LayoutState, Sts2Rect, Sts2SkipRecommendation, Sts2StatPanel } from '@shared/types'
// The A–F palette is shared with the Codex tab, which grades the same cards —
// two copies would eventually disagree about what a "B" looks like.
import { TIER_COLORS, tierForScore } from '../../codex/tiers'

/**
 * Reward / merchant / event / ancient stat panels.
 *
 * These "hover tips" are anchored to the card/relic/potion/choice slots the scry
 * provider locates in live game memory: each panel's x/y is a fractional screen
 * position computed from the item's on-screen control (layoutState). Community
 * metrics and deck-conditioned advice are rendered from the Codex snapshot.
 * Uses the original HoverTip styling (border-image webp frame, Kreon, gold headers).
 */

export function StatPanels({
  panels,
  gameTips,
  shopGold,
  skipRecommendation,
  skipRecommendationPending = false,
  earlyRun = false,
  showHoverPanels = true
}: {
  panels: Sts2StatPanel[]
  gameTips?: Sts2LayoutState['gameTips']
  shopGold?: number | null
  skipRecommendation?: Sts2SkipRecommendation | null
  skipRecommendationPending?: boolean
  earlyRun?: boolean
  showHoverPanels?: boolean
}): JSX.Element {
  // Never clamp invalid/offscreen card geometry into visible ghost badges.
  panels = panels.filter(panel => !(panel.isCard || panel.id?.toUpperCase() === 'SKIP') || hasVisibleCardBounds(panel))
  // Match the original: only the item the game reports as hovered shows its full
  // stat tip (renderer `hoveredCard = cards?.find(x => x.isHovered)`), so at most
  // one panel is on screen at a time instead of every item's tip overlapping.
  const visible = showHoverPanels ? panels.filter((p) => p.isHovered) : []
  const obstacles = gameTips ? [...gameTips.text, ...gameTips.card] : []
  const skipPanel = panels.find((panel) => panel.id?.toUpperCase() === 'SKIP') ?? null
  return (
    <>
      {shopGold != null ? <GoldIndicator gold={shopGold} /> : null}
      {skipPanel ? (
        <SkipRecommendationBadge
          panel={skipPanel}
          recommendation={skipRecommendation ?? null}
          pending={skipRecommendationPending}
          earlyRun={earlyRun}
        />
      ) : null}
      {panels.map((panel, i) => (
        panel.id?.toUpperCase() !== 'SKIP' && (panel.badge || panel.score != null) ? (
          <ChoiceBadge
            key={`badge-${panel.id ?? panel.header}-${i}`}
            panel={panel}
          />
        ) : null
      ))}
      {visible.map((panel, i) => (
        <Panel key={`${panel.header}-${i}`} panel={panel} obstacles={obstacles} />
      ))}
    </>
  )
}

function GoldIndicator({ gold }: { gold: number }): JSX.Element {
  return (
    <GoldAnchor aria-label={`Remaining gold: ${gold}`}>
      <GoldCoin>G</GoldCoin>
      <GoldLabel>Gold</GoldLabel>
      <GoldValue>{gold.toLocaleString()}</GoldValue>
    </GoldAnchor>
  )
}

function SkipRecommendationBadge({
  panel, recommendation, pending, earlyRun
}: {
  panel: Sts2StatPanel
  recommendation: Sts2SkipRecommendation | null
  pending: boolean
  earlyRun: boolean
}): JSX.Element | null {
  // Do not clamp an unreadable/offscreen Skip button into a visible badge.
  if (!hasVisibleCardBounds(panel)) return null
  const bottom = panel.y + panel.h / 2
  const communitySkipRate = recommendation?.communitySkipRate ?? panel.badge?.pickRate ?? null
  const offers = recommendation?.communitySkipOffers ?? panel.badge?.sample ?? null
  const coverage = recommendation?.ratedOffers != null && recommendation.totalOffers != null
    ? `${recommendation.ratedOffers}/${recommendation.totalOffers} cards rated` : 'rating coverage unavailable'
  const best = recommendation
    ? `Highest rated: ${recommendation.bestCardName} · ${recommendation.bestCardScore}/100 (${coverage})`
    : pending ? 'Loading card ratings…' : 'Card ratings unavailable'
  const frequency = communitySkipRate == null ? 'Community skip rate unavailable'
    : `Community skipped ${communitySkipRate.toFixed(1)}% · ${offers == null ? 'sample unavailable' : `${offers.toLocaleString()} offers`}`
  const ready = !pending && recommendation?.guidanceReady === true &&
    recommendation.ratedOffers != null && recommendation.totalOffers != null &&
    recommendation.totalOffers >= 2 && recommendation.ratedOffers === recommendation.totalOffers &&
    Number.isFinite(recommendation.bestCardScore) && recommendation.bestCardScore >= 0 &&
    recommendation.bestCardScore <= 100
  const tier = ready ? tierForScore(recommendation.bestCardScore) : null
  const tone = tier === 'F' ? 'skip' : tier === 'A' || tier === 'S' ? 'take' : 'uncertain'
  const headline = tone === 'skip' ? 'CONSIDER SKIP'
    : tone === 'take' ? `CONSIDER ${recommendation!.bestCardName.toUpperCase()}` : 'UNCERTAIN'
  const reason = pending ? 'Loading card ratings…'
    : !recommendation ? 'Card ratings unavailable'
    : !ready ? 'Ratings or deck evidence incomplete'
    : `Best card ${recommendation.bestCardScore}/100 · ${recommendation.ratedOffers}/${recommendation.totalOffers} rated`
  const qualifier = earlyRun && tone === 'skip' ? 'Ratings only · build starters matter' : 'Based on card ratings'
  const title = `${headline}. ${reason}. Based on card ratings, not a Skip win estimate. ${best}. ${frequency}. Historical frequency is not advice.` +
    (recommendation?.scoreEvidence ? ` ${scoreCoverage(recommendation.scoreEvidence)}` : '')
  return (
    <SkipDecisionAnchor style={{
      left: `${panel.x * 100}%`, top: `calc(${bottom * 100}% + 8px)`,
      // Keep the centre on the real button; clip to available viewport space.
      maxWidth: `${Math.min(panel.x, 1 - panel.x) * 200}vw`,
      maxHeight: `max(0px, calc(${(1 - bottom) * 100}vh - 8px))`
    }}>
      <SkipDecisionButton $tone={tone} role="note" title={title} aria-label={title}>
        <SkipDecisionHeading $tone={tone}>{headline}</SkipDecisionHeading>
        <SkipDecisionBest>{reason}</SkipDecisionBest>
        <SkipDecisionQualifier>{qualifier}</SkipDecisionQualifier>
      </SkipDecisionButton>
    </SkipDecisionAnchor>
  )
}
function ChoiceBadge({ panel }: { panel: Sts2StatPanel }): JSX.Element | null {
  // Normally the provider supplies the full Codex badge payload. Keep a safe
  // fallback so a known panel with a score cannot silently lose its shield if
  // optional pick-rate metadata is absent on a newer catalog/game build.
  const stats = panel.badge ?? (
    panel.score == null
      ? null
      : {
          score: panel.score,
          tier: panel.tier ?? null,
          pickRate: null,
          actWinDelta: null,
          runWinDelta: null,
          winRate: null,
          sample: null,
          pickLabel: 'Pick' as const,
          sampleLabel: 'Offers',
          smithing: false,
          smithElo: null,
          smithPicks: null
        }
  )
  if (!stats) return null
  const hasData = stats.smithing || stats.score != null || stats.pickRate != null || stats.runWinDelta != null
  if (!hasData) return null

  const cardBottom = (panel.y + panel.h / 2) * 100
  // The shield is pinned to the card's upper-right area. Its size follows the
  // live hitbox so large reward cards and compact grid cards get proportional
  // marks without making the shield unreadably small.
  const shieldLeft = (panel.x - panel.w / 2 + panel.w * 0.88) * 100
  const shieldTop = (panel.y - panel.h / 2 + panel.h * 0.045) * 100
  const shieldScale = Math.max(0.68, Math.min(1.08, panel.w / 0.13))
  // Centre the compact metric strip on the live card hitbox, not its left edge.
  const metricsCenter = panel.x * 100
  const top = `calc(${Math.max(2, Math.min(98, cardBottom))}% + 6px)`
  const heat = heatFor(stats.score)
  const label = stats.smithing
    ? `${panel.header}: card score ${stats.score ?? 'unrated'}, Smith Elo ${stats.smithElo ?? 'unavailable'}, ${stats.smithPicks ?? 'unavailable'} Smith picks, upgrade win rate ${stats.winRate == null ? 'unavailable' : `${stats.winRate}%`}`
    : `${panel.header}: ${panel.isCard ? 'card rating' : 'rating'} ${stats.score == null ? 'unavailable' : `${Math.round(stats.score)} out of 100`}, ${stats.pickLabel.toLowerCase()} rate ${stats.pickRate == null ? 'unavailable' : formatPercent(stats.pickRate)}, Act clear-rate comparison unavailable, historical run win-rate delta ${stats.runWinDelta == null ? 'unavailable' : formatDelta(stats.runWinDelta, true)}`
  const baseTitle = stats.smithing
    ? `Card score ${stats.score ?? '—'} · Smith Elo ${stats.smithElo == null ? '—' : stats.smithElo.toFixed(0)} · Smith picks ${stats.smithPicks ?? '—'} · Upgrade WR ${stats.winRate == null ? '—' : `${stats.winRate.toFixed(1)}%`}`
    : `${panel.isCard ? 'Card rating' : 'Rating'} ${stats.score == null ? 'unavailable' : `${Math.round(stats.score)}/100`} · ${stats.pickLabel} rate ${stats.pickRate == null ? 'unavailable' : formatPercent(stats.pickRate)} · Act clear-rate comparison unavailable · Historical run win-rate delta ${stats.runWinDelta == null ? 'unavailable' : formatDelta(stats.runWinDelta, true)} · Not a prediction for this run · ${stats.sampleLabel}: ${stats.sample == null ? 'unavailable' : stats.sample.toLocaleString()}`

  const title = baseTitle + (panel.scoreEvidence ? ` · ${scoreCoverage(panel.scoreEvidence)}` : '')

  const emblem = (
    <BadgeEmblem>
      <ShieldArtwork score={stats.score} />
      <ScoreNumber>{stats.score == null ? '—' : Math.round(stats.score)}</ScoreNumber>
      <ScoreCaption>SCORE</ScoreCaption>
    </BadgeEmblem>
  )
  const metrics = (
    <MetricStrip $heat={heat}>
      {stats.smithing ? (
        <>
          <MetricCell>
            <MetricLabel>Smith Elo</MetricLabel>
            <MetricValue>{stats.smithElo == null ? '—' : Math.round(stats.smithElo).toString()}</MetricValue>
          </MetricCell>
          <MetricCell>
            <MetricLabel>Picks</MetricLabel>
            <MetricValue>{stats.smithPicks == null ? '—' : stats.smithPicks.toLocaleString()}</MetricValue>
          </MetricCell>
          <MetricCell>
            <MetricLabel>Upgrade WR</MetricLabel>
            <MetricValue $tone={toneFor(stats.winRate)}>{formatPercent(stats.winRate)}</MetricValue>
          </MetricCell>
        </>
      ) : (
        <>
          <MetricCell>
            <MetricLabel>{stats.pickLabel}</MetricLabel>
            <MetricValue>{formatPercent(stats.pickRate)}</MetricValue>
          </MetricCell>
          <MetricCell title="Act clear-rate comparison unavailable">
            <MetricLabel>Act clear</MetricLabel>
            <MetricValue $tone="muted">N/A</MetricValue>
          </MetricCell>
          <MetricCell title="Historical run win-rate difference in percentage points; not a prediction for this run">
            <MetricLabel>Run Δ</MetricLabel>
            <MetricValue $tone={toneFor(stats.runWinDelta)}>{formatDelta(stats.runWinDelta)}</MetricValue>
          </MetricCell>
        </>
      )}
    </MetricStrip>
  )

  if (panel.isCard) {
    return (
      <>
        <CardShieldAnchor
          style={{
            left: `${Math.max(0.5, Math.min(99, shieldLeft))}%`,
            top: `${Math.max(1, Math.min(98, shieldTop))}%`,
            transform: `translate(-50%, 0) scale(${shieldScale})`
          }}
          aria-label={label}
          title={title}
        >
          {emblem}
        </CardShieldAnchor>
        <CardMetricsAnchor style={{ left: `${metricsCenter}%`, top }}>
          {metrics}
        </CardMetricsAnchor>
      </>
    )
  }

  return (
    <BadgeAnchor
      $card={false}
      style={{ left: `${Math.max(8, Math.min(92, panel.x * 100))}%`, top: `${Math.max(4, Math.min(90, cardBottom))}%` }}
      aria-label={label}
      title={title}
    >
      {emblem}
      {metrics}
    </BadgeAnchor>
  )
}

type BadgeHeat = 'muted' | 'dull' | 'warm' | 'hot' | 'fire'

const BADGE_HEAT: Record<
  BadgeHeat,
  { strip: string; stripBorder: string }
> = {
  muted: {
    strip: 'linear-gradient(180deg, #343b43 0%, #171d25 100%)',
    stripBorder: 'rgba(177, 190, 201, 0.34)'
  },
  dull: {
    strip: 'linear-gradient(180deg, #354755 0%, #17232d 100%)',
    stripBorder: 'rgba(127, 174, 193, 0.4)'
  },
  warm: {
    strip: 'linear-gradient(180deg, #264d53 0%, #14292f 100%)',
    stripBorder: 'rgba(113, 207, 204, 0.42)'
  },
  hot: {
    strip: 'linear-gradient(180deg, #5c522d 0%, #29251b 100%)',
    stripBorder: 'rgba(235, 206, 116, 0.48)'
  },
  fire: {
    strip: 'linear-gradient(180deg, #743821 0%, #351b19 100%)',
    stripBorder: 'rgba(255, 150, 83, 0.58)'
  }
}

interface ShieldStop {
  score: number
  rim: string
  highlight: string
  top: string
  bottom: string
  faceTop: string
  faceBottom: string
  glow: string
}

/** The reference badge evolves from cold steel through cyan, gold and flame. */
const SHIELD_STOPS: ShieldStop[] = [
  { score: 0, rim: '#60666c', highlight: '#b8bec2', top: '#515961', bottom: '#242b34', faceTop: '#35404a', faceBottom: '#111821', glow: '#9daab3' },
  { score: 20, rim: '#617b91', highlight: '#c4d2dc', top: '#4d6174', bottom: '#1b2b3b', faceTop: '#263b4d', faceBottom: '#101b28', glow: '#8faec5' },
  { score: 35, rim: '#4b98ad', highlight: '#c4e6e8', top: '#36778e', bottom: '#163747', faceTop: '#1d5368', faceBottom: '#102531', glow: '#66c4d4' },
  { score: 55, rim: '#57b7b0', highlight: '#d0f0d7', top: '#398d89', bottom: '#17494b', faceTop: '#1e696b', faceBottom: '#102e35', glow: '#7bd9ce' },
  { score: 60, rim: '#b4b96c', highlight: '#f0e8a7', top: '#85864d', bottom: '#414326', faceTop: '#505332', faceBottom: '#20251b', glow: '#d4d28a' },
  { score: 70, rim: '#d3a34f', highlight: '#fff0bd', top: '#ae8135', bottom: '#674018', faceTop: '#765023', faceBottom: '#2c1e16', glow: '#f2c56a' },
  { score: 80, rim: '#e68b38', highlight: '#fff0ad', top: '#c76b25', bottom: '#783016', faceTop: '#8f431f', faceBottom: '#351b17', glow: '#ff9a43' },
  { score: 90, rim: '#ec632c', highlight: '#fff0bd', top: '#cf4d21', bottom: '#751b12', faceTop: '#9a321b', faceBottom: '#3a1412', glow: '#ff6a2b' },
  { score: 100, rim: '#ff7b32', highlight: '#fff8d2', top: '#e45a20', bottom: '#8d150b', faceTop: '#ad3518', faceBottom: '#46100c', glow: '#ffad33' }
]

function mixHex(a: string, b: string, amount: number): string {
  const x = Number.parseInt(a.slice(1), 16)
  const y = Number.parseInt(b.slice(1), 16)
  const channel = (shift: number): number =>
    Math.round(((x >> shift) & 255) + (((y >> shift) & 255) - ((x >> shift) & 255)) * amount)
  return `#${[channel(16), channel(8), channel(0)].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

function shieldPalette(score: number | null): Omit<ShieldStop, 'score'> {
  const value = Math.max(0, Math.min(100, score ?? 0))
  let lower = SHIELD_STOPS[0]
  let upper = SHIELD_STOPS[SHIELD_STOPS.length - 1]
  for (let i = 1; i < SHIELD_STOPS.length; i++) {
    if (value <= SHIELD_STOPS[i].score) {
      lower = SHIELD_STOPS[i - 1]
      upper = SHIELD_STOPS[i]
      break
    }
  }
  const t = upper.score === lower.score ? 0 : (value - lower.score) / (upper.score - lower.score)
  return {
    rim: mixHex(lower.rim, upper.rim, t),
    highlight: mixHex(lower.highlight, upper.highlight, t),
    top: mixHex(lower.top, upper.top, t),
    bottom: mixHex(lower.bottom, upper.bottom, t),
    faceTop: mixHex(lower.faceTop, upper.faceTop, t),
    faceBottom: mixHex(lower.faceBottom, upper.faceBottom, t),
    glow: mixHex(lower.glow, upper.glow, t)
  }
}

function ShieldArtwork({ score }: { score: number | null }): JSX.Element {
  const id = `shield-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const palette = shieldPalette(score)
  const value = score ?? 0
  const flameLevel = value >= 80 ? Math.min(1, (value - 76) / 24) : 0
  return (
    <svg
      viewBox="0 0 72 84"
      width="46"
      height="54"
      aria-hidden="true"
      focusable="false"
      style={{ overflow: 'visible', position: 'absolute', top: 0, left: 1 }}
    >
      <defs>
        <linearGradient id={`${id}-rim`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={palette.highlight} />
          <stop offset="0.34" stopColor={palette.rim} />
          <stop offset="0.7" stopColor={palette.top} />
          <stop offset="1" stopColor={palette.bottom} />
        </linearGradient>
        <linearGradient id={`${id}-body`} x1="0" y1="0" x2="0.18" y2="1">
          <stop offset="0" stopColor={palette.top} />
          <stop offset="1" stopColor={palette.bottom} />
        </linearGradient>
        <linearGradient id={`${id}-face`} x1="0" y1="0" x2="0.1" y2="1">
          <stop offset="0" stopColor={palette.faceTop} />
          <stop offset="1" stopColor={palette.faceBottom} />
        </linearGradient>
        <linearGradient id={`${id}-flame`} x1="0" y1="0" x2="0.2" y2="1">
          <stop offset="0" stopColor="#fff7b5" />
          <stop offset="0.28" stopColor="#ffcf4c" />
          <stop offset="0.62" stopColor="#ff741f" />
          <stop offset="1" stopColor="#c71e0c" />
        </linearGradient>
        <filter id={`${id}-glow`} x="-45%" y="-35%" width="190%" height="190%">
          <feGaussianBlur stdDeviation="2.4" />
        </filter>
        <filter id={`${id}-shadow`} x="-40%" y="-35%" width="180%" height="180%">
          <feDropShadow dx="0" dy="0" stdDeviation="2.1" floodColor={palette.glow} floodOpacity="0.62" />
          <feDropShadow dx="0" dy="2" stdDeviation="1.8" floodColor="#000000" floodOpacity="0.78" />
        </filter>
      </defs>
      {flameLevel > 0 ? (
        <g opacity={0.62 + flameLevel * 0.38}>
          <path
            d="M9 73 C2 67 2 59 7 52 C1 45 4 35 12 28 C9 39 15 44 19 47 C16 35 21 23 29 14 C27 28 33 34 36 40 C39 27 46 17 55 10 C51 25 56 32 62 36 C68 30 69 23 69 18 C76 32 71 44 65 52 C70 60 66 68 60 73 C48 79 22 79 9 73 Z"
            fill={`url(#${id}-flame)`}
            filter={`url(#${id}-glow)`}
          />
          <path
            d="M10 70 C4 63 8 55 13 50 C12 59 18 63 23 65 M59 69 C66 62 63 54 59 49 C59 58 53 63 49 65"
            fill="none"
            stroke="#ffb747"
            strokeWidth="2.3"
            strokeLinecap="round"
            opacity={0.65}
          />
        </g>
      ) : null}
      <path
        d="M36 3 L60 14 L67 23 L62 55 L36 79 L10 55 L5 23 L12 14 Z"
        fill={`url(#${id}-rim)`}
        stroke={palette.bottom}
        strokeWidth="2.2"
        strokeLinejoin="round"
        filter={`url(#${id}-shadow)`}
      />
      <path
        d="M36 9 L56 19 L61 25 L57 52 L36 72 L15 52 L11 25 L16 19 Z"
        fill={`url(#${id}-body)`}
        stroke={palette.highlight}
        strokeOpacity="0.38"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <path
        d="M36 14 L53 22 L57 27 L53 49 L36 67 L19 49 L15 27 L19 22 Z"
        fill={`url(#${id}-face)`}
      />
      <path
        d="M12 20 L36 7 L60 20 M12 25 L16 51 L36 72"
        fill="none"
        stroke={palette.highlight}
        strokeOpacity="0.72"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M60 25 L56 51 L36 72"
        fill="none"
        stroke={palette.bottom}
        strokeOpacity="0.92"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M19 23 L36 15 L53 23"
        fill="none"
        stroke="#ffffff"
        strokeOpacity="0.23"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      {value >= 90 ? (
        <path
          d="M10 63 C15 68 21 69 26 69 M62 63 C57 68 51 69 46 69"
          fill="none"
          stroke="#ffe8a0"
          strokeOpacity="0.72"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      ) : null}
    </svg>
  )
}

function heatFor(score: number | null): BadgeHeat {
  if (score == null || score < 20) return 'muted'
  if (score < 30) return 'dull'
  if (score < 60) return 'warm'
  if (score < 85) return 'hot'
  return 'fire'
}

function formatPercent(value: number | null): string {
  return value == null ? '—' : `${value.toFixed(1)}%`
}

function formatDelta(value: number | null, fullUnit = false): string {
  if (value == null) return '—'
  const unit = fullUnit ? ' percentage points' : ' pp'
  if (value === 0) return '0.0' + unit
  const magnitude = Math.abs(value)
  const text = magnitude < 0.05 ? '<0.1' : magnitude.toFixed(1)
  return `${value > 0 ? '+' : '−'}${text}${unit}`
}

function toneFor(value: number | null): 'good' | 'bad' | 'muted' {
  if (value == null || value === 0) return 'muted'
  return value > 0 ? 'good' : 'bad'
}

function Panel({
  panel,
  obstacles
}: {
  panel: Sts2StatPanel
  obstacles: Sts2Rect[]
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  // Start where the old code put it. If measurement or the game's tip rects are
  // unavailable this is also where it stays, so the previous behaviour is the
  // floor rather than a corner-of-the-screen fallback.
  const [style, setStyle] = useState<CSSProperties>(() => besideItemStyle(panel))

  // The placement resolves to PIXELS, so unlike the percentage anchors it used
  // to use it does not survive the viewport changing underneath it — a window
  // resize, or the overlay's zoom factor being re-applied when the game's
  // resolution changes. Both arrive as a resize event; refit on them.
  const [viewport, setViewport] = useState(0)
  useEffect(() => {
    const onResize = (): void => setViewport((n) => n + 1)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // The panel's height depends on its content, so a row arriving (deck advice
  // resolving) has to re-run the fit — hence the content in the key, not just
  // the geometry.
  const fitKey = JSON.stringify([
    viewport,
    panel.x,
    panel.y,
    panel.w,
    panel.h,
    panel.header,
    panel.rows,
    panel.reasons ?? null,
    panel.deckAdvicePending ?? false,
    obstacles
  ])

  // Where we last put it, and for which item. A placement that is still clear
  // is never revised, which is what keeps a 250ms poll from flapping the panel
  // around: the game's tips appear, resize and settle over several frames, so
  // consecutive polls legitimately disagree about how many tips exist and how
  // big they are. Re-deciding on every one of those would move the panel two or
  // three times per hover, which reads worse than the overlap did.
  //
  // Chasing the optimum is the wrong goal here — a tooltip that holds still and
  // is readable beats one that keeps finding a slightly better seat. Only an
  // actual collision earns a move. Keyed per hovered item upstream, so this
  // resets when the player hovers something else; the anchor check covers the
  // case where the same item's own geometry moves.
  const held = useRef<{ anchor: string; left: number; top: number } | null>(null)
  const anchor = `${panel.x},${panel.y},${panel.w},${panel.h}`

  useLayoutEffect(() => {
    const el = ref.current
    const parent = el?.offsetParent as HTMLElement | null
    if (!el || !parent) return
    const parentWidth = parent.clientWidth
    const parentHeight = parent.clientHeight
    if (!parentWidth || !parentHeight) return
    const rect = el.getBoundingClientRect()
    if (!rect.width || !rect.height) return

    const boxes = obstacles.map((o) => ({
      left: o.x * parentWidth,
      top: o.y * parentHeight,
      width: o.w * parentWidth,
      height: o.h * parentHeight
    }))

    // Already somewhere that works for this item? Stay there.
    const current = held.current
    if (current && current.anchor === anchor) {
      const box = {
        left: current.left,
        top: current.top,
        width: rect.width,
        height: rect.height
      }
      if (boxes.every((o) => overlapArea(box, o) === 0)) return
    }

    const placed = placePanel(
      panel,
      { width: rect.width, height: rect.height },
      { width: parentWidth, height: parentHeight },
      boxes
    )
    // Replaces the whole style object on purpose: the fallback anchors with
    // `right`, and a leftover `right` alongside a new `left` would stretch the
    // panel across the screen instead of moving it.
    setStyle({ left: placed.left, top: placed.top })
    held.current = { anchor, ...placed }
    // fitKey is the serialised form of `panel` + `obstacles`; both are rebuilt
    // from IPC JSON every poll, so depending on them by identity would re-run
    // this on every tick that changed nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitKey])

  return (
    <Anchor ref={ref} style={style}>
      <HoverTip>
        <HoverTipBackground />
        <Content>
          <strong>{panel.header}</strong>
          {panel.remainingGold != null ? (
            <GoldAfter $affordable={panel.remainingGold >= 0}>
              {panel.remainingGold >= 0
                ? `Gold after purchase: ${panel.remainingGold.toLocaleString()}`
                : `Not enough gold · short ${Math.abs(panel.remainingGold).toLocaleString()}`}
            </GoldAfter>
          ) : null}
          {panel.known === false ? (
            <NoData>No Codex data for this item</NoData>
          ) : (
            <>
              <Table>
                <tbody>
                  {panel.deckAdvicePending && !panel.deckScored ? (
                    <tr>
                      <td>For your deck</td>
                      <td>
                        <LoadingDots />
                      </td>
                    </tr>
                  ) : null}
                  {panel.rows.map(([label, value], r) => (
                    <tr key={r}>
                      <td>{label}</td>
                      <td style={valueStyle(label, value)}>{value}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              {panel.reasons && panel.reasons.length > 0 && (
                <Reasons>
                  {panel.reasons.slice(0, 4).map((reason, r) => (
                    <li key={r}>{reason}</li>
                  ))}
                </Reasons>
              )}
            </>
          )}
        </Content>
      </HoverTip>
    </Anchor>
  )
}

function tierColor(value: string): string | undefined {
  return TIER_COLORS[value.trim().charAt(0).toUpperCase()]
}

/**
 * Colour the *text* of a stat value (no chips): letter grades by A–F rank, and
 * the deck-conditioned lift green when positive / red when negative.
 */
function valueStyle(label: string, value: string): CSSProperties | undefined {
  // Both the global Tier and the deck-conditioned "For your deck" are A–F grades,
  // coloured the same way (A green → F red).
  if (label === 'Tier' || label === 'For your deck') {
    const c = tierColor(value)
    return c ? { color: c, fontWeight: 400 } : undefined
  }
  return undefined
}

/** Animated three-dot placeholder shown while deck advice is still loading. */
function LoadingDots(): JSX.Element {
  return (
    <Dots title="loading deck advice…" aria-label="loading">
      <span />
      <span />
      <span />
    </Dots>
  )
}

/** Gap between the panel and whatever it sits next to, in overlay pixels. */
const GAP_PX = 12

/**
 * Place the tip BESIDE the item, not on it. `panel.x/y` is the item's centre and
 * `panel.w/h` its size (both screen fractions). Mirroring the original's
 * useHoverTipPosition fallback: align the tip's top to the item's top edge
 * (`y - h/2`) and sit it just off a vertical edge (`x ± w/2`) with a small gap.
 * Items on the left half get the tip on their right; items on the right half get
 * it on their left, so tips never run off-screen. The 12px gap scales with the
 * overlay's zoom factor, so it tracks the game's UI scale.
 *
 * This is the placement used before the game's own tip rects were readable, and
 * it is still the *preferred* one — see `placePanel`. It stays as the pre-layout
 * fallback so nothing flashes in the top-left corner on the first frame.
 */
function besideItemStyle(panel: Sts2StatPanel): CSSProperties {
  const top = `${(panel.y - panel.h / 2) * 100}%`
  if (panel.x <= 0.5) {
    return { top, left: `calc(${(panel.x + panel.w / 2) * 100}% + ${GAP_PX}px)` }
  }
  return { top, right: `calc(${(1 - (panel.x - panel.w / 2)) * 100}% + ${GAP_PX}px)` }
}

interface Box {
  left: number
  top: number
  width: number
  height: number
}

/** Area the two boxes share, in square pixels; 0 when they merely touch. */
function overlapArea(a: Box, b: Box): number {
  const w = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)
  const h = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top)
  return w > 0 && h > 0 ? w * h : 0
}

/**
 * Choose where the stat panel goes so it does not cover the game's own tooltip.
 *
 * The problem this solves: the game draws its keyword/relic explanations right
 * beside the hovered item, which is precisely where we were putting ours. Two
 * tooltips stacked on the same pixels leave neither readable, and the game's is
 * the one the player asked for by hovering.
 *
 * Candidates are tried in order of how much they resemble the placement we
 * would have chosen anyway, and the FIRST one that touches nothing wins — so
 * with no game tips on screen (or none in the way) this returns exactly the old
 * position, to the pixel:
 *
 *   1. beside the item, preferred side          ← the historical placement
 *   2. same side, pushed below the tips blocking it
 *   3. same side, pulled above them
 *   4–6. the same three on the item's other side
 *
 * Staying on the preferred side and moving DOWN is tried before crossing to the
 * other side because that is where the eye already is — and because it is what
 * the original companion did: its primary branch stacked its tip directly under
 * the game's, and only went looking for another side when that did not fit.
 *
 * If everything collides — a cramped window where the game's tips span the free
 * space — the least-covered candidate is used rather than hiding the panel:
 * partially covered still beats absent, and absent has no way to explain itself.
 *
 * All coordinates are overlay pixels (the zoom-scaled CSS pixel space the
 * panels already live in), not fractions.
 */
function placePanel(
  panel: Sts2StatPanel,
  size: { width: number; height: number },
  parent: { width: number; height: number },
  obstacles: Box[]
): { left: number; top: number } {
  const { width: parentWidth, height: parentHeight } = parent
  const itemLeft = (panel.x - panel.w / 2) * parentWidth
  const itemRight = (panel.x + panel.w / 2) * parentWidth
  const itemTop = (panel.y - panel.h / 2) * parentHeight
  // Items on the left half get their tip on the right and vice versa, so a tip
  // never runs off the near edge.
  const preferRight = panel.x <= 0.5

  const fit = (left: number, top: number): Box => ({
    left: Math.max(0, Math.min(left, parentWidth - size.width)),
    top: Math.max(0, Math.min(top, parentHeight - size.height)),
    width: size.width,
    height: size.height
  })

  const candidates: Box[] = []
  for (const right of [preferRight, !preferRight]) {
    const left = right ? itemRight + GAP_PX : itemLeft - GAP_PX - size.width
    const beside = fit(left, itemTop)
    candidates.push(beside)
    // Only the tips sharing a vertical band with this candidate can be escaped
    // by moving up or down; one off to the side is not what is in the way.
    const inTheWay = obstacles.filter(
      (o) => o.left < beside.left + beside.width && o.left + o.width > beside.left
    )
    if (inTheWay.length === 0) continue
    const below = Math.max(...inTheWay.map((o) => o.top + o.height)) + GAP_PX
    const above = Math.min(...inTheWay.map((o) => o.top)) - GAP_PX - size.height
    candidates.push(fit(left, below))
    candidates.push(fit(left, above))
  }

  let best = candidates[0] ?? fit(itemRight + GAP_PX, itemTop)
  let bestScore = Number.POSITIVE_INFINITY
  for (const candidate of candidates) {
    let score = 0
    for (const obstacle of obstacles) score += overlapArea(candidate, obstacle)
    if (score === 0) return { left: candidate.left, top: candidate.top }
    if (score < bestScore) {
      bestScore = score
      best = candidate
    }
  }
  return { left: best.left, top: best.top }
}

const SkipDecisionAnchor = styled.div`
  position: absolute;
  z-index: 24;
  transform: translateX(-50%);
  width: 216px;
  overflow: hidden;
  pointer-events: none;
  user-select: none;
  filter: drop-shadow(0 3px 4px rgba(0,0,0,0.82));
`
type SkipTone = 'skip' | 'take' | 'uncertain'
const skipPalette: Record<SkipTone, { ink: string; top: string; bottom: string; border: string }> = {
  skip: { ink: '#b8f5d0', top: '#244438', bottom: '#15271f', border: '#62ab83' },
  take: { ink: '#c4e7ff', top: '#243c51', bottom: '#152737', border: '#6aa9cb' },
  uncertain: { ink: '#f5d69c', top: '#282734', bottom: '#181820', border: '#a18c67' }
}
const SkipDecisionButton = styled.div<{ $tone: SkipTone }>`
  box-sizing: border-box;
  width: 100%;
  padding: 5px 8px;
  color: #fff2d6;
  background: linear-gradient(180deg, ${p => skipPalette[p.$tone].top}, ${p => skipPalette[p.$tone].bottom});
  border: 1px solid ${p => skipPalette[p.$tone].border};
  border-radius: 7px;
  box-shadow: inset 0 1px rgba(255,255,255,0.12);
`
const SkipDecisionHeading = styled.div<{ $tone: SkipTone }>`
  color: ${p => skipPalette[p.$tone].ink};
  text-align: center;
  font: 800 12px/1.25 system-ui, sans-serif;
  letter-spacing: 0.035em;
  overflow-wrap: anywhere;
`
const SkipDecisionBest = styled.div`
  margin-top: 3px;
  color: #d9d3c7;
  text-align: center;
  overflow-wrap: anywhere;
  font: 10px/1.25 system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
`

const SkipDecisionQualifier = styled.div`
  margin-top: 3px;
  color: #ccc5b7;
  text-align: center;
  font: 9px/1.3 system-ui, sans-serif;
  overflow-wrap: anywhere;
`

const GoldAnchor = styled.div`
  position: absolute;
  top: 12%;
  right: 18px;
  z-index: 19;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px 5px 7px;
  color: #fff1c8;
  background: linear-gradient(180deg, #38434a 0%, #202930 100%);
  border: 1px solid oklch(0.82 0.06 80 / 42%);
  border-radius: 7px;
  box-shadow: 0 2px 5px oklch(0 0 0 / 45%), inset 0 1px oklch(1 0 0 / 12%);
  font-family: 'Kreon', Georgia, serif;
  pointer-events: none;
  text-shadow: 1px 1px 1px #000;
`
const GoldCoin = styled.span`
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  color: #5a3b0a;
  background: radial-gradient(circle at 35% 30%, #fff0a8, #e1a82f 58%, #885413);
  border: 1px solid #f7d778;
  font: 800 10px 'Kreon', Georgia, serif;
`
const GoldLabel = styled.span`
  color: #d7d0bc;
  font-size: 11px;
`
const GoldValue = styled.span`
  color: #ffdc72;
  font: 700 13px 'Cascadia Code', monospace;
`

const badgeEnter = keyframes`
  from { opacity: 0; filter: brightness(0.88); }
  to { opacity: 1; filter: brightness(1); }
`

const BadgeAnchor = styled.div<{ $card: boolean }>`
  position: absolute;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 6px;
  transform: ${(p) => p.$card ? 'translateY(0)' : 'translate(-50%, -50%)'};
  animation: ${badgeEnter} 280ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
  pointer-events: none;
  user-select: none;
  filter: drop-shadow(2px 3px 2px oklch(0 0 0 / 62%));
`

// Two independently positioned layers let the shield sit on the card face while
// the detailed metric strip stays below the frame. Both ease between live memory
// samples instead of visibly snapping at the reader's 250 ms cadence.
const CardShieldAnchor = styled.div`
  position: absolute;
  z-index: 22;
  display: flex;
  align-items: center;
  justify-content: center;
  transform-origin: top center;
  transition: left 190ms cubic-bezier(0.2, 0.8, 0.2, 1),
    top 190ms cubic-bezier(0.2, 0.8, 0.2, 1),
    transform 190ms cubic-bezier(0.2, 0.8, 0.2, 1);
  animation: ${badgeEnter} 280ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
  pointer-events: none;
  user-select: none;
  filter: drop-shadow(2px 3px 2px oklch(0 0 0 / 62%));
  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
`

const CardMetricsAnchor = styled.div`
  position: absolute;
  z-index: 20;
  display: flex;
  align-items: center;
  transform: translateX(-50%);
  transition: left 190ms cubic-bezier(0.2, 0.8, 0.2, 1),
    top 190ms cubic-bezier(0.2, 0.8, 0.2, 1);
  pointer-events: none;
  user-select: none;
  filter: drop-shadow(2px 3px 2px oklch(0 0 0 / 62%));
  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
`

const BadgeEmblem = styled.span`
  position: relative;
  isolation: isolate;
  flex: 0 0 48px;
  width: 48px;
  height: 62px;
  display: block;
  filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.95));
`

const ScoreNumber = styled.span`
  position: absolute;
  z-index: 2;
  top: 25px;
  left: 2px;
  right: 2px;
  transform: translateY(-50%);
  color: #f7f1df;
  text-align: center;
  font: 800 18px/1 'Kreon', Georgia, serif;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.5px;
  text-shadow: 1px 2px 2px #000, 0 0 4px #000, 0 0 6px rgba(255, 238, 193, 0.26);
  pointer-events: none;
`

const ScoreCaption = styled.span`
  position: absolute;
  bottom: 1px;
  left: 0;
  right: 0;
  color: #e0d9c8;
  text-align: center;
  font: 700 7px/1 system-ui, sans-serif;
  letter-spacing: 1px;
  text-shadow: 0 1px 2px #000;
  pointer-events: none;
`

const MetricStrip = styled.div<{ $heat: BadgeHeat }>`
  position: relative;
  display: grid;
  grid-template-columns: repeat(3, minmax(max-content, 1fr));
  min-width: 141px;
  align-items: stretch;
  min-height: 27px;
  overflow: hidden;
  border: 1px solid ${(p) => BADGE_HEAT[p.$heat].stripBorder};
  border-radius: 6px;
  background: ${(p) => BADGE_HEAT[p.$heat].strip};
  box-shadow: inset 0 1px oklch(1 0 0 / 16%), 0 2px 4px rgba(0,0,0,0.65), ${(p) => p.$heat === 'fire' ? '0 0 8px rgba(255, 74, 20, 0.38)' : 'none'};
  &::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 1px;
    background: rgba(255, 245, 205, 0.3);
  }
`

const MetricCell = styled.div`
  display: flex;
  min-width: 0;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 2px 5px 3px;
  & + & { border-left: 1px solid oklch(1 0 0 / 15%); }
`

const MetricLabel = styled.span`
  color: #c1c9ca;
  font: 600 9px/1.2 system-ui, sans-serif;
  white-space: nowrap;
  text-shadow: 1px 1px 1px #000;
`

const MetricValue = styled.span<{ $tone?: 'good' | 'bad' | 'muted' }>`
  margin-top: 2px;
  color: ${(p) => p.$tone === 'good' ? '#9ee66b' : p.$tone === 'bad' ? '#ffb69c' : '#f0d47a'};
  font: 700 11px/1.2 system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-shadow: 1px 1px 1px #000;
`

const Anchor = styled.div`
  position: absolute;
`

const blink = keyframes`
  0%, 80%, 100% { opacity: 0.25; transform: translateY(0); }
  40% { opacity: 1; transform: translateY(-1px); }
`

const Dots = styled.span`
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 1em;
  color: var(--brand);
  span {
    width: 4px;
    height: 4px;
    border-radius: 50%;
    background: currentColor;
    animation: ${blink} 1.1s ease-in-out infinite both;
  }
  span:nth-child(2) {
    animation-delay: 0.15s;
  }
  span:nth-child(3) {
    animation-delay: 0.3s;
  }
`

const backgroundUrl = 'https://static.untapped.gg/untapped-companion/sts2/sts2-hover-tip.webp'

const HoverTip = styled.div`
  width: 260px;
  position: relative;
  display: flow-root;
  filter: drop-shadow(9px 9px 0 oklch(0 0 0 / 30%));
`

const HoverTipBackground = styled.div`
  position: absolute;
  top: 0;
  left: 0;
  z-index: -1;
  width: 100%;
  height: 100%;

  border-image: url(${backgroundUrl}) 24 fill / 24px stretch;
  background-image: url(${backgroundUrl});
  background-size: 100% 100%;
  background-repeat: no-repeat;
  filter: brightness(1) saturate(0);
`

const Content = styled.div`
  margin: 12px 21px 18px 21px;
  font-family: Kreon;
  text-shadow: 2px 2px 0 oklch(0 0 0 / 50%);
  letter-spacing: 1px;
  color: #fff6e2;

  strong {
    font-size: 22px;
    font-weight: 400;
    color: var(--brand);
    display: block;
    margin-bottom: 4px;
  }
`

const GoldAfter = styled.div<{ $affordable: boolean }>`
  display: inline-block;
  margin: 3px 0 7px;
  padding: 3px 7px;
  color: ${(p) => p.$affordable ? '#ffdf83' : '#ff987d'};
  background: oklch(0 0 0 / 24%);
  border: 1px solid oklch(0.82 0.06 80 / 26%);
  border-radius: 4px;
  font-size: 12px;
  letter-spacing: 0.2px;
`

const NoData = styled.div`
  font-size: 15px;
  font-weight: 300;
  color: #8a857c;
  font-style: italic;
`

const Reasons = styled.ul`
  margin: 8px 0 0 0;
  padding: 0;
  list-style: none;
  font-size: 14px;
  font-weight: 300;

  li {
    position: relative;
    padding-left: 12px;
    line-height: 1.35;
    color: #87ceeb;
  }

  li::before {
    content: '›';
    position: absolute;
    left: 0;
    color: var(--brand);
  }
`

const Table = styled.table`
  border-collapse: collapse;
  font-size: 16px;
  font-weight: 300;
  white-space: nowrap;
  width: 100%;

  td {
    padding: 1px 0;
    text-align: right;
  }

  td:first-child {
    text-align: left;
    padding-right: 16px;
  }
`
