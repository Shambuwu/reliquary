import { useCallback, useState } from 'react'
import { ErrorBoundary } from '../../telemetry'
import { useIpc, useSetting, useDiagnostics } from '../../hooks/useIpc'
import { DeckTracker } from './DeckTracker'
import { FreeDeckTracker } from './FreeDeckTracker'
import { AttackSummary } from './AttackSummary'
import { StatPanels } from './StatPanels'
import { ModeBadge } from './ModeBadge'
import { WatchlistPanel } from './WatchlistPanel'
import { CombatAdvisor } from './CombatAdvisor'
import { activateOverlayInput, releaseOverlayInput } from './interactiveInput'
import { sameHudBounds, type HudBounds } from './panelDocking'

/**
 * Root of the transparent StS2 overlay window (#/overlay/sts2).
 *
 * Mirrors the original's NGameStateOverlays -> RoomOverlay gating: read the
 * keyed game state, decide which overlays are visible for the current room, and
 * render them at fixed screen anchors. The whole surface is click-through; interactive
 * panels opt back into pointer events (.interactive) and enable native mouse input on hover.
 */
export function Sts2Overlay(): JSX.Element {
  const nGameState = useIpc('sts2.nGameState')
  const cardData = useIpc('sts2.cardData')
  const pileState = useIpc('sts2.pileState')
  const enemiesState = useIpc('sts2.enemiesState')
  const headlessAdvisor = useIpc('sts2.headlessAdvisor')
  const layout = useIpc('sts2.layoutState')
  const diagnostics = useDiagnostics()
  const [deckTrackerBounds, setDeckTrackerBounds] = useState<HudBounds | null>(null)
  const reportDeckTrackerBounds = useCallback((bounds: HudBounds | null): void => {
    setDeckTrackerBounds(previous => sameHudBounds(previous, bounds) ? previous : bounds)
  }, [])
  const [overlayRetryVersion, setOverlayRetryVersion] = useState(0)
  const retryOverlayPanels = (): void => setOverlayRetryVersion((value) => value + 1)

  const enableDeckTracker = useSetting('enableDeckTracker')
  const enableFreeTrackerLayout = useSetting('enableFreeTrackerLayout')
  const enableAttackSummary = useSetting('enableAttackSummary')
  const enableCombatAdvisor = useSetting('enableCombatAdvisor')

  const room = nGameState?.room ?? null
  // "Hard" obscurers always suppress every overlay (full-screen UI that genuinely
  // covers the game). isSubMenuOpen is deliberately NOT hard: the merchant's buy
  // screen registers as a submenu, so folding it in here would suppress the shop
  // stat tips (that was the shop-tip bug). It still hides the combat overlays.
  const hardObscured =
    !nGameState ||
    nGameState.capstoneScreen ||
    nGameState.isMapOpen ||
    nGameState.isTraveling ||
    nGameState.isPreviewContainerOpen ||
    nGameState.isInspectCardScreenOpen ||
    nGameState.isInspectRelicScreenOpen ||
    nGameState.isGameOver
  const subMenuOpen = nGameState?.isSubMenuOpen ?? false
  const isObscured = hardObscured || subMenuOpen
  // Run Intelligence is a persistent planning aid, so the map and map-travel
  // states must not hide it. Keep genuinely blocking screens suppressed.
  const watchlistObscured =
    !nGameState ||
    nGameState.capstoneScreen ||
    nGameState.isPreviewContainerOpen ||
    nGameState.isInspectCardScreenOpen ||
    nGameState.isInspectRelicScreenOpen ||
    nGameState.isGameOver

  const isCombat = room?.type === 'combat'

  // Card badges belong to detected card surfaces, including card-grid Smithing.
  // A submenu flag alone must not hide an otherwise readable choice surface.
  const isCardSelectionSurface =
    layout?.source === 'cardReward' || layout?.source === 'chooseACard' || layout?.source === 'grid'
  const panels =
    !layout ||
    hardObscured ||
    (subMenuOpen && layout.source !== 'merchant' && !isCardSelectionSurface)
      ? []
      : layout.panels

  const statResetKey = `${overlayRetryVersion}|${layout?.source ?? 'none'}|${(layout?.panels ?? []).map((p) =>
    `${p.header}:${p.score ?? ''}:${p.badge?.score ?? ''}:${p.badge?.smithElo ?? ''}`
  ).join('|')}`
  const watchlistResetKey = `${overlayRetryVersion}|` + [
    ...(layout?.watchlist?.items ?? []).map((item) => `${item.id}:${item.score}:${item.scoreType}`),
    ...(layout?.smithing?.items ?? []).map((item) => `${item.id}:${item.elo ?? ''}:${item.picks}`)
  ].join('|')
  const pileResetKey = `${overlayRetryVersion}|` + [
    ...(pileState?.draw ?? []).map((card) => `${card.id}:${card.upgradeLevel}`),
    ...(pileState?.hand ?? []).map((card) => `${card.id}:${card.upgradeLevel}`),
    ...(pileState?.discard ?? []).map((card) => `${card.id}:${card.upgradeLevel}`)
  ].join('|')
  const enemyResetKey = `${overlayRetryVersion}|` + (enemiesState?.enemies ?? []).map((enemy) => enemy.intents?.map((intent) => intent.type + ':' + intent.valueLabel).join(',') ?? '').join('|')
  const advisorResetKey = `${overlayRetryVersion}|` + (pileState?.hand ?? []).map((card) => card.id + ':' + card.cost + ':' + card.upgradeLevel).join('|') + '|' + JSON.stringify(enemiesState?.enemies ?? []) + '|' + JSON.stringify(enemiesState?.player ?? null)

  return (
    <div className="sts2-overlay">
      <ModeBadge mode={diagnostics?.mode ?? 'live'} />

      {/* Each panel is isolated: the overlay is click-through and frameless, so
          an unhandled render error would silently blank the whole surface with
          nothing on screen to indicate anything went wrong. */}
      {enableAttackSummary && isCombat ? (
        <ErrorBoundary name="AttackSummary" resetKey={enemyResetKey} fallback={<OverlayPanelFailure label="Attack summary" onRetry={retryOverlayPanels} />}>
          <AttackSummary
            enemies={enemiesState?.enemies ?? null}
            isCombatInProgress={enemiesState?.isCombatInProgress ?? false}
            currentSide={enemiesState?.currentSide ?? undefined}
            isObscured={!!isObscured}
          />
        </ErrorBoundary>
      ) : null}

      {enableCombatAdvisor && isCombat && !isObscured && enemiesState?.isCombatInProgress && enemiesState ? (
        <ErrorBoundary name="CombatAdvisor" resetKey={advisorResetKey} fallback={<OverlayPanelFailure label="Combat advisor" onRetry={retryOverlayPanels} />}>
          <CombatAdvisor
            hand={pileState?.hand ?? []}
            drawPileCount={pileState?.draw.length ?? 0}
            cardData={cardData}
            enemiesState={enemiesState}
            characterId={nGameState?.localPlayer?.characterId ?? null}
            currentSide={enemiesState.currentSide ?? undefined}
            mode={diagnostics?.mode ?? 'live'}
            headlessState={headlessAdvisor}
          />
        </ErrorBoundary>
      ) : null}

      {enableDeckTracker &&
      pileState &&
      !isObscured &&
      isCombat &&
      enemiesState?.isCombatInProgress ? (
        <ErrorBoundary name="DeckTracker" resetKey={pileResetKey} fallback={<OverlayPanelFailure label="Deck tracker" onRetry={retryOverlayPanels} />}>
          {enableFreeTrackerLayout ? (
            <FreeDeckTracker
              pileState={pileState}
              cardData={cardData}
              isPeekButtonVisible={!!nGameState?.isPeekButtonVisible}
              onBoundsChange={reportDeckTrackerBounds}
            />
          ) : (
            <DeckTracker
              pileState={pileState}
              cardData={cardData}
              isPeekButtonVisible={!!nGameState?.isPeekButtonVisible}
              onBoundsChange={reportDeckTrackerBounds}
            />
          )}
        </ErrorBoundary>
      ) : null}

      {layout?.watchlist && !watchlistObscured ? (
        <ErrorBoundary name="WatchlistPanel" resetKey={watchlistResetKey} fallback={<OverlayPanelFailure label="Run Intelligence" onRetry={retryOverlayPanels} />}>
          <WatchlistPanel
            items={layout.watchlist.items}
            pending={layout.watchlist.pending}
            retrying={layout.watchlist.retrying}
            smithing={layout.smithing}
            cardData={cardData}
            deckTrackerBounds={
              enableDeckTracker && isCombat && enemiesState?.isCombatInProgress && pileState && !isObscured
                ? deckTrackerBounds
                : null
            }
          />
        </ErrorBoundary>
      ) : null}

      <ErrorBoundary name="StatPanels" resetKey={statResetKey} fallback={<OverlayPanelFailure label="Choice badges" onRetry={retryOverlayPanels} />}>
        {/* The game's own tooltip rects, so a panel steps aside instead of
            covering the explanation the player hovered for. */}
        <StatPanels
          panels={panels}
          gameTips={layout?.gameTips}
          skipRecommendation={layout?.skipRecommendation}
          skipRecommendationPending={layout?.skipRecommendationPending}
          earlyRun={nGameState?.currentActIndex === 0}
          showHoverPanels={false}
          shopGold={!hardObscured && layout?.source === 'merchant' ? layout.shopGold : null}
        />
      </ErrorBoundary>
    </div>
  )
}

function OverlayPanelFailure({ label, onRetry }: { label: string; onRetry: () => void }): JSX.Element {
  return (
    <div
      className="interactive"
      role="status"
      title={`${label} hit a rendering error. It will retry when the game data changes or when Retry is pressed.`}
      onMouseEnter={activateOverlayInput}
      onMouseLeave={releaseOverlayInput}
      style={{
        position: 'absolute',
        top: 8,
        left: 12,
        zIndex: 100,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '4px 6px 4px 8px',
        color: '#ffe5ae',
        background: 'rgba(42, 22, 18, 0.94)',
        border: '1px solid rgba(226, 151, 92, 0.72)',
        borderRadius: 5,
        font: '700 9px Montserrat, sans-serif',
        pointerEvents: 'auto'
      }}
    >
      <span>{label} paused</span>
      <button
        type="button"
        onClick={onRetry}
        style={{
          padding: '3px 6px',
          color: '#2c1d12',
          background: 'linear-gradient(180deg, #f1d59a, #c99d5c)',
          border: '1px solid #f3d9a1',
          borderRadius: 4,
          font: '800 8px Montserrat, sans-serif',
          cursor: 'pointer'
        }}
      >
        Retry
      </button>
    </div>
  )
}
