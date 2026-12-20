import { useLayoutEffect, useRef, useState } from 'react'
import styled from 'styled-components'
import type { Sts2CardData, Sts2WatchlistItem } from '@shared/types'
import { getCardArtUrl } from './theme'
import { activateOverlayInput, releaseOverlayInput } from './interactiveInput'

/** Collapsible, deck-aware card recommendations with animated list reordering. */
export function WatchlistPanel({
  items,
  pending,
  cardData,
  topPx
}: {
  items: Sts2WatchlistItem[]
  pending: boolean
  cardData: Sts2CardData | null
  topPx?: number | null
}): JSX.Element | null {
  const [collapsed, setCollapsed] = useState(false)
  const [hovered, setHovered] = useState<string | null>(null)
  const rowElements = useRef(new Map<string, HTMLButtonElement>())
  const previousPositions = useRef(new Map<string, number>())
  const animationFrame = useRef<number | null>(null)
  const cleanupTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const sortedItems = [...items].sort((a, b) => {
    const scoreOrder = b.score - a.score
    if (scoreOrder !== 0) return scoreOrder
    if (a.name !== b.name) return a.name.localeCompare(b.name)
    return a.id.localeCompare(b.id)
  })
  const synergies = sortedItems.filter((item) => item.scoreType === 'synergy' && item.score > 50)
  const topCards = sortedItems.filter((item) => item.scoreType === 'support' && item.score > 0)
  const visibleItems = [...synergies, ...topCards]
  const active = visibleItems.find((item) => item.id === hovered) ?? null
  const layoutKey = visibleItems.map((item) => `${item.id}:${item.scoreType}:${item.score}`).join('|')

  // FLIP animation: retain the previous row positions, measure the new layout,
  // then animate the delta back to zero. Existing cards slide into their new
  // ranks while newly-added cards fade and rise into the list.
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

  if (!pending && visibleItems.length === 0) return null

  return (
    <Shell
      className="interactive"
      $collapsed={collapsed}
      style={{
        top: topPx == null ? undefined : `${topPx + 12}px`,
        maxHeight: topPx == null ? undefined : `calc(100vh - ${topPx + 24}px)`
      }}
      onMouseEnter={activateOverlayInput}
      onMouseLeave={() => {
        setHovered(null)
        releaseOverlayInput()
      }}
    >
      <Header>
        <Heading>
          <Overline>RUN INTELLIGENCE</Overline>
          <Title>Cards to look for</Title>
        </Heading>
        <HeaderRight>
          <Count>{pending ? '…' : visibleItems.length}</Count>
          <Toggle
            type="button"
            onClick={() => setCollapsed((value) => !value)}
            aria-label={collapsed ? 'Expand card watchlist' : 'Collapse card watchlist'}
            title={collapsed ? 'Expand' : 'Collapse'}
          >
            {collapsed ? '›' : '⌄'}
          </Toggle>
        </HeaderRight>
      </Header>
      {!collapsed ? (
        <>
          <Subhead>{pending ? 'Updating deck intelligence…' : 'Live recommendations for this run'}</Subhead>
          {synergies.length > 0 ? (
            <Category>
              <CategoryHeading>
                <CategoryTitle>CARD SYNERGIES</CategoryTitle>
                <CategoryNote>Pairs well with cards and relics you own</CategoryNote>
              </CategoryHeading>
              <List>
                {synergies.map((item, index) => (
                  <RecommendationRow
                    key={item.id}
                    item={item}
                    rank={index + 1}
                    info={cardData?.[item.id]}
                    active={hovered === item.id}
                    register={(element) => {
                      if (element) rowElements.current.set(item.id, element)
                      else rowElements.current.delete(item.id)
                    }}
                    onHover={() => setHovered(item.id)}
                    onBlur={() => setHovered(null)}
                  />
                ))}
              </List>
            </Category>
          ) : null}
          {topCards.length > 0 ? (
            <Category>
              <CategoryHeading>
                <CategoryTitle>TOP CARDS</CategoryTitle>
                <CategoryNote>Strong performers across winning runs</CategoryNote>
              </CategoryHeading>
              <List>
                {topCards.map((item, index) => (
                  <RecommendationRow
                    key={item.id}
                    item={item}
                    rank={index + 1}
                    info={cardData?.[item.id]}
                    active={hovered === item.id}
                    register={(element) => {
                      if (element) rowElements.current.set(item.id, element)
                      else rowElements.current.delete(item.id)
                    }}
                    onHover={() => setHovered(item.id)}
                    onBlur={() => setHovered(null)}
                  />
                ))}
              </List>
            </Category>
          ) : null}
          {active ? (
            <Detail>
              <DetailArt $color={cardData?.[active.id]?.color ?? 'colorless'} $id={active.id} />
              <DetailTop>
                <DetailName>{active.name}</DetailName>
                <DetailScore $synergy={active.scoreType === 'synergy'}>
                  {active.scoreType === 'synergy' ? `${active.score} SYNERGY` : `${active.score}% SUPPORT`}
                </DetailScore>
              </DetailTop>
              <Reason>{active.reason}</Reason>
              {active.contributions && active.contributions.length > 0 ? (
                <ContributionList>
                  <ContributionHeading>Owned synergy sources</ContributionHeading>
                  {active.contributions.map((contribution, index) => (
                    <ContributionRow key={`${contribution.name}-${index}`}>
                      <ContributionName>{contribution.name}</ContributionName>
                      <ContributionValue>
                        {contribution.lift == null ? '—' : `${contribution.lift.toFixed(2)}×`}
                      </ContributionValue>
                      <ContributionWin>
                        {contribution.winRate == null ? '' : `${Math.round(contribution.winRate * 100)}% WR`}
                      </ContributionWin>
                    </ContributionRow>
                  ))}
                </ContributionList>
              ) : null}
              <Footnote>
                {active.scoreType === 'synergy'
                  ? 'Synergy index: 50 is neutral, 100 is 2× baseline pick rate. Hover details are based on recorded pairwise lift.'
                  : 'Share of the nearest winning decks carrying this card.'}
              </Footnote>
            </Detail>
          ) : (
            <Hint>Hover a card to see why it is recommended</Hint>
          )}
          {visibleItems.length === 0 && pending ? (
            <Hint>Refreshing the run recommendations…</Hint>
          ) : null}
        </>
      ) : null}
    </Shell>
  )
}

