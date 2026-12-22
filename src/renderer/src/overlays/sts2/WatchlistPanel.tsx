import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import styled from 'styled-components'
import type { Sts2CardData, Sts2SmithingRecommendation, Sts2WatchlistItem } from '@shared/types'
import { getCardArtUrl } from './theme'
import { activateOverlayInput, releaseOverlayInput } from './interactiveInput'

const PANEL_HEIGHT_STORAGE_KEY = 'reliquary.run-intelligence.height.v1'
const PANEL_COLLAPSE_STORAGE_KEY = 'reliquary.run-intelligence.collapsed.v1'
const MIN_PANEL_HEIGHT = 240

function initialCollapsed(): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(PANEL_COLLAPSE_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

function defaultPanelHeight(): number {
  if (typeof window === 'undefined') return 420
  return Math.min(500, Math.max(280, Math.round(window.innerHeight * 0.46)))
}

function initialPanelHeight(): number {
  const fallback = defaultPanelHeight()
  if (typeof window === 'undefined') return fallback
  try {
    const saved = Number(window.localStorage.getItem(PANEL_HEIGHT_STORAGE_KEY))
    if (Number.isFinite(saved) && saved >= MIN_PANEL_HEIGHT) {
      return Math.min(Math.round(window.innerHeight * 0.82), Math.round(saved))
    }
  } catch {
    // Storage can be disabled; resizing still works for this session.
  }
  return fallback
}

/** Collapsible, deck-aware recommendations with persistent side-by-side previews. */
export function WatchlistPanel({
  items,
  pending,
  cardData,
  topPx,
  smithing
}: {
  items: Sts2WatchlistItem[]
  pending: boolean
  cardData: Sts2CardData | null
  topPx?: number | null
  smithing?: { items: Sts2SmithingRecommendation[]; pending: boolean; characterSpecific: boolean }
}): JSX.Element | null {
  const [collapsed, setCollapsed] = useState(initialCollapsed)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [hoveredSourceKey, setHoveredSourceKey] = useState<string | null>(null)
  const [detailTop, setDetailTop] = useState(0)
  const [panelHeight, setPanelHeight] = useState(initialPanelHeight)
  const resizeStart = useRef<{ y: number; height: number; pointerId: number } | null>(null)
  const resizeHeight = useRef(panelHeight)
  const shellRef = useRef<HTMLElement>(null)
  const rowElements = useRef(new Map<string, HTMLButtonElement>())
  const previousPositions = useRef(new Map<string, number>())
  const animationFrame = useRef<number | null>(null)
  const cleanupTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const safeItems = (Array.isArray(items) ? items : []).filter((item) =>
    !!item && typeof item.id === 'string' && typeof item.name === 'string' &&
    Number.isFinite(item.score) && Number.isFinite(item.baseScore) && Number.isFinite(item.synergyLift) &&
    Number.isFinite(item.ownedCopies) &&
    (item.coachScore == null || Number.isFinite(item.coachScore)) &&
    (item.commitmentDelta == null || Number.isFinite(item.commitmentDelta))
  )
  const smithingItems = (Array.isArray(smithing?.items) ? smithing.items : []).filter((item) =>
    !!item && typeof item.id === 'string' && typeof item.name === 'string' &&
    Number.isFinite(item.picks) && (item.elo == null || Number.isFinite(item.elo)) &&
    (item.winRate == null || Number.isFinite(item.winRate))
  )
  const sortedItems = [...safeItems].sort((a, b) => {
    const scoreOrder = b.score - a.score
    if (scoreOrder !== 0) return scoreOrder
    if (a.name !== b.name) return a.name.localeCompare(b.name)
    return a.id.localeCompare(b.id)
  })
  // Every measured, net-positive interaction belongs in synergies, regardless
  // of final card score. Owned cards can return only when another copy helps.
  const synergies = sortedItems.filter((item) => item.scoreType === 'synergy')
  const topCards = sortedItems.filter((item) => item.scoreType === 'support' && item.ownedCopies === 0)
  const visibleItems = [...synergies, ...topCards]
  const active = visibleItems.find((item) => item.id === hoveredId) ?? null
  const activeInfo = active ? cardData?.[active.id] : undefined
  const activeSource = active?.contributions?.find(
    (source) => `${source.sourceType}:${source.id}` === hoveredSourceKey
  )
  const sourceInfo =
    activeSource?.sourceType === 'card' ? cardData?.[activeSource.id] : undefined
  const layoutKey = visibleItems.map((item) => `${item.id}:${item.scoreType}:${item.score}`).join('|')

  const startResize = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    event.preventDefault()
    resizeStart.current = { y: event.clientY, height: resizeHeight.current, pointerId: event.pointerId }
    event.currentTarget.setPointerCapture(event.pointerId)
    activateOverlayInput()
  }

  const moveResize = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const start = resizeStart.current
    if (!start || start.pointerId !== event.pointerId) return
    const maxHeight = Math.max(MIN_PANEL_HEIGHT, Math.round(window.innerHeight * 0.82))
    const next = Math.max(MIN_PANEL_HEIGHT, Math.min(maxHeight, Math.round(start.height + event.clientY - start.y)))
    resizeHeight.current = next
    setPanelHeight(next)
  }

  const finishResize = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const start = resizeStart.current
    if (!start || start.pointerId !== event.pointerId) return
    const maxHeight = Math.max(MIN_PANEL_HEIGHT, Math.round(window.innerHeight * 0.82))
    const next = Math.max(MIN_PANEL_HEIGHT, Math.min(maxHeight, Math.round(start.height + event.clientY - start.y)))
    resizeHeight.current = next
    setPanelHeight(next)
    resizeStart.current = null
    try {
      window.localStorage.setItem(PANEL_HEIGHT_STORAGE_KEY, String(next))
    } catch {
      // The current resize remains active even when the preference cannot persist.
    }
    releaseOverlayInput()
  }

  const hoverItem = (id: string): void => {
    setHoveredId(id)
    setHoveredSourceKey(null)
    const row = rowElements.current.get(id)
    const shell = shellRef.current
    if (row && shell) {
      const rowRect = row.getBoundingClientRect()
      const shellRect = shell.getBoundingClientRect()
      // Keep the side preview aligned with the row, while clamping it so its
      // top never escapes the visible watchlist area.
      setDetailTop(Math.max(0, Math.min(rowRect.top - shellRect.top - 8, Math.max(0, shell.clientHeight - 190))))
    }
  }

  // FLIP animation: existing rows slide to their new ranks; new entries rise
  // and fade in. Reduced-motion preferences are respected.
  useLayoutEffect(() => {
    const nodes = rowElements.current
    const nextPositions = new Map<string, number>()
    const motions: HTMLButtonElement[] = []
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

    for (const [id, element] of nodes) {
      const nextTop = element.getBoundingClientRect().top
      const previousTop = previousPositions.current.get(id)
      nextPositions.set(id, nextTop)
      if (reduceMotion) continue

      element.style.transition = 'none'
      if (previousTop == null) {
        element.style.transform = 'translate3d(0, 7px, 0)'
        element.style.opacity = '0'
        motions.push(element)
      } else {
        const delta = previousTop - nextTop
        if (Math.abs(delta) > 1) {
          element.style.transform = `translate3d(0, ${delta}px, 0)`
          motions.push(element)
        }
      }
    }

    previousPositions.current = nextPositions
    if (!motions.length) return

    if (animationFrame.current != null) window.cancelAnimationFrame(animationFrame.current)
    if (cleanupTimer.current) clearTimeout(cleanupTimer.current)
    animationFrame.current = window.requestAnimationFrame(() => {
      animationFrame.current = null
      for (const element of motions) {
        element.style.transition =
          'transform 260ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 220ms ease'
        element.style.transform = 'translate3d(0, 0, 0)'
        element.style.opacity = '1'
      }
    })
    cleanupTimer.current = setTimeout(() => {
      for (const element of motions) {
        element.style.transition = ''
        element.style.transform = ''
        element.style.opacity = ''
      }
      cleanupTimer.current = null
    }, 320)

    return () => {
      if (animationFrame.current != null) window.cancelAnimationFrame(animationFrame.current)
      if (cleanupTimer.current) clearTimeout(cleanupTimer.current)
      animationFrame.current = null
      cleanupTimer.current = null
    }
  }, [layoutKey, collapsed])

  if (!pending && visibleItems.length === 0 && !smithing) return null

  return (
    <Stage
      className="interactive"
      style={{ top: topPx == null ? '16%' : `${topPx + 12}px` }}
      onMouseEnter={activateOverlayInput}
      onMouseLeave={() => {
        setHoveredId(null)
        setHoveredSourceKey(null)
        releaseOverlayInput()
      }}
    >
      <Shell
        ref={shellRef}
        $collapsed={collapsed}
        style={{ height: collapsed ? undefined : `${panelHeight}px` }}
      >
        <Header>
          <Heading>
            <Overline>RUN INTELLIGENCE</Overline>
            <Title>Cards to look for</Title>
          </Heading>
          <HeaderRight>
            <Count>{pending || smithing?.pending ? '…' : visibleItems.length + smithingItems.length}</Count>
            <Toggle
              type="button"
              onClick={() => {
                const next = !collapsed
                setCollapsed(next)
                try {
                  window.localStorage.setItem(PANEL_COLLAPSE_STORAGE_KEY, String(next))
                } catch {
                  // The panel remains usable for this session without storage.
                }
                setHoveredId(null)
                setHoveredSourceKey(null)
              }}
              aria-label={collapsed ? 'Expand card watchlist' : 'Collapse card watchlist'}
              title={collapsed ? 'Expand' : 'Collapse'}
            >
              <ToggleChevron
                $collapsed={collapsed}
                viewBox="0 0 18 18"
                aria-hidden="true"
              >
                <path d="M4 6.5 9 11.5 14 6.5" />
              </ToggleChevron>
            </Toggle>
          </HeaderRight>
        </Header>
        {!collapsed ? (
          <ListBody>
            <Subhead>{pending ? 'Updating deck intelligence…' : 'Live recommendations for this run'}</Subhead>
            <Category>
              <CategoryHeading>
                <CategoryTitle>MAJOR SYNERGIES THIS RUN</CategoryTitle>
                <CategoryNote>Measured positive card/relic interactions · owned cards return only when another copy helps</CategoryNote>
              </CategoryHeading>
              {synergies.length > 0 ? (
                <List>
                  {synergies.map((item, index) => (
                    <RecommendationRow
                      key={item.id}
                      item={item}
                      rank={index + 1}
                      info={cardData?.[item.id]}
                      active={hoveredId === item.id}
                      register={(element) => {
                        if (element) rowElements.current.set(item.id, element)
                        else rowElements.current.delete(item.id)
                      }}
                      onHover={() => hoverItem(item.id)}
                    />
                  ))}
                </List>
              ) : (
                <EmptyState>{pending ? 'Checking deck synergies…' : 'No net-positive measured card/relic interactions yet.'}</EmptyState>
              )}
            </Category>
            <Category>
              <CategoryHeading>
                <CategoryTitle>TOP CARDS</CategoryTitle>
                <CategoryNote>Character-card quality adjusted by pairwise lift and archetype fit</CategoryNote>
              </CategoryHeading>
              {topCards.length > 0 ? (
                <List>
                  {topCards.map((item, index) => (
                    <RecommendationRow
                      key={item.id}
                      item={item}
                      rank={index + 1}
                      info={cardData?.[item.id]}
                      active={hoveredId === item.id}
                      register={(element) => {
                        if (element) rowElements.current.set(item.id, element)
                        else rowElements.current.delete(item.id)
                      }}
                      onHover={() => hoverItem(item.id)}
                    />
                  ))}
                </List>
              ) : (
                <EmptyState>{pending ? 'Loading top cards…' : 'No card performance data available.'}</EmptyState>
              )}
            </Category>
            {smithing ? (
              <Category>
                <CategoryHeading>
                  <CategoryTitle>SMITH PRIORITY</CategoryTitle>
                  <CategoryNote>
                    {smithing.characterSpecific
                      ? 'Upgrade Elo from real Smith choices for this character.'
                      : 'Using the all-character Smith ranking until character data loads.'}
                  </CategoryNote>
                </CategoryHeading>
                {smithingItems.length > 0 ? (
                  <SmithList>
                    {smithingItems.map((item, index) => (
                      <SmithRecommendationRow key={item.id} item={item} rank={index + 1} />
                    ))}
                  </SmithList>
                ) : (
                  <EmptyState>
                    {smithing.pending
                      ? 'Loading Smith rankings…'
                      : 'No unupgraded cards in this deck have enough recorded Smith data.'}
                  </EmptyState>
                )}
              </Category>
            ) : null}
          </ListBody>
        ) : null}
        {!collapsed ? (
          <ResizeHandle
            type="button"
            aria-label="Resize Run Intelligence panel"
            title="Drag to change panel height. Your size is remembered."
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={finishResize}
            onPointerCancel={finishResize}
          >
            <ResizeGrip />
          </ResizeHandle>
        ) : null}
      </Shell>

      {!collapsed && active ? (
        <DetailRail style={{ marginTop: `${detailTop}px`, maxHeight: `${panelHeight}px` }}>
          <Detail>
            <DetailHeader>
              <DetailArt $color={activeInfo?.color ?? 'colorless'} $id={active.id} />
              <DetailIdentity>
                <DetailName>{active.name}</DetailName>
                <DetailScore $score={active.score}>
                  {active.scoreType === 'synergy' ? `${active.score} SYNERGY SCORE` : `${active.score} CARD SCORE`}
                </DetailScore>
                <ScoreBreakdown>
                  Base {active.baseScore} · Pairwise lift {active.synergyLift.toFixed(2)}×
                  {active.coachScore == null ? '' : ` · Archetype fit ${Math.round(active.coachScore)}/100`}
                  {active.commitmentDelta == null ? '' : ` · Build shift ${active.commitmentDelta > 0 ? '+' : ''}${active.commitmentDelta.toFixed(2)}`}
                  {active.winnerSupport == null ? '' : ` · Winner support ${Math.round(active.winnerSupport)}%`}
                  {active.ownedCopies > 0 ? ` · ${active.ownedCopies} already owned` : ''}
                </ScoreBreakdown>
                <Meta>
                  {[activeInfo?.type, activeInfo?.rarity, activeInfo?.cost != null ? `${activeInfo.cost} energy` : null]
                    .filter(Boolean)
                    .join(' · ') || 'Card details'}
                </Meta>
              </DetailIdentity>
            </DetailHeader>
            {activeInfo?.description ? (
              <CardDescription>{plainCardText(activeInfo.description)}</CardDescription>
            ) : (
              <MutedText>Card rules text is not available in the current catalog.</MutedText>
            )}
            {activeInfo?.upgradeDescription ? (
              <UpgradeText>Upgrade: {plainCardText(activeInfo.upgradeDescription)}</UpgradeText>
            ) : null}
            {active.contributions && active.contributions.length > 0 ? (
              <ContributionList>
                <ContributionHeading>Measured card / relic interactions</ContributionHeading>
                {active.contributions.map((source) => (
                  <ContributionButton
                    key={`${source.sourceType}:${source.id}`}
                    type="button"
                    $active={hoveredSourceKey === `${source.sourceType}:${source.id}`}
                    onMouseEnter={() => setHoveredSourceKey(`${source.sourceType}:${source.id}`)}
                    onFocus={() => setHoveredSourceKey(`${source.sourceType}:${source.id}`)}
                  >
                    <SourceName>{source.name}</SourceName>
                    <ContributionValue>{source.lift == null ? '—' : `${source.lift.toFixed(2)}×`}</ContributionValue>
                    <ContributionWin>
                      {source.winRate == null ? '' : `${Math.round(source.winRate * 100)}% WR`}
                    </ContributionWin>
                  </ContributionButton>
                ))}
              </ContributionList>
            ) : (
              <MutedText>No individual card/relic source was returned for this recommendation.</MutedText>
            )}
            <Footnote>
              Score starts from the Bayesian Codex Score, scales by the combined offer-conditioned pairwise lift, then blends 65% of that result with 35% of the pick-coach archetype score when available. CARD SYNERGIES includes every card with at least one measured positive held-card/relic pair, regardless of final score. Already-owned cards are hidden unless another copy has positive pair evidence and the combined lift remains above 1.00×.
            </Footnote>
          </Detail>

          {activeSource ? (
            <SourcePreview>
              <SourceOverline>{activeSource.sourceType === 'card' ? 'OWNED CARD' : 'OWNED RELIC'}</SourceOverline>
              {activeSource.sourceType === 'card' ? (
                <SourceArt $color={sourceInfo?.color ?? 'colorless'} $id={activeSource.id} />
              ) : null}
              <SourceNameLarge>{activeSource.name}</SourceNameLarge>
              {sourceInfo?.description ? (
                <CardDescription>{plainCardText(sourceInfo.description)}</CardDescription>
              ) : (
                <MutedText>
                  {activeSource.sourceType === 'card'
                    ? 'Card rules text is not available in the current catalog.'
                    : 'This relic contributes to the recorded synergy.'}
                </MutedText>
              )}
              {sourceInfo?.upgradeDescription ? (
                <UpgradeText>Upgrade: {plainCardText(sourceInfo.upgradeDescription)}</UpgradeText>
              ) : null}
              {activeSource.lift != null || activeSource.winRate != null ? (
                <SourceStats>
                  {activeSource.lift != null ? <span>{activeSource.lift.toFixed(2)}× pair lift</span> : null}
                  {activeSource.winRate != null ? <span>{Math.round(activeSource.winRate * 100)}% run win rate</span> : null}
                </SourceStats>
              ) : null}
            </SourcePreview>
          ) : null}
        </DetailRail>
      ) : null}
    </Stage>
  )
}


