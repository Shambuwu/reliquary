
import { useMemo, useState } from 'react'
import styled from 'styled-components'
import type { Sts2Card, Sts2CardData, Sts2EnemiesState, Sts2HeadlessAdvisorState, Sts2WatchlistItem } from '@shared/types'
import { CombatAdvisorWatchlist } from './WatchlistPanel'
import { activateOverlayInput, releaseOverlayInput } from './interactiveInput'
import { planCombat } from './combatPlanner'
import {
  STUB_COMBAT_CARD_RULES,
  VERIFIED_COMBAT_CARD_RULES,
  VERIFIED_COMBAT_POWER_RULES
} from './combatRules'

const COLLAPSE_KEY = 'reliquary.combat-advisor.collapsed.v1'

function initialCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === 'true'
  } catch {
    return false
  }
}

/**
 * Foldable right-side combat planning panel.
 *
 * The panel only recommends effects represented by verified rule entries.
 * It never clicks cards or targets in the game. A newly-read hand causes this
 * component to render again and the pure planner to recalculate.
 */
export function CombatAdvisor({
  hand,
  drawPileCount,
  cardData,
  enemiesState,
  currentSide,
  mode,
  headlessState,
  watchlistItems,
  watchlistPending
}: {
  hand: Sts2Card[]
  drawPileCount: number
  cardData: Sts2CardData | null
  enemiesState: Sts2EnemiesState
  currentSide?: number
  mode: 'live' | 'stub'
  headlessState: Sts2HeadlessAdvisorState | null
  watchlistItems: Sts2WatchlistItem[]
  watchlistPending: boolean
}): JSX.Element {
  const [collapsed, setCollapsed] = useState(initialCollapsed)
  const isStub = mode === 'stub'
  const cardRules = isStub ? STUB_COMBAT_CARD_RULES : VERIFIED_COMBAT_CARD_RULES
  const powerRules = VERIFIED_COMBAT_POWER_RULES
  const player = enemiesState.player ?? null
  const supportedCardCount = hand.filter((card) => cardRules[card.id]?.supported).length

  const plan = useMemo(() => {
    if (!player || currentSide !== 1) return null
    return planCombat({
      hand,
      cardData,
      player,
      enemies: enemiesState.enemies,
      rules: cardRules,
      powerRules,
      drawPileCount
    })
  }, [hand, drawPileCount, cardData, player, enemiesState.enemies, currentSide, cardRules, powerRules])

  const reason = !player
    ? 'Player combat data is not available yet.'
    : currentSide !== 1
      ? 'Waiting for your turn to begin.'
      : player.energy == null
        ? 'Current energy could not be read. No sequence will be suggested.'
        : enemiesState.enemies.some((enemy) => enemy.currentHp == null)
          ? 'At least one enemy HP value is unavailable. Target planning is paused.'
          : hand.length === 0
            ? 'No cards are currently in your hand.'
            : supportedCardCount === 0
              ? isStub
                ? 'No demo card rules match this hand.'
                : 'No verified live card-effect definitions have been added yet.'
              : 'No supported card sequence can currently be played.'

  const toggleCollapsed = (): void => {
    setCollapsed((previous) => {
      const next = !previous
      try {
        window.localStorage.setItem(COLLAPSE_KEY, String(next))
      } catch {
        // Keep the in-session toggle even if local storage is unavailable.
      }
      return next
    })
  }

  return (
    <Panel
      className="interactive"
      $collapsed={collapsed}
      onMouseEnter={activateOverlayInput}
      onMouseLeave={releaseOverlayInput}
      aria-label="Combat advisor"
    >
      <Header $collapsed={collapsed}>
        {collapsed ? (
          <CollapsedButton
            type="button"
            onClick={toggleCollapsed}
            title="Expand Combat Advisor"
            aria-label="Expand Combat Advisor"
            aria-expanded={false}
          >
            CA
          </CollapsedButton>
        ) : (
          <>
            <HeaderTitle>
              <Eyebrow>COMBAT SUPPORT</Eyebrow>
              <Heading>Combat Advisor</Heading>
            </HeaderTitle>
            <HeaderMeta>
              <Mode $demo={isStub}>{isStub ? 'DEMO DATA' : 'LIVE DATA'}</Mode>
              <ToggleButton
                type="button"
                onClick={toggleCollapsed}
                title="Collapse Combat Advisor"
                aria-label="Collapse Combat Advisor"
                aria-expanded={true}
              >
                ›
              </ToggleButton>
            </HeaderMeta>
          </>
        )}
      </Header>

      {!collapsed ? (
        <Body>
          {!isStub ? (
            <EngineStatus $status={headlessState?.status ?? 'idle'}>
              <EngineStatusTop>
                <span>SPIRENET ENGINE</span>
                <EngineStatusValue>
                  {headlessState?.status === 'recommended'
                    ? 'ACTION SEQUENCE READY'
                    : headlessState?.status === 'searching'
                      ? 'SEARCHING BRANCHES'
                      : headlessState?.status === 'verified'
                        ? 'STATE VERIFIED'
                        : headlessState?.status === 'verifying'
                          ? 'REPLAYING'
                          : headlessState?.status === 'preparing'
                            ? 'PREPARING'
                            : headlessState?.status === 'unavailable'
                              ? 'NOT INSTALLED'
                              : headlessState?.status === 'rejected'
                                ? 'STATE REJECTED'
                                : headlessState?.status === 'error'
                                  ? 'ENGINE ERROR'
                                  : 'NOT VERIFIED'}
                </EngineStatusValue>
              </EngineStatusTop>
              <EngineStatusDetail>
                {headlessState?.detail ?? 'Waiting for an exact live combat replay.'}
              </EngineStatusDetail>
              {headlessState?.liveStateMatch === true ? (
                <EngineStatusDetail>
                  Matched {headlessState.comparedFields} state fields across {headlessState.replayEvents} replay events. RNG replayed from checkpoint, not directly compared.
                </EngineStatusDetail>
              ) : null}
              {headlessState?.recommendation ? (
                <>
                  <EngineStatusDetail>
                    <strong>Recommended next action:</strong> {headlessState.recommendation.label}
                  </EngineStatusDetail>
                  {headlessState.recommendation.sequence.length > 1 ? (
                    <EngineStatusDetail>
                      Sequence: {headlessState.recommendation.sequence.join(' → ')}
                    </EngineStatusDetail>
                  ) : null}
                  {headlessState.alternatives.length > 0 ? (
                    <EngineStatusDetail>
                      Alternatives: {headlessState.alternatives.map(item => item.label).join(' · ')}
                    </EngineStatusDetail>
                  ) : null}
                  <EngineStatusDetail>
                    Explored {headlessState.searchNodes} branches to depth {headlessState.searchDepth} in {headlessState.searchElapsedMs} ms. {headlessState.searchComplete ? 'Configured search budget completed.' : 'Search stopped at its configured budget.'} Recommendation quality: {headlessState.confidence ?? 'uncertain'}.
                  </EngineStatusDetail>
                </>
              ) : headlessState?.liveStateMatch === true ? (
                <EngineStatusDetail>
                  Live state was reconstructed, but no engine-backed action sequence is currently available.
                </EngineStatusDetail>
              ) : (
                <EngineStatusDetail>
                  The existing card sequence is a limited rules estimate, not a SpireNet simulation result.
                </EngineStatusDetail>
              )}
            </EngineStatus>
          ) : null}

          <StateGrid>
            <StateValue>
              <StateLabel>ENERGY</StateLabel>
              <strong>{player?.energy ?? '—'}</strong>
            </StateValue>
            <StateValue>
              <StateLabel>PLAYER HP</StateLabel>
              <strong>
                {player?.currentHp == null
                  ? '—'
                  : player.maxHp == null
                    ? String(player.currentHp)
                    : String(player.currentHp) + ' / ' + String(player.maxHp)}
              </strong>
            </StateValue>
            <StateValue>
              <StateLabel>HAND</StateLabel>
              <strong>{hand.length}</strong>
            </StateValue>
          </StateGrid>

          {plan && plan.actions.length > 0 && !headlessState?.recommendation ? (
            <>
              <SectionHeading>
                <span>LIMITED RULE-BASED ESTIMATE</span>
                <Coverage $partial={true}>
                  LIMITED MODEL
                </Coverage>
              </SectionHeading>
              {plan.actions.map((action, index) => (
                <Action key={action.cardId + '-' + index}>
                  <ActionTop>
                    <Order>{index + 1}</Order>
                    <ActionName>{action.cardName}</ActionName>
                    <Cost>{action.energyCost}E</Cost>
                  </ActionTop>
                  {action.targetName ? <Target>Target: {action.targetName}</Target> : null}
                  <Explanation>{action.explanation}</Explanation>
                </Action>
              ))}
              <Outcome>
                <OutcomeRow>
                  <span>Enemy HP damage</span>
                  <strong>{plan.damageToEnemies}</strong>
                </OutcomeRow>
                <OutcomeRow>
                  <span>Block gained</span>
                  <strong>{plan.blockGained}</strong>
                </OutcomeRow>
                <OutcomeRow>
                  <span>Incoming damage after plays</span>
                  <strong>{plan.expectedDamageToPlayer}</strong>
                </OutcomeRow>
                <OutcomeRow>
                  <span>Expected Thorns / Flame Barrier damage</span>
                  <strong>{plan.expectedRetaliationDamage}</strong>
                </OutcomeRow>
                <OutcomeRow>
                  <span>Max HP gained</span>
                  <strong>{plan.maxHpGained}</strong>
                </OutcomeRow>
                <OutcomeRow>
                  <span>Cards drawn</span>
                  <strong>{plan.cardsDrawn}</strong>
                </OutcomeRow>
                <OutcomeRow>
                  <span>Energy remaining</span>
                  <strong>{plan.energyRemaining}</strong>
                </OutcomeRow>
                {plan.killedEnemyIds.length > 0 ? (
                  <OutcomeRow>
                    <span>Enemies defeated</span>
                    <strong>{plan.killedEnemyIds.length}</strong>
                  </OutcomeRow>
                ) : null}
              </Outcome>
              {plan.coverageWarnings.length > 0 ? (
                <Warnings>
                  <WarningTitle>Model limitations</WarningTitle>
                  {plan.coverageWarnings.slice(0, 5).map((warning) => (
                    <Warning key={warning}>{warning}</Warning>
                  ))}
                  {plan.coverageWarnings.length > 5 ? (
                    <Warning>And {plan.coverageWarnings.length - 5} more limitation(s).</Warning>
                  ) : null}
                </Warnings>
              ) : null}
            </>
          ) : (
            <>
              <EmptyState>
                <EmptyTitle>{reason}</EmptyTitle>
              {isStub ? (
                <EmptyNote>
                  Stub values and example card effects are illustrative only. They are not sourced
                  from the live game.
                </EmptyNote>
              ) : (
                <EmptyNote>
                  Combat advice is rebuilt from the current hand, piles, enemy state and replay.
                  Run Intelligence below lists deck recommendations, not guaranteed combat actions.
                </EmptyNote>
              )}
            </EmptyState>
            {!isStub ? (
              <CombatAdvisorWatchlist
                items={watchlistItems}
                pending={watchlistPending}
                cardData={cardData}
              />
              ) : null}
            </>
          )}

          <Footer>
            Recommendations are estimates, not game actions. Card plays, draws, turn changes and enemy-state changes queue a fresh SpireNet replay and search.
          </Footer>
        </Body>
      ) : null}
    </Panel>
  )
}

