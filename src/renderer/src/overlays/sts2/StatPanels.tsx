import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import styled, { keyframes } from 'styled-components'
import type { Sts2LayoutState, Sts2Rect, Sts2StatPanel } from '@shared/types'
// The A–F palette is shared with the Codex tab, which grades the same cards —
// two copies would eventually disagree about what a "B" looks like.
import { TIER_COLORS } from '../../codex/tiers'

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
  showHoverPanels = true
}: {
  panels: Sts2StatPanel[]
  gameTips?: Sts2LayoutState['gameTips']
  shopGold?: number | null
  showHoverPanels?: boolean
}): JSX.Element {
  // Match the original: only the item the game reports as hovered shows its full
  // stat tip (renderer `hoveredCard = cards?.find(x => x.isHovered)`), so at most
  // one panel is on screen at a time instead of every item's tip overlapping.
  const visible = showHoverPanels ? panels.filter((p) => p.isHovered) : []
  const obstacles = gameTips ? [...gameTips.text, ...gameTips.card] : []
  return (
    <>
      {shopGold != null ? <GoldIndicator gold={shopGold} /> : null}
      {panels.map((panel, i) => (
        panel.badge || panel.score != null ? (
          <ChoiceBadge
            key={`badge-${panel.header}-${i}-${panel.badge?.score ?? panel.score ?? 'none'}`}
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
  // Card badges are anchored to the visible card's lower-left corner. Other
  // selectable buttons (Skip, event and Ancient choices) keep their centered
  // placement because they do not have a card frame to align against.
  const cardLeft = (panel.x - panel.w / 2) * 100
  const left = panel.isCard
    ? Math.max(0.5, Math.min(98, cardLeft))
    : Math.max(8, Math.min(92, panel.x * 100))
  const cardBottom = (panel.y + panel.h / 2) * 100
  const top = panel.isCard
    ? `calc(${Math.max(2, Math.min(98, cardBottom))}% - 16px)`
    : `${Math.max(4, Math.min(90, cardBottom))}%`
  const heat = heatFor(stats.score)
  return (
    <BadgeAnchor
      $card={!!panel.isCard}
      style={{ left: `${left}%`, top }}
      aria-label={stats.smithing
        ? `${panel.header}: card score ${stats.score ?? 'unrated'}, Smith Elo ${stats.smithElo ?? 'unavailable'}, ${stats.smithPicks ?? 0} Smith picks, upgrade win rate ${stats.winRate == null ? 'unavailable' : `${stats.winRate}%`}`
        : `${panel.header}: score ${stats.score ?? 'unrated'}, ${stats.pickLabel.toLowerCase()} rate ${stats.pickRate == null ? 'unavailable' : `${stats.pickRate}%`}, act win impact unavailable, run win impact ${stats.runWinDelta == null ? 'unavailable' : `${stats.runWinDelta}%`}`}
      title={stats.smithing
        ? `Card score ${stats.score ?? '—'} · Smith Elo ${stats.smithElo == null ? '—' : stats.smithElo.toFixed(0)} · Smith picks ${stats.smithPicks ?? '—'} · Upgrade WR ${stats.winRate == null ? '—' : `${stats.winRate.toFixed(1)}%`}`
        : `Score ${stats.score ?? '—'} · ${stats.pickLabel} ${stats.pickRate == null ? '—' : `${stats.pickRate.toFixed(1)}%`} · Act — · Run ${formatDelta(stats.runWinDelta)} · Sample ${stats.sample == null ? '—' : stats.sample.toLocaleString()}`}
    >
      <BadgeEmblem $heat={heat}>
        {heat === 'hot' || heat === 'fire' ? <ShieldFlame $heat={heat} /> : null}
        <ScoreShield $heat={heat}>
          <ShieldInset>
            <ScoreNumber>{stats.score == null ? '—' : Math.round(stats.score)}</ScoreNumber>
          </ShieldInset>
        </ScoreShield>
      </BadgeEmblem>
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
            <MetricCell>
              <MetricLabel>Act</MetricLabel>
              <MetricValue $tone="muted">—</MetricValue>
            </MetricCell>
            <MetricCell>
              <MetricLabel>Run</MetricLabel>
              <MetricValue $tone={toneFor(stats.runWinDelta)}>{formatDelta(stats.runWinDelta)}</MetricValue>
            </MetricCell>
          </>
        )}
      </MetricStrip>
    </BadgeAnchor>
  )
}

type BadgeHeat = 'muted' | 'dull' | 'warm' | 'hot' | 'fire'

const BADGE_HEAT: Record<
  BadgeHeat,
  { shield: string; border: string; glow: string; strip: string; stripBorder: string }
> = {
  muted: {
    shield: 'linear-gradient(145deg, #d6d9d8 0%, #777d82 42%, #303943 100%)',
    border: '#e3e5e3',
    glow: '0 1px 5px rgba(0, 0, 0, 0.9)',
    strip: 'linear-gradient(180deg, #3b4249 0%, #1c2229 100%)',
    stripBorder: 'rgba(196, 206, 211, 0.32)'
  },
  dull: {
    shield: 'linear-gradient(145deg, #dfc58a 0%, #87643a 45%, #34261e 100%)',
    border: '#f0d69b',
    glow: '0 0 6px rgba(176, 128, 58, 0.3), 0 1px 5px #000',
    strip: 'linear-gradient(180deg, #514332 0%, #241d1c 100%)',
    stripBorder: 'rgba(232, 190, 117, 0.34)'
  },
  warm: {
    shield: 'linear-gradient(145deg, #fff2aa 0%, #e6a438 40%, #71300f 100%)',
    border: '#fff0b6',
    glow: '0 0 8px rgba(255, 182, 63, 0.38), 0 1px 5px #000',
    strip: 'linear-gradient(180deg, #65452a 0%, #2d211b 100%)',
    stripBorder: 'rgba(255, 208, 112, 0.48)'
  },
  hot: {
    shield: 'linear-gradient(145deg, #fff8be 0%, #ffad30 27%, #ef4b16 68%, #681409 100%)',
    border: '#fff0b0',
    glow: '0 0 8px rgba(255, 211, 100, 0.78), 0 0 17px rgba(255, 78, 20, 0.7), 0 1px 6px #000',
    strip: 'linear-gradient(180deg, #743821 0%, #351b19 100%)',
    stripBorder: 'rgba(255, 150, 83, 0.58)'
  },
  fire: {
    shield: 'linear-gradient(145deg, #fffbd0 0%, #ffd34b 18%, #ff7621 42%, #e52c0d 72%, #510b08 100%)',
    border: '#fff5c3',
    glow: '0 0 7px rgba(255, 238, 166, 0.95), 0 0 18px rgba(255, 101, 22, 0.9), 0 0 29px rgba(198, 29, 7, 0.55), 0 1px 6px #000',
    strip: 'linear-gradient(180deg, #85321f 0%, #3c1514 100%)',
    stripBorder: 'rgba(255, 177, 115, 0.72)'
  }
}

function heatFor(score: number | null): BadgeHeat {
  if (score == null || score < 20) return 'muted'
  if (score < 35) return 'dull'
  if (score < 50) return 'warm'
  if (score < 65) return 'hot'
  return 'fire'
}

function formatPercent(value: number | null): string {
  return value == null ? '—' : `${Math.round(value)}%`
}

function formatDelta(value: number | null): string {
  if (value == null) return '—'
  const rounded = Math.round(value)
  return `${rounded > 0 ? '+' : ''}${rounded}%`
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

const firePulse = keyframes`
  0%, 100% {
    filter: brightness(1);
    box-shadow: inset 0 0 0 1px rgba(20, 13, 8, 0.65), 0 0 5px rgba(255, 232, 139, 0.48), 0 0 12px rgba(255, 75, 16, 0.48), 0 1px 5px #000;
  }
  50% {
    filter: brightness(1.12);
    box-shadow: inset 0 0 0 1px rgba(20, 13, 8, 0.65), 0 0 8px rgba(255, 244, 180, 0.78), 0 0 19px rgba(255, 75, 16, 0.72), 0 1px 5px #000;
  }
`

const flameFlicker = keyframes`
  0%, 100% { transform: translateY(1px) scale(0.98) rotate(-1deg); filter: brightness(0.96); }
  50% { transform: translateY(-2px) scale(1.05) rotate(1deg); filter: brightness(1.2); }
`

const BadgeAnchor = styled.div<{ $card: boolean }>`
  position: absolute;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 6px;
  transform: ${(p) => p.$card ? 'translateY(-50%)' : 'translate(-50%, -50%)'};
  animation: ${badgeEnter} 280ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
  pointer-events: none;
  user-select: none;
  filter: drop-shadow(2px 3px 2px oklch(0 0 0 / 62%));
`

const BadgeEmblem = styled.span<{ $heat: BadgeHeat }>`
  position: relative;
  isolation: isolate;
  flex: 0 0 40px;
  width: 40px;
  height: 46px;
  display: grid;
  place-items: center;
  filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.95));
`

const ShieldFlame = styled.span<{ $heat: BadgeHeat }>`
  position: absolute;
  z-index: 0;
  top: -7px;
  left: -5px;
  width: 50px;
  height: 54px;
  opacity: ${(p) => p.$heat === 'fire' ? 1 : 0.78};
  clip-path: polygon(
    50% 0, 59% 17%, 76% 5%, 74% 25%, 97% 16%, 86% 41%,
    100% 52%, 85% 65%, 76% 86%, 50% 100%, 24% 86%, 15% 65%,
    0 52%, 14% 41%, 3% 16%, 26% 25%, 24% 5%, 41% 17%
  );
  background: ${(p) => p.$heat === 'fire'
    ? 'linear-gradient(180deg, #fff8c5 0%, #ffd23f 24%, #ff6a1a 56%, #c91e0b 100%)'
    : 'linear-gradient(180deg, #ffe69a 0%, #ff9c27 38%, #dc3211 100%)'};
  filter: drop-shadow(0 0 5px rgba(255, 106, 24, 0.9));
  animation: ${flameFlicker} 1.65s ease-in-out infinite;
`

const ScoreShield = styled.div<{ $heat: BadgeHeat }>`
  position: relative;
  z-index: 1;
  width: 36px;
  height: 42px;
  flex: 0 0 36px;
  display: grid;
  place-items: center;
  clip-path: polygon(50% 0, 88% 11%, 100% 24%, 91% 70%, 50% 100%, 9% 70%, 0 24%, 12% 11%);
  background: ${(p) => BADGE_HEAT[p.$heat].shield};
  border: 1px solid ${(p) => BADGE_HEAT[p.$heat].border};
  box-shadow: inset 0 0 0 1px rgba(20, 13, 8, 0.85), ${(p) => BADGE_HEAT[p.$heat].glow};
  filter: drop-shadow(0 0 2px ${(p) => BADGE_HEAT[p.$heat].border});
  animation: ${(p) => p.$heat === 'fire' ? `${firePulse} 2.5s ease-in-out infinite` : p.$heat === 'hot' ? `${firePulse} 3.4s ease-in-out infinite` : 'none'};
  &::before {
    content: '';
    position: absolute;
    inset: 2px;
    clip-path: polygon(50% 0, 88% 11%, 100% 24%, 91% 70%, 50% 100%, 9% 70%, 0 24%, 12% 11%);
    background: linear-gradient(155deg, rgba(255,255,255,0.42), transparent 28%, rgba(0,0,0,0.4) 78%);
    pointer-events: none;
  }
`

const ShieldInset = styled.span`
  position: absolute;
  inset: 4px;
  display: grid;
  place-items: center;
  clip-path: polygon(50% 0, 87% 12%, 96% 25%, 87% 69%, 50% 95%, 13% 69%, 4% 25%, 13% 12%);
  background: linear-gradient(155deg, rgba(39, 19, 17, 0.58), rgba(17, 13, 19, 0.88));
  box-shadow: inset 0 1px 3px rgba(255, 224, 146, 0.52);
`

const ScoreNumber = styled.span`
  position: relative;
  z-index: 2;
  color: #fff;
  font: 800 15px/1 'Kreon', Georgia, serif;
  text-shadow: 1px 2px 2px #000, 0 0 4px #000, 0 0 6px rgba(255, 230, 160, 0.28);
`

const MetricStrip = styled.div<{ $heat: BadgeHeat }>`
  position: relative;
  display: flex;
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
  min-width: 37px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 2px 5px 3px;
  & + & { border-left: 1px solid oklch(1 0 0 / 15%); }
`

const MetricLabel = styled.span`
  color: #c1c9ca;
  font: 700 8px/1 'Kreon', Georgia, serif;
  text-shadow: 1px 1px 1px #000;
`

const MetricValue = styled.span<{ $tone?: 'good' | 'bad' | 'muted' }>`
  margin-top: 2px;
  color: ${(p) => p.$tone === 'good' ? '#9ee66b' : p.$tone === 'bad' ? '#ff9b72' : '#f0d47a'};
  font: 700 11px/1 'Kreon', Georgia, serif;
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