/** Compact Run Intelligence view embedded below the Combat Advisor's empty state. */
export function CombatAdvisorWatchlist({
  items,
  pending,
  cardData
}: {
  items: Sts2WatchlistItem[]
  pending: boolean
  cardData: Sts2CardData | null
}): JSX.Element | null {
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const safeItems = (Array.isArray(items) ? items : []).filter((item) =>
    !!item && typeof item.id === 'string' && typeof item.name === 'string' &&
    Number.isFinite(item.score) && Number.isFinite(item.baseScore) &&
    Number.isFinite(item.synergyLift) && Number.isFinite(item.ownedCopies)
  )
  const sortedItems = [...safeItems].sort((a, b) =>
    b.score - a.score || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  )
  const synergies = sortedItems.filter((item) => item.scoreType === 'synergy')
  const topCards = sortedItems.filter((item) => item.scoreType === 'support' && item.ownedCopies === 0)
  const visibleItems = [...synergies, ...topCards]
  const active = visibleItems.find((item) => item.id === hoveredId) ?? null
  const activeInfo = active ? cardData?.[active.id] : undefined

  if (!pending && visibleItems.length === 0) return null

  return (
    <EmbeddedPanel
      className="interactive"
      aria-label="Run Intelligence card recommendations"
      onMouseEnter={activateOverlayInput}
      onMouseLeave={() => {
        setHoveredId(null)
        releaseOverlayInput()
      }}
    >
      <EmbeddedHeader>
        <div>
          <EmbeddedOverline>RUN INTELLIGENCE</EmbeddedOverline>
          <EmbeddedTitle>Cards to look for</EmbeddedTitle>
        </div>
        <EmbeddedCount>{pending ? '…' : visibleItems.length}</EmbeddedCount>
      </EmbeddedHeader>
      <EmbeddedSubhead>{pending ? 'Updating deck intelligence…' : 'Live recommendations for this run'}</EmbeddedSubhead>
      <Category>
        <CategoryHeading>
          <CategoryTitle>MAJOR SYNERGIES THIS RUN</CategoryTitle>
          <CategoryNote>Measured positive card/relic interactions</CategoryNote>
        </CategoryHeading>
        {synergies.length > 0 ? (
          <List>
            {synergies.map((item, index) => (
              <RecommendationRow
                key={item.id} item={item} rank={index + 1} info={cardData?.[item.id]}
                active={hoveredId === item.id} register={() => undefined}
                onHover={() => setHoveredId(item.id)}
              />
            ))}
          </List>
        ) : (
          <EmptyState>{pending ? 'Checking deck synergies…' : 'No net-positive measured card/relic interactions yet.'}</EmptyState>
        )}
      </Category>
      <Category>
        <CategoryHeading>
          <CategoryTitle>TOP CARDS</CategoryTitle>
          <CategoryNote>Card quality adjusted by pairwise lift and archetype fit</CategoryNote>
        </CategoryHeading>
        {topCards.length > 0 ? (
          <List>
            {topCards.map((item, index) => (
              <RecommendationRow
                key={item.id} item={item} rank={index + 1} info={cardData?.[item.id]}
                active={hoveredId === item.id} register={() => undefined}
                onHover={() => setHoveredId(item.id)}
              />
            ))}
          </List>
        ) : (
          <EmptyState>{pending ? 'Loading top cards…' : 'No card performance data available.'}</EmptyState>
        )}
      </Category>
      {active ? (
        <EmbeddedPreview>
          <DetailHeader>
            <DetailArt $color={activeInfo?.color ?? 'colorless'} $id={active.id} />
            <DetailIdentity>
              <DetailName>{active.name}</DetailName>
              <DetailScore $score={active.score}>
                {active.scoreType === 'synergy' ? `${active.score} SYNERGY SCORE` : `${active.score} CARD SCORE`}
              </DetailScore>
              <ScoreBreakdown>
                Base {active.baseScore} · Pairwise lift {active.synergyLift.toFixed(2)}×
                {active.coachScore == null ? '' : ` · Archetype fit ${Math.round(active.coachScore)}/100`}
                {active.winnerSupport == null ? '' : ` · Winner support ${Math.round(active.winnerSupport)}%`}
              </ScoreBreakdown>
              <Meta>
                {[activeInfo?.type, activeInfo?.rarity, activeInfo?.cost != null ? `${activeInfo.cost} energy` : null]
                  .filter(Boolean).join(' · ') || 'Card details'}
              </Meta>
            </DetailIdentity>
          </DetailHeader>
          {activeInfo?.description ? (
            <CardDescription>{plainCardText(activeInfo.description)}</CardDescription>
          ) : (
            <MutedText>Card rules text is not available in the current catalog.</MutedText>
          )}
          {activeInfo?.upgradeDescription ? (
            <UpgradeText>Upgrade: {plainCardText(activeInfo.upgradeDescription)}</UpgradeText>
          ) : null}
          {active.reason ? <EmbeddedReason>{active.reason}</EmbeddedReason> : null}
          {active.contributions && active.contributions.length > 0 ? (
            <EmbeddedContributions>
              <ContributionHeading>Measured card / relic interactions</ContributionHeading>
              {active.contributions.slice(0, 4).map((source) => (
                <EmbeddedContribution key={source.sourceType + ':' + source.id}>
                  <span>{source.name}</span>
                  <strong>{source.lift == null ? '—' : source.lift.toFixed(2) + '×'}</strong>
                </EmbeddedContribution>
              ))}
            </EmbeddedContributions>
          ) : null}
        </EmbeddedPreview>
      ) : (
        <EmbeddedHint>Hover or focus a card to preview its art, rules text and measured synergies.</EmbeddedHint>
      )}
    </EmbeddedPanel>
  )
}