function RecommendationRow({
  item,
  rank,
  info,
  active,
  register,
  onHover,
  onBlur
}: {
  item: Sts2WatchlistItem
  rank: number
  info: Sts2CardData[string] | undefined
  active: boolean
  register: (element: HTMLButtonElement | null) => void
  onHover: () => void
  onBlur: () => void
}): JSX.Element {
  return (
    <Item
      ref={register}
      type="button"
      $active={active}
      onMouseEnter={onHover}
      onFocus={onHover}
      onBlur={onBlur}
    >
      <Rank>{String(rank).padStart(2, '0')}</Rank>
      <Portrait $color={info?.color ?? 'colorless'} $id={item.id} aria-hidden="true" />
      <Name>{item.name}</Name>
      <Score $synergy={item.scoreType === 'synergy'}>
        {item.scoreType === 'synergy' ? item.score : `${item.score}%`}
      </Score>
    </Item>
  )
}

const Shell = styled.aside<{ $collapsed: boolean }>`
  position: absolute;
  top: 16%;
  left: 12px;
  right: auto;
  width: 252px;
  max-height: 46vh;
  overflow-y: auto;
  scrollbar-width: thin;
  color: var(--sts-color-cream);
  background: linear-gradient(155deg, oklch(0.20 0.025 300 / 96%), oklch(0.12 0.018 295 / 97%));
  border: 1px solid oklch(0.78 0.09 78 / 32%);
  border-radius: 11px;
  box-shadow: 7px 8px 0 oklch(0 0 0 / 38%), inset 0 1px oklch(1 0 0 / 8%);
  font-family: 'Kreon', Georgia, serif;
  transition: width 0.18s ease, max-height 0.2s ease;
  ${(p) => p.$collapsed && 'width: 210px;'}
`

const Header = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 48px;
  padding: 8px 9px 7px 12px;
  background: linear-gradient(90deg, oklch(0.34 0.07 300 / 50%), transparent);
  border-bottom: 1px solid oklch(0.78 0.09 78 / 22%);
`

const Heading = styled.div`
  min-width: 0;
`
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
const HeaderRight = styled.div`
  display: flex;
  align-items: center;
  gap: 7px;
`
const Count = styled.span`
  color: var(--sts-color-gold);
  font: 600 11px 'Cascadia Code', monospace;
`
const Toggle = styled.button`
  width: 25px;
  height: 25px;
  display: grid;
  place-items: center;
  padding: 0;
  color: #fff3d4;
  background: oklch(1 0 0 / 7%);
  border: 1px solid oklch(1 0 0 / 14%);
  border-radius: 6px;
  cursor: pointer;
  font-size: 18px;
  &:hover { background: oklch(1 0 0 / 15%); }
`
const Subhead = styled.div`
  padding: 7px 12px 8px;
  color: oklch(0.83 0.025 80);
  font: 500 9px 'Montserrat', sans-serif;