const Panel = styled.aside<{ $collapsed: boolean }>`
  position: absolute;
  top: calc(30vh + 36px);
  right: 12px;
  z-index: 45;
  width: ${(p) => (p.$collapsed ? '42px' : '286px')};
  max-height: calc(70vh - 48px);
  overflow: hidden;
  color: #fff3dc;
  background: linear-gradient(160deg, rgba(29, 22, 43, 0.97), rgba(13, 12, 24, 0.97));
  border: 1px solid rgba(208, 174, 116, 0.42);
  border-radius: 9px;
  box-shadow: 0 8px 26px rgba(0, 0, 0, 0.36), inset 0 1px rgba(255, 255, 255, 0.06);
  pointer-events: auto;
  font-family: var(--font-body);
  transition: width 180ms ease;
`

const Header = styled.div<{ $collapsed: boolean }>`
  min-height: 44px;
  padding: ${(p) => (p.$collapsed ? '7px 5px' : '8px 10px 7px 12px')};
  display: flex;
  align-items: center;
  justify-content: ${(p) => (p.$collapsed ? 'center' : 'space-between')};
  border-bottom: ${(p) => (p.$collapsed ? 'none' : '1px solid rgba(218, 187, 131, 0.2)')};
`

const HeaderTitle = styled.div`
  min-width: 0;
`