function SmithRecommendationRow({ item, rank }: { item: Sts2SmithingRecommendation; rank: number }): JSX.Element {
  return (
    <SmithRow title={`${item.name}: Upgrade Elo ${item.elo == null ? 'unavailable' : item.elo.toFixed(0)}`}>
      <Rank>{String(rank).padStart(2, '0')}</Rank>
      <SmithIdentity>
        <SmithName>{item.name}</SmithName>
        <SmithMeta>
          {item.picks.toLocaleString()} Smith picks · {item.winRate == null ? '—' : `${item.winRate.toFixed(1)}% upgrade WR`}
        </SmithMeta>
      </SmithIdentity>
      <SmithElo>{item.elo == null ? '—' : Math.round(item.elo).toString()}</SmithElo>
    </SmithRow>
  )
}

function scoreTone(score: number): string {
  if (score >= 90) return '#ff514f'
  if (score >= 80) return '#f08c56'
  if (score >= 65) return '#52d879'
  if (score >= 50) return '#8fcf83'
  if (score >= 35) return '#a5a4ad'
  return '#777782'
}

function plainCardText(text: string): string {
  return text.replace(/\[\/?[a-z]+\]/gi, '')
}

function RecommendationRow({
  item,
  rank,
  info,
  active,
  register,
  onHover
}: {
  item: Sts2WatchlistItem
  rank: number
  info: Sts2CardData[string] | undefined
  active: boolean
  register: (element: HTMLButtonElement | null) => void
  onHover: () => void
}): JSX.Element {
  return (
    <Item
      ref={register}
      type="button"
      $active={active}
      $score={item.score}
      $art={getCardArtUrl(info?.color ?? 'colorless', item.id)}
      onMouseEnter={onHover}
      onFocus={onHover}
    >
      <Rank>{String(rank).padStart(2, '0')}</Rank>
      <Name>{item.name}</Name>
      {item.ownedCopies > 0 ? <OwnedTag>OWNED ×{item.ownedCopies}</OwnedTag> : null}
      <Score $score={item.score}>
        {item.score}
        {item.synergyLift > 1 ? ' ↑' : item.synergyLift < 1 ? ' ↓' : ''}
      </Score>
    </Item>
  )
}