`
const Category = styled.section`
  margin: 0 7px 8px;
  padding: 7px 0 0;
  border-top: 1px solid oklch(0.78 0.09 78 / 19%);
`
const CategoryHeading = styled.div`
  padding: 0 5px 5px;
  display: flex;
  flex-direction: column;
  gap: 2px;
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
const List = styled.div`
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 25vh;
  overflow-y: auto;
  padding: 0 0 3px;
  &::-webkit-scrollbar { width: 4px; }
  &::-webkit-scrollbar-thumb { background: oklch(1 0 0 / 22%); border-radius: 4px; }
`
const Item = styled.button<{ $active: boolean }>`
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-height: 30px;
  padding: 3px 7px;
  color: #fff2d6;
  text-align: left;
  background: ${(p) => p.$active ? 'oklch(0.66 0.12 300 / 19%)' : 'oklch(1 0 0 / 3%)'};
  border: 1px solid ${(p) => p.$active ? 'oklch(0.78 0.12 300 / 48%)' : 'transparent'};
  border-radius: 5px;
  cursor: help;
  will-change: transform, opacity;
  &:hover, &:focus-visible { background: oklch(0.66 0.12 300 / 19%); outline: none; }
`
const Rank = styled.span`
  width: 16px;
  color: oklch(0.70 0.025 80);
  font: 9px 'Cascadia Code', monospace;
`
const Portrait = styled.span<{ $color: string; $id: string }>`
  flex: 0 0 23px;
  width: 23px;
  height: 23px;
  border-radius: 3px;
  background-color: #29232b;
  background-image: url(${(p) => getCardArtUrl(p.$color, p.$id)});
  background-size: cover;
  background-position: center 22%;
  border: 1px solid oklch(1 0 0 / 22%);
  box-shadow: 0 1px 3px #000;
`
const Name = styled.span`
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
`
const Score = styled.span<{ $synergy: boolean }>`
  color: ${(p) => p.$synergy ? '#ffd078' : 'var(--sts-color-green)'};
  font: 600 11px 'Cascadia Code', monospace;
`
const Detail = styled.div`
  margin: 2px 8px 8px;
  padding: 9px 10px 8px;
  background: oklch(0 0 0 / 27%);
  border: 1px solid oklch(0.78 0.09 78 / 25%);
  border-radius: 7px;
  animation: detailReveal 180ms ease-out both;
  @keyframes detailReveal {
    from { opacity: 0; transform: translateY(4px); }
    to { opacity: 1; transform: translateY(0); }
  }
`
const DetailArt = styled.div<{ $color: string; $id: string }>`
  height: 92px;
  margin: -2px -3px 8px;
  border-radius: 5px;
  background-color: #211b24;
  background-image: linear-gradient(0deg, oklch(0.10 0.02 300 / 15%), transparent), url(${(p) => getCardArtUrl(p.$color, p.$id)});
  background-size: cover;
  background-position: center 24%;
  border: 1px solid oklch(1 0 0 / 15%);
  box-shadow: inset 0 0 18px oklch(0 0 0 / 28%);
`
const DetailTop = styled.div`
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
`
const DetailName = styled.strong`
  color: #fff3d4;
  font-size: 15px;
  font-weight: 400;
`
const DetailScore = styled.span<{ $synergy: boolean }>`
  color: ${(p) => p.$synergy ? '#ffd078' : 'var(--sts-color-green)'};
  font: 700 12px 'Cascadia Code', monospace;
`
const Reason = styled.p`
  margin: 6px 0;
  color: var(--sts-color-blue);
  font-size: 12px;
  line-height: 1.35;
`
const ContributionList = styled.div`
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px solid oklch(1 0 0 / 10%);
`
const ContributionHeading = styled.div`
  margin-bottom: 2px;
  color: oklch(0.82 0.035 80);
  font: 700 8px 'Montserrat', sans-serif;
  letter-spacing: 0.1em;
  text-transform: uppercase;
`
const ContributionRow = styled.div`
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: baseline;
  gap: 7px;
  min-height: 17px;
`
const ContributionName = styled.span`
  overflow: hidden;
  color: #f0dfc0;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
`
const ContributionValue = styled.span`
  color: var(--sts-color-green);
  font: 600 10px 'Cascadia Code', monospace;
`
const ContributionWin = styled.span`
  min-width: 42px;
  color: oklch(0.72 0.025 80);
  text-align: right;
  font: 9px 'Cascadia Code', monospace;
`
const Footnote = styled.div`
  color: oklch(0.70 0.02 80);
  font: 9px/1.35 'Montserrat', sans-serif;
`
const Hint = styled.div`
  padding: 4px 12px 10px;
  color: oklch(0.70 0.02 80);
  font: 9px 'Montserrat', sans-serif;
`