const Eyebrow = styled.div`
  color: #c4a878;
  font-size: 8px;
  font-weight: 800;
  letter-spacing: 1.25px;
`

const Heading = styled.div`
  margin-top: 2px;
  color: #fff1d2;
  font-family: var(--font-display);
  font-size: 17px;
  line-height: 1.05;
`

const HeaderMeta = styled.div`
  display: flex;
  align-items: center;
  gap: 7px;
`

const Mode = styled.span<{ $demo: boolean }>`
  padding: 3px 5px;
  color: ${(p) => (p.$demo ? '#e5c6ff' : '#c8e3d0')};
  background: ${(p) => (p.$demo ? 'rgba(126, 73, 158, 0.22)' : 'rgba(55, 125, 83, 0.18)')};
  border: 1px solid ${(p) => (p.$demo ? 'rgba(184, 137, 220, 0.32)' : 'rgba(112, 190, 139, 0.3)')};
  border-radius: 4px;
  font-size: 7px;
  font-weight: 800;
  letter-spacing: 0.55px;
`

const ToggleButton = styled.button`
  width: 23px;
  height: 23px;
  padding: 0 0 2px 0;
  color: #ead9b9;
  background: rgba(255, 255, 255, 0.06);
  border: 1px solid rgba(218, 187, 131, 0.25);
  border-radius: 5px;
  font: 700 19px/18px var(--font-body);
  cursor: pointer;
  &:hover { background: rgba(255, 255, 255, 0.13); }
`