const Stage = styled.div`
  position: absolute;
  left: 12px;
  right: auto;
  z-index: 31;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  width: max-content;
  max-width: calc(100vw - 24px);
`

const Shell = styled.aside<{ $collapsed: boolean }>`
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 0 0 252px;
  width: 252px;
  max-height: 82vh;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: #9c7a43 #1c1720;
  color: var(--sts-color-cream);
  background: linear-gradient(155deg, oklch(0.20 0.025 300 / 97%), oklch(0.12 0.018 295 / 98%));
  border: 1px solid oklch(0.78 0.09 78 / 36%);
  border-radius: 11px;
  box-shadow: 7px 8px 0 oklch(0 0 0 / 38%), inset 0 1px oklch(1 0 0 / 8%);
  font-family: 'Kreon', Georgia, serif;
  transition: width 0.18s ease;
  ${(p) => p.$collapsed && 'flex-basis: 210px; width: 210px; height: auto; max-height: none; overflow: hidden;'}
  &::-webkit-scrollbar { width: 8px; background: transparent; }
  &::-webkit-scrollbar-track {
    margin: 5px 2px;
    background: linear-gradient(90deg, #17131b, #211a23);
    border: 1px solid rgba(220, 187, 124, 0.10);
    border-radius: 8px;
  }
  &::-webkit-scrollbar-thumb {
    min-height: 34px;
    background: linear-gradient(180deg, #c2a16a, #795a32 58%, #493624);
    border: 2px solid #211a23;
    border-radius: 8px;
    box-shadow: inset 0 0 0 1px rgba(255, 232, 179, 0.22);
  }
  &::-webkit-scrollbar-thumb:hover {
    background: linear-gradient(180deg, #e1c184, #a27b45 58%, #65482d);
  }
  &::-webkit-scrollbar-corner { background: transparent; }
`

