import { useState } from 'react'
import { ErrorBoundary } from '../../telemetry'
import { useIpc, useSetting, useDiagnostics } from '../../hooks/useIpc'
import { DeckTracker } from './DeckTracker'
import { FreeDeckTracker } from './FreeDeckTracker'
import { AttackSummary } from './AttackSummary'
import { StatPanels } from './StatPanels'
import { ModeBadge } from './ModeBadge'
import { WatchlistPanel } from './WatchlistPanel'

/**
 * Root of the transparent StS2 overlay window (#/overlay/sts2).
 *
 * Mirrors the original's NGameStateOverlays -> RoomOverlay gating: read the
 * keyed game state, decide which overlays are visible for the current room, and
 * render them at fixed screen anchors. The whole surface is click-through; only
 * the DeckTracker opts back into pointer events (.interactive).
 */
export function Sts2Overlay(): JSX.Element {
  const nGameState = useIpc('sts2.nGameState')
  const cardData = useIpc('sts2.cardData')
  const pileState = useIpc('sts2.pileState')
  const enemiesState = useIpc('sts2.enemiesState')
  const layout = useIpc('sts2.layoutState')
  const diagnostics = useDiagnostics()
  const [deckTrackerBottom, setDeckTrackerBottom] = useState<number | null>(null)

  const enableDeckTracker = useSetting('enableDeckTracker')
  const enableFreeTrackerLayout = useSetting('enableFreeTrackerLayout')
  const enableAttackSummary = useSetting('enableAttackSummary')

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
  const isHidden = !room || isObscured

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

  const statResetKey = `${layout?.source ?? 'none'}|${(layout?.panels ?? []).map((p) =>
    `${p.header}:${p.score ?? ''}:${p.badge?.score ?? ''}:${p.badge?.smithElo ?? ''}`
  ).join('|')}`
  const watchlistResetKey = [
    ...(layout?.watchlist?.items ?? []).map((item) => `${item.id}:${item.score}:${item.scoreType}`),
    ...(layout?.smithing?.items ?? []).map((item) => `${item.id}:${item.elo ?? ''}:${item.picks}`)
  ].join('|')
  const pileResetKey = [
    ...(pileState?.draw ?? []).map((card) => `${card.id}:${card.upgradeLevel}`),
    ...(pileState?.hand ?? []).map((card) => `${card.id}:${card.upgradeLevel}`),
    ...(pileState?.discard ?? []).map((card) => `${card.id}:${card.upgradeLevel}`)
  ].join('|')
  const enemyResetKey = (enemiesState?.enemies ?? []).map((enemy) => enemy.intents?.join(',') ?? '').join('|')

  return (
    <div className="sts2-overlay">
      <ModeBadge mode={diagnostics?.mode ?? 'live'} />

      {/* Each panel is isolated: the overlay is click-through and frameless, so
          an unhandled render error would silently blank the whole surface with
          nothing on screen to indicate anything went wrong. */}
      {enableAttackSummary && isCombat ? (
        <ErrorBoundary name="AttackSummary" resetKey={enemyResetKey} fallback={<OverlayPanelFailure label="Attack summary" />}>
          <AttackSummary
            enemies={enemiesState?.enemies ?? null}
            isCombatInProgress={enemiesState?.isCombatInProgress ?? false}
            currentSide={enemiesState?.currentSide}
            isObscured={!!isObscured}
          />
        </ErrorBoundary>
      ) : null}

      {enableDeckTracker &&
      pileState &&
      !isObscured &&
      isCombat &&
      enemiesState?.isCombatInProgress ? (
        <ErrorBoundary name="DeckTracker" resetKey={pileResetKey} fallback={<OverlayPanelFailure label="Deck tracker" />}>
          {enableFreeTrackerLayout ? (
            <FreeDeckTracker
              pileState={pileState}
              cardData={cardData}
              isPeekButtonVisible={!!nGameState?.isPeekButtonVisible}
            />
          ) : (
            <DeckTracker
              pileState={pileState}
              cardData={cardData}
              isPeekButtonVisible={!!nGameState?.isPeekButtonVisible}
              onBoundsChange={setDeckTrackerBottom}
            />
          )}
        </ErrorBoundary>
      ) : null}

      {layout?.watchlist && !!room && !hardObscured ? (
        <ErrorBoundary name="WatchlistPanel" resetKey={watchlistResetKey} fallback={<OverlayPanelFailure label="Run Intelligence" />}>
          <WatchlistPanel
            items={layout.watchlist.items}
            pending={layout.watchlist.pending}
            smithing={layout.smithing}
            cardData={cardData}
            topPx={
              enableDeckTracker && isCombat && enemiesState?.isCombatInProgress && pileState && !isObscured
                ? deckTrackerBottom
                : null
            }
          />
        </ErrorBoundary>
      ) : null}

      <ErrorBoundary name="StatPanels" resetKey={statResetKey} fallback={<OverlayPanelFailure label="Choice badges" />}>
        {/* The game's own tooltip rects, so a panel steps aside instead of
            covering the explanation the player hovered for. */}
        <StatPanels
          panels={panels}
          gameTips={layout?.gameTips}
          showHoverPanels={false}
          shopGold={!hardObscured && layout?.source === 'merchant' ? layout.shopGold : null}
        />
      </ErrorBoundary>
    </div>
  )
}

function OverlayPanelFailure({ label }: { label: string }): JSX.Element {
  return (
    <div
      role="status"
      title={`${label} hit a rendering error. It will retry when the game data changes.`}
      style={{
        position: 'absolute',
        top: 8,
        left: 12,
        zIndex: 100,
        padding: '4px 7px',
        color: '#ffe5ae',
        background: 'rgba(42, 22, 18, 0.92)',
        border: '1px solid rgba(226, 151, 92, 0.65)',
        borderRadius: 5,
        font: '700 9px Montserrat, sans-serif',
        pointerEvents: 'none'
      }}
    >
      {label} paused
    </div>
  )
}