const CollapsedButton = styled.button`
  width: 30px;
  height: 30px;
  padding: 0;
  color: #f2d9a8;
  background: rgba(180, 123, 255, 0.12);
  border: 1px solid rgba(208, 174, 116, 0.4);
  border-radius: 6px;
  font: 800 9px var(--font-body);
  letter-spacing: 0.3px;
  cursor: pointer;
  &:hover { background: rgba(180, 123, 255, 0.22); }
`

const Body = styled.div`
  max-height: calc(70vh - 93px);
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 9px;
  scrollbar-color: rgba(190, 154, 102, 0.55) rgba(255, 255, 255, 0.05);
  scrollbar-width: thin;
`

const EngineStatus = styled.div<{ $status: Sts2HeadlessAdvisorState['status'] }>`
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 7px 8px;
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid ${(p) =>
    p.$status === 'verified'
      ? 'rgba(112, 190, 139, 0.48)'
      : p.$status === 'rejected' || p.$status === 'error'
        ? 'rgba(222, 113, 99, 0.48)'
        : 'rgba(218, 187, 131, 0.2)'};
  border-radius: 6px;
`

const EngineStatusTop = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: center;
  color: #c4a878;
  font-size: 8px;
  font-weight: 800;
  letter-spacing: 0.65px;
`

const EngineStatusValue = styled.strong`
  color: #ead9b9;
  font-size: 8px;
`

const EngineStatusDetail = styled.div`
  color: rgba(255, 243, 220, 0.76);
  font-size: 9px;
  line-height: 1.35;