const Header = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 48px;
  padding: 8px 9px 7px 12px;
  background: linear-gradient(90deg, oklch(0.34 0.07 300 / 50%), transparent);
  border-bottom: 1px solid oklch(0.78 0.09 78 / 22%);
  position: sticky;
  top: 0;
  z-index: 1;
`
const Heading = styled.div`min-width: 0;`
const Overline = styled.div`
  color: var(--brand-soft);
  font: 700 8px/1.2 'Montserrat', sans-serif;
  letter-spacing: 0.16em;
`
const Title = styled.div`
  margin-top: 3px;
  color: #fff3d4;
  font-size: 17px;
  line-height: 1.1;
  text-shadow: 1px 2px 0 #000;
`
const HeaderRight = styled.div`display: flex; align-items: center; gap: 7px;`
const Count = styled.span`
  color: var(--sts-color-gold);
  font: 600 11px 'Cascadia Code', monospace;
`
const Toggle = styled.button`
  width: 27px; height: 27px; flex: 0 0 27px;
  display: grid; place-items: center; padding: 0;
  color: #fff3d4; background: linear-gradient(155deg, #3b303e, #1d1922);
  border: 1px solid rgba(213, 177, 115, 0.36); border-radius: 7px;
  box-shadow: inset 0 1px rgba(255, 239, 202, 0.10), 0 2px 4px rgba(0,0,0,0.42);
  cursor: pointer;
  &:hover { background: linear-gradient(155deg, #564451, #27202b); border-color: rgba(232, 194, 128, 0.72); }
  &:focus-visible { outline: 1px solid #e6c27d; outline-offset: 2px; }
`
const ToggleChevron = styled.svg<{ $collapsed: boolean }>`
  display: block;
  width: 14px;
  height: 14px;
  flex: 0 0 14px;
  overflow: visible;
  transform: rotate(${(p) => p.$collapsed ? '-90deg' : '0deg'});
  transform-origin: 50% 50%;
  transition: transform 160ms ease;
  path {
    fill: none;
    stroke: #f4dfb2;
    stroke-width: 2;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
`
const ListBody = styled.div`padding-bottom: 5px; flex: 0 0 auto;`

const ResizeHandle = styled.button`
  position: sticky;
  bottom: 0;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 13px;
  width: 100%;
  min-height: 13px;
  margin-top: auto;
  padding: 0;
  background: linear-gradient(180deg, rgba(20, 17, 24, 0.72), rgba(11, 10, 14, 0.98));
  border: 0;
  border-top: 1px solid rgba(220, 187, 124, 0.18);
  border-radius: 0 0 10px 10px;
  cursor: ns-resize;
  touch-action: none;
  &:hover { background: linear-gradient(180deg, rgba(66, 49, 39, 0.88), rgba(25, 19, 23, 0.98)); }
  &:focus-visible { outline: 1px solid #e6c27d; outline-offset: -2px; }
`
const ResizeGrip = styled.span`
  width: 34px;
  height: 3px;
  border-radius: 3px;
  background: linear-gradient(90deg, transparent, #b9955d 22%, #e8cc92 50%, #b9955d 78%, transparent);
  box-shadow: 0 1px 2px #000;
`
const Subhead = styled.div`
  padding: 7px 12px 8px;
  color: oklch(0.83 0.025 80);
  font: 500 9px 'Montserrat', sans-serif;
`
const Category = styled.section`
  margin: 0 7px 8px; padding: 7px 0 0;
  border-top: 1px solid oklch(0.78 0.09 78 / 19%);
`
const CategoryHeading = styled.div`
  padding: 0 5px 5px; display: flex; flex-direction: column; gap: 2px;
`
const CategoryTitle = styled.div`
  color: #f0c96f;
  font: 700 9px/1.2 'Montserrat', sans-serif;
  letter-spacing: 0.13em;
`
const CategoryNote = styled.div`
  color: oklch(0.70 0.025 80);
  font: 400 8px/1.3 'Montserrat', sans-serif;
`
const OwnedTag = styled.span`
  flex: 0 0 auto;
  padding: 2px 4px;
  color: #b7d9c0;
  background: rgba(25, 55, 39, 0.86);
  border: 1px solid rgba(118, 195, 139, 0.35);
  border-radius: 4px;
  font: 700 7px 'Montserrat', sans-serif;
  letter-spacing: 0.04em;
`

const SmithList = styled.div`
  display: flex; flex-direction: column; gap: 3px; padding: 0 0 4px;
`
const SmithRow = styled.div`
  display: flex; align-items: center; gap: 7px; width: 100%; min-height: 36px;
  padding: 4px 7px; color: #fff2d6; text-align: left;
  background: linear-gradient(90deg, rgba(33, 47, 42, 0.9), rgba(17, 22, 23, 0.92));
  border: 1px solid rgba(145, 193, 145, 0.22);
  border-left: 2px solid #82c78b;
  border-radius: 6px;
  box-shadow: inset 0 1px rgba(255,255,255,0.06), 0 1px 3px rgba(0,0,0,0.4);
`
const SmithIdentity = styled.div`
  display: flex; flex-direction: column; flex: 1; min-width: 0; gap: 2px;
`
const SmithName = styled.span`
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: 12px; font-weight: 600; text-shadow: 0 1px 3px #000;
`
const SmithMeta = styled.span`
  color: oklch(0.72 0.025 80); font: 7px/1.2 'Montserrat', sans-serif;
  white-space: nowrap;
`
const SmithElo = styled.span`
  flex: 0 0 auto; min-width: 30px; padding: 3px 4px;
  color: #9cdda5; background: rgba(5, 12, 9, 0.78);
  border: 1px solid rgba(135, 205, 143, 0.36); border-radius: 5px;
  text-align: center; font: 700 10px 'Cascadia Code', monospace;
`
const List = styled.div`
  display: flex; flex-direction: column; gap: 2px;
  padding: 0 0 3px;
`
const EmptyState = styled.div`
  padding: 4px 7px 7px;
  color: oklch(0.67 0.02 80);
  font: 9px/1.35 'Montserrat', sans-serif;
`
const Item = styled.button<{ $active: boolean; $score: number; $art: string }>`
  position: relative;
  isolation: isolate;
  display: flex; align-items: center; gap: 8px; width: 100%; min-height: 34px;
  padding: 4px 7px; color: #fff2d6; text-align: left;
  background-color: #211a24;
  background-image:
    linear-gradient(90deg, rgba(13, 12, 17, 0.36) 0%, rgba(16, 14, 19, 0.67) 44%, rgba(15, 13, 18, 0.92) 100%),
    url(${(p) => p.$art});
  background-size: cover;
  background-position: center 28%;
  border: 1px solid ${(p) => p.$active ? 'rgba(230, 194, 125, 0.82)' : 'rgba(220, 200, 166, 0.16)'};
  border-left: 2px solid ${(p) => scoreTone(p.$score)};
  border-radius: 6px;
  box-shadow: inset 0 1px rgba(255,255,255,0.07), 0 1px 3px rgba(0,0,0,0.4);
  cursor: help; will-change: transform, opacity;
  &:hover, &:focus-visible {
    background-image:
      linear-gradient(90deg, rgba(13, 12, 17, 0.22) 0%, rgba(16, 14, 19, 0.58) 44%, rgba(15, 13, 18, 0.88) 100%),
      url(${(p) => p.$art});
    outline: none;
    border-color: rgba(230, 194, 125, 0.62);
  }
`
const Rank = styled.span`flex: 0 0 17px; color: rgba(244, 224, 185, 0.78); font: 9px 'Cascadia Code', monospace; text-shadow: 0 1px 3px #000;`
const Name = styled.span`
  flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: 13px; font-weight: 600;
  text-shadow: 0 1px 3px #000, 0 1px 6px rgba(0,0,0,0.95);
`
const ScoreBreakdown = styled.div`
  color: oklch(0.73 0.025 80);
  font: 8px/1.35 'Montserrat', sans-serif;
`
const Score = styled.span<{ $score: number }>`
  flex: 0 0 auto;
  min-width: 28px;
  padding: 3px 5px;
  color: ${(p) => scoreTone(p.$score)};
  background: rgba(8, 8, 12, 0.80);
  border: 1px solid ${(p) => scoreTone(p.$score)}66;
  border-radius: 5px;
  text-align: center;
  font: 700 11px 'Cascadia Code', monospace;
  text-shadow: 0 1px 2px #000;
`

const DetailRail = styled.div`
  display: flex;
  align-items: flex-start;
  gap: 10px;
  max-height: 68vh;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: #9c7a43 #1c1720;
  &::-webkit-scrollbar { width: 8px; background: transparent; }
  &::-webkit-scrollbar-track { margin: 5px 2px; background: #1c1720; border-radius: 8px; }
  &::-webkit-scrollbar-thumb {
    background: linear-gradient(180deg, #c2a16a, #795a32 58%, #493624);
    border: 2px solid #211a23;
    border-radius: 8px;
  }
  &::-webkit-scrollbar-thumb:hover {
    background: linear-gradient(180deg, #e1c184, #a27b45 58%, #65482d);
  }
  animation: detailSlide 180ms ease-out both;
  @keyframes detailSlide {
    from { opacity: 0; transform: translateX(-6px); }
    to { opacity: 1; transform: translateX(0); }
  }
`
const Detail = styled.aside`
  flex: 0 0 280px;
  width: 280px;
  padding: 10px;
  color: #fff2d6;
  background: linear-gradient(155deg, oklch(0.20 0.025 300 / 98%), oklch(0.11 0.018 295 / 99%));
  border: 1px solid oklch(0.78 0.09 78 / 42%);
  border-radius: 10px;
  box-shadow: 7px 8px 0 oklch(0 0 0 / 38%), inset 0 1px oklch(1 0 0 / 8%);
`
const DetailHeader = styled.div`display: flex; align-items: flex-start; gap: 9px; margin-bottom: 9px;`
const DetailArt = styled.div<{ $color: string; $id: string }>`
  flex: 0 0 76px; width: 76px; height: 105px; border-radius: 5px;
  background-color: #211b24;
  background-image: url(${(p) => getCardArtUrl(p.$color, p.$id)});
  background-size: cover; background-position: center 24%;
  border: 1px solid oklch(1 0 0 / 15%);
  box-shadow: 0 2px 7px #000;
`
const DetailIdentity = styled.div`min-width: 0; display: flex; flex-direction: column; gap: 5px; padding-top: 4px;`
const DetailName = styled.strong`
  color: #fff3d4; font-size: 16px; line-height: 1.15; font-weight: 400;
`
const DetailScore = styled.span<{ $score: number }>`
  color: ${(p) => scoreTone(p.$score)};
  font: 700 10px 'Cascadia Code', monospace;
`
const Meta = styled.span`color: oklch(0.73 0.025 80); font: 8px/1.4 'Montserrat', sans-serif;`
const CardDescription = styled.div`
  color: #f4e7ca; font: 11px/1.45 'Kreon', Georgia, serif;
  white-space: pre-wrap; overflow-wrap: anywhere;
`
const UpgradeText = styled.div`
  margin-top: 7px; padding-top: 6px; border-top: 1px solid oklch(1 0 0 / 10%);
  color: #9ee6a6; font: 10px/1.4 'Kreon', Georgia, serif;
`
const MutedText = styled.div`
  color: oklch(0.68 0.02 80); font: 9px/1.4 'Montserrat', sans-serif;
`
const ContributionList = styled.div`
  display: flex; flex-direction: column; gap: 3px; margin-top: 10px; padding-top: 8px;
  border-top: 1px solid oklch(1 0 0 / 12%);
`
const ContributionHeading = styled.div`
  margin-bottom: 2px; color: oklch(0.82 0.035 80);
  font: 700 8px 'Montserrat', sans-serif; letter-spacing: 0.1em; text-transform: uppercase;
`
const ContributionButton = styled.button<{ $active: boolean }>`
  display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: baseline;
  gap: 7px; min-height: 23px; padding: 3px 6px; border-radius: 4px;
  color: #f0dfc0; text-align: left; cursor: help;
  background: ${(p) => p.$active ? 'oklch(0.66 0.12 300 / 20%)' : 'oklch(1 0 0 / 3%)'};
  border: 1px solid ${(p) => p.$active ? 'oklch(0.78 0.12 300 / 42%)' : 'transparent'};
  &:hover, &:focus-visible { background: oklch(0.66 0.12 300 / 20%); outline: none; }
`
const SourceName = styled.span`overflow: hidden; font-size: 10px; text-overflow: ellipsis; white-space: nowrap;`
const ContributionValue = styled.span`color: var(--sts-color-green); font: 600 9px 'Cascadia Code', monospace;`
const ContributionWin = styled.span`
  min-width: 40px; color: oklch(0.72 0.025 80); text-align: right;
  font: 8px 'Cascadia Code', monospace;
`
const Footnote = styled.div`
  margin-top: 9px; color: oklch(0.62 0.02 80); font: 8px/1.35 'Montserrat', sans-serif;
`
const SourcePreview = styled.aside`
  flex: 0 0 236px;
  width: 236px;
  padding: 10px;
  color: #fff2d6;
  background: linear-gradient(155deg, oklch(0.18 0.025 300 / 98%), oklch(0.10 0.018 295 / 99%));
  border: 1px solid oklch(0.78 0.09 78 / 32%);
  border-radius: 10px; box-shadow: 7px 8px 0 oklch(0 0 0 / 38%);
  animation: sourceReveal 160ms ease-out both;
  @keyframes sourceReveal {
    from { opacity: 0; transform: translateX(-4px); }
    to { opacity: 1; transform: translateX(0); }
  }
`
const SourceOverline = styled.div`
  margin-bottom: 7px; color: var(--brand-soft);
  font: 700 8px 'Montserrat', sans-serif; letter-spacing: 0.14em;
`
const SourceArt = styled.div<{ $color: string; $id: string }>`
  width: 100%; height: 130px; margin-bottom: 8px; border-radius: 5px;
  background-color: #211b24;
  background-image: url(${(p) => getCardArtUrl(p.$color, p.$id)});
  background-size: cover; background-position: center 22%;
  border: 1px solid oklch(1 0 0 / 15%);
`
const SourceNameLarge = styled.div`
  margin-bottom: 8px; color: #fff3d4; font-size: 15px; line-height: 1.2;
`
const SourceStats = styled.div`
  display: flex; flex-direction: column; gap: 4px; margin-top: 9px; padding-top: 7px;
  border-top: 1px solid oklch(1 0 0 / 10%);
  color: var(--sts-color-green); font: 9px 'Cascadia Code', monospace;
`



const EmbeddedPanel = styled.section`
  display: flex; flex-direction: column; gap: 5px; width: 100%; padding: 8px 5px 7px;
  color: #fff2d6;
  background: linear-gradient(155deg, oklch(0.18 0.025 300 / 96%), oklch(0.10 0.018 295 / 98%));
  border: 1px solid oklch(0.78 0.09 78 / 30%); border-radius: 7px;
  box-shadow: inset 0 1px oklch(1 0 0 / 6%);
`
const EmbeddedHeader = styled.div`
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 0 4px 5px; border-bottom: 1px solid oklch(0.78 0.09 78 / 20%);
`
const EmbeddedOverline = styled.div`
  color: var(--brand-soft); font: 700 7px/1.2 'Montserrat', sans-serif; letter-spacing: 0.14em;
`
const EmbeddedTitle = styled.div`
  margin-top: 2px; color: #fff3d4; font: 400 14px/1.1 'Kreon', Georgia, serif;
`
const EmbeddedCount = styled.span`
  color: var(--sts-color-gold); font: 700 10px 'Cascadia Code', monospace;
`
const EmbeddedSubhead = styled.div`
  padding: 2px 4px 4px; color: oklch(0.78 0.025 80); font: 500 8px 'Montserrat', sans-serif;
`
const EmbeddedPreview = styled.div`
  width: 100%; padding: 8px;
  background: linear-gradient(155deg, oklch(0.16 0.025 300 / 96%), oklch(0.09 0.018 295 / 98%));
  border: 1px solid oklch(0.78 0.09 78 / 30%); border-radius: 6px;
  box-shadow: inset 0 1px oklch(1 0 0 / 5%);
`
const EmbeddedReason = styled.div`
  margin-top: 7px; color: oklch(0.72 0.025 80); font: 8px/1.4 'Montserrat', sans-serif;
`
const EmbeddedContributions = styled.div`
  display: flex; flex-direction: column; gap: 3px; margin-top: 8px; padding-top: 7px;
  border-top: 1px solid oklch(1 0 0 / 10%);
`
const EmbeddedContribution = styled.div`
  display: flex; align-items: baseline; justify-content: space-between; gap: 8px;
  color: #f0dfc0; font: 8px/1.35 'Montserrat', sans-serif;
  strong { color: var(--sts-color-green); font: 600 8px 'Cascadia Code', monospace; }
`
const EmbeddedHint = styled.div`
  padding: 2px 5px 1px; color: oklch(0.65 0.02 80); font: 7px/1.35 'Montserrat', sans-serif;
`