`

const StateGrid = styled.div`
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
`

const StateValue = styled.div`
  min-width: 0;
  padding: 6px 7px;
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 5px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  strong { color: #fff0cf; font-size: 13px; font-variant-numeric: tabular-nums; }
`

const StateLabel = styled.span`
  color: #a99c8b;
  font-size: 7px;
  font-weight: 800;
  letter-spacing: 0.65px;
`

const SectionHeading = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: #d3bb90;
  font-size: 8px;
  font-weight: 800;
  letter-spacing: 0.8px;
`

const Coverage = styled.span<{ $partial: boolean }>`
  padding: 3px 5px;
  color: ${(p) => (p.$partial ? '#f0d7a4' : '#b8e4c4')};
  background: ${(p) => (p.$partial ? 'rgba(190, 139, 51, 0.15)' : 'rgba(67, 144, 91, 0.15)')};
  border: 1px solid ${(p) => (p.$partial ? 'rgba(190, 139, 51, 0.35)' : 'rgba(67, 144, 91, 0.3)')};
  border-radius: 4px;
  font-size: 7px;
  letter-spacing: 0.4px;
`

const Action = styled.div`
  padding: 7px 8px;
  background: rgba(255, 255, 255, 0.055);
  border: 1px solid rgba(228, 198, 145, 0.15);
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  gap: 3px;
`

const ActionTop = styled.div`
  display: flex;
  align-items: center;
  gap: 7px;
`

const Order = styled.span`
  width: 18px;
  height: 18px;
  flex: 0 0 18px;
  display: grid;
  place-items: center;
  color: #20192b;
  background: #d4b77e;
  border-radius: 50%;
  font-size: 9px;
  font-weight: 900;
`

const ActionName = styled.strong`
  min-width: 0;
  flex: 1;
  color: #fff1d5;
  font-size: 10px;
`

const Cost = styled.span`
  color: #dcc69e;
  font-size: 9px;
  font-weight: 800;
  font-variant-numeric: tabular-nums;
`

const Target = styled.div`
  padding-left: 25px;
  color: #e2ba7c;
  font-size: 8px;
  font-weight: 700;
`

const Explanation = styled.div`
  padding-left: 25px;
  color: #bfb4a6;
  font-size: 8px;
  line-height: 1.45;
`

const Outcome = styled.div`
  padding: 7px 8px;
  background: rgba(0, 0, 0, 0.16);
  border-radius: 5px;
  display: flex;
  flex-direction: column;
  gap: 4px;
`

const OutcomeRow = styled.div`
  display: flex;
  justify-content: space-between;
  gap: 8px;
  color: #b8ad9f;
  font-size: 8px;
  strong { color: #f5e5c8; font-variant-numeric: tabular-nums; }
`

const Warnings = styled.div`
  padding: 7px 8px;
  background: rgba(160, 112, 37, 0.1);
  border: 1px solid rgba(190, 139, 51, 0.18);
  border-radius: 5px;
  display: flex;
  flex-direction: column;
  gap: 4px;
`

const WarningTitle = styled.div`
  color: #e3c18a;
  font-size: 8px;
  font-weight: 800;
  letter-spacing: 0.5px;
`

const Warning = styled.div`
  color: #c8b99f;
  font-size: 8px;
  line-height: 1.4;
`

const EmptyState = styled.div`
  padding: 12px 9px;
  background: rgba(255, 255, 255, 0.04);
  border: 1px dashed rgba(218, 187, 131, 0.24);
  border-radius: 6px;
`

const EmptyTitle = styled.div`
  color: #ead8b8;
  font-size: 9px;
  font-weight: 700;
  line-height: 1.5;
`

const EmptyNote = styled.div`
  margin-top: 6px;
  color: #a99f91;
  font-size: 8px;
  line-height: 1.5;
`

const Footer = styled.div`
  padding-top: 6px;
  color: #8f867d;
  border-top: 1px solid rgba(255, 255, 255, 0.07);
  font-size: 7px;
  line-height: 1.45;
`
