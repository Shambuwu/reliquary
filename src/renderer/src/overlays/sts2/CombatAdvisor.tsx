
import { useMemo, useState } from 'react'
import styled, { keyframes } from 'styled-components'
import { createPortal } from 'react-dom'
import type { Sts2Card, Sts2CardData, Sts2CombatAdvisorStep, Sts2EnemiesState, Sts2HeadlessAdvisorState, Sts2MultiplayerComparison } from '@shared/types'
import { getCardArtUrl } from './theme'
import { isRegentCharacter, observedStarBalance } from '@shared/starBalance'
import { isDefectCharacter } from '@shared/defectOrbQueue'
import { isFoolCharacter } from '@shared/foolArrowSlots'
import { useHudPanel, PanelCorner } from './PanelChrome'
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
  characterId,
  currentSide,
  mode,
  headlessState
}: {
  hand: Sts2Card[]
  drawPileCount: number
  cardData: Sts2CardData | null
  enemiesState: Sts2EnemiesState
  characterId: string | null
  currentSide?: number
  mode: 'live' | 'stub'
  headlessState: Sts2HeadlessAdvisorState | null
}): JSX.Element {
  const [collapsed, setCollapsed] = useState(initialCollapsed)
  const defaultTop = Math.round(window.innerHeight * 0.2) + 164
  const panel = useHudPanel('sts2.combatAdvisor.placement', {
    defaults: { ax: 'right', dx: 1200 / window.innerWidth, dy: defaultTop * 100 / window.innerHeight,
      w: 286, h: Math.max(180, window.innerHeight - defaultTop - 12) },
    minW: 264, minH: 160
  }, collapsed ? [42, 48] : undefined, undefined, true)
  const isStub = mode === 'stub'
  const cardRules = isStub ? STUB_COMBAT_CARD_RULES : VERIFIED_COMBAT_CARD_RULES
  const powerRules = VERIFIED_COMBAT_POWER_RULES
  const player = enemiesState.player ?? null
  const showStars = !isStub && isRegentCharacter(characterId)
  const liveStars = showStars ? observedStarBalance(player?.stars) : null
  // The main planner already rejects stale replay/state revisions. Do not
  // attach a star preview to an unverified root or an explicitly different
  // policy character, and the sequence checks its starting balance again.
  const previewStars = headlessState?.status === 'recommended' && headlessState.liveStateMatch === true &&
    (headlessState.policyCharacter == null || isRegentCharacter(headlessState.policyCharacter))
    ? liveStars : null
  const supportedCardCount = hand.filter((card) => cardRules[card.id]?.supported).length

  const plan = useMemo(() => {
    if (!isStub || !player || currentSide !== 1) return null
    return planCombat({
      hand,
      cardData,
      player,
      enemies: enemiesState.enemies,
      rules: cardRules,
      powerRules,
      drawPileCount
    })
  }, [isStub, hand, drawPileCount, cardData, player, enemiesState.enemies, currentSide, cardRules, powerRules])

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
      data-hud-panel=""
      style={collapsed || panel.placement.resized ? panel.style : {
        ...panel.style, height: 'auto', maxHeight: panel.height
      }}
      onMouseEnter={panel.onEnter}
      onMouseLeave={panel.onLeave}
      aria-label="Combat advisor"
    >
      <Header $collapsed={collapsed} {...(collapsed ? {} : panel.grip)}>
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
                onPointerDown={event => event.stopPropagation()}
                onDoubleClick={event => event.stopPropagation()}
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
          {!isStub && player?.osty?.status === 'unobserved' ? (
            <EngineStatusDetail>Osty state inferred from replay; not independently verified.</EngineStatusDetail>
          ) : null}
          <StateGrid $showStars={showStars}>
            <StateValue>
              <StateLabel>ENERGY</StateLabel>
              <strong>{player?.energy ?? '—'}</strong>
            </StateValue>
            {showStars && <StateValue aria-label="Live star balance">
              <StateLabel>STARS</StateLabel>
              <strong>{liveStars ?? '—'}</strong>
            </StateValue>}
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
          {!isStub && isDefectCharacter(characterId) && player?.orbQueue?.status !== 'observed' && (
            <Warnings>
              <Warning>{player?.orbQueue?.status === 'incomplete'
                ? 'Orb queue read incomplete · waiting for a stable snapshot'
                : 'Orb queue not independently observed · replay only'}</Warning>
            </Warnings>
          )}

          {!isStub && isFoolCharacter(characterId) && (
            <Warnings>
              <Warning>{player?.arrows?.status === 'observed'
                ? 'Arrow slots observed · melodies and impale counters still replay only'
                : player?.arrows?.status === 'incomplete'
                  ? 'Arrow slots incomplete · waiting for a stable snapshot'
                  : 'Arrow slots not independently observed · replay only'}</Warning>
            </Warnings>
          )}

          {headlessState?.multiplayerComparison ? (
            <MultiplayerOptions comparison={headlessState.multiplayerComparison} cardData={cardData}/>
          ) : headlessState?.recommendation ? (
            <RecommendedSequence
              key={headlessState.replayEvents}
              recommendation={headlessState.recommendation}
              alternatives={headlessState.alternatives}
              cardData={cardData}
              note={headlessState.turnNote}
              advancedFrom={headlessState.advancedFrom}
              currentStars={previewStars}
            />
          ) : isStub && plan && plan.actions.length > 0 ? (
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
                <OutcomeRow><span>Enemy HP damage</span><strong>{plan.damageToEnemies}</strong></OutcomeRow>
                <OutcomeRow><span>Block gained</span><strong>{plan.blockGained}</strong></OutcomeRow>
                <OutcomeRow><span>Incoming damage after plays</span><strong>{plan.expectedDamageToPlayer}</strong></OutcomeRow>
                <OutcomeRow><span>Expected Thorns / Flame Barrier damage</span><strong>{plan.expectedRetaliationDamage}</strong></OutcomeRow>
                <OutcomeRow><span>Max HP gained</span><strong>{plan.maxHpGained}</strong></OutcomeRow>
                <OutcomeRow><span>Cards drawn</span><strong>{plan.cardsDrawn}</strong></OutcomeRow>
                <OutcomeRow><span>Energy remaining</span><strong>{plan.energyRemaining}</strong></OutcomeRow>
                {plan.killedEnemyIds.length > 0 ? (
                  <OutcomeRow><span>Enemies defeated</span><strong>{plan.killedEnemyIds.length}</strong></OutcomeRow>
                ) : null}
              </Outcome>
              {plan.coverageWarnings.length > 0 ? (
                <Warnings>
                  <WarningTitle>Model limitations</WarningTitle>
                  {plan.coverageWarnings.slice(0, 5).map((warning) => <Warning key={warning}>{warning}</Warning>)}
                  {plan.coverageWarnings.length > 5 ? <Warning>And {plan.coverageWarnings.length - 5} more limitation(s).</Warning> : null}
                </Warnings>
              ) : null}
            </>
          ) : isStub ? (
            <EmptyState><EmptyTitle>{reason}</EmptyTitle>
              <EmptyNote>Demo values are illustrative.</EmptyNote>
            </EmptyState>
          ) : null}
          {!isStub ? (
            <Disclosure open={['error', 'unavailable', 'rejected'].includes(headlessState?.status ?? '')}>
              <summary>{headlessState?.recommendation || headlessState?.multiplayerComparison ? 'Engine details' :
                headlessState?.detail === 'Drawing cards…' ? 'Drawing cards…' :
                headlessState?.diagnosticKind === 'replay-retrying' ? 'Retrying replay read' :
                headlessState?.diagnosticKind === 'state-mismatch' ? 'Replay mismatch' :
                headlessState?.diagnosticKind === 'host-repair' ? 'Repair SpireNet' :
                headlessState?.diagnosticKind === 'multiplayer' ? 'Multiplayer unsupported' :
                headlessState?.status === 'rejected' ? 'Advice paused' :
                headlessState?.status === 'idle' ? 'Waiting for combat' :
                headlessState?.status === 'unavailable' ? 'Engine unavailable' :
                headlessState?.status === 'error' ? 'Engine error' : 'Checking turn…'}</summary>
              <EngineStatus $status={headlessState?.status ?? 'idle'} role="status">
              <EngineStatusTop>
                <span>SPIRENET ENGINE</span>
                <EngineStatusValue>
                  {headlessState?.diagnosticKind === 'replay-retrying' ? 'RETRYING READ' :
                    headlessState?.diagnosticKind === 'state-mismatch' ? 'STATE MISMATCH' :
                    headlessState?.diagnosticKind === 'host-repair' ? 'REPAIR NEEDED' :
                    headlessState?.multiplayerComparison ? 'CO-OP LOCAL EFFECTS' :
                  headlessState?.status === 'recommended'
                    ? headlessState.confidence === 'policy' ? 'POLICY READY' : 'ONLY LEGAL MOVE'
                    : headlessState?.status === 'inferring'
                      ? 'RUNNING PRETRAINED POLICY'
                      : headlessState?.status === 'searching'
                        ? 'EVALUATING POLICY OUTPUT'
                        : headlessState?.status === 'verified'
                          ? 'STATE VERIFIED'
                          : headlessState?.status === 'verifying'
                            ? 'REPLAYING'
                            : headlessState?.status === 'preparing'
                              ? 'PREPARING'
                              : headlessState?.status === 'unavailable'
                                ? 'UNAVAILABLE'
                                : headlessState?.status === 'rejected'
                                  ? 'STATE REJECTED'
                                  : headlessState?.status === 'error'
                                    ? 'POLICY ERROR'
                                    : 'NOT VERIFIED'}
                </EngineStatusValue>
              </EngineStatusTop>
              <EngineStatusDetail>
                {headlessState?.detail ?? 'Waiting for an exact live combat replay.'}
              </EngineStatusDetail>
              {headlessState && ['rejected', 'error', 'unavailable'].includes(headlessState.status) ? (
                <EngineStatusDetail>
                  {headlessState.gameVersion && /^v?\d+(?:\.\d+){1,3}$/.test(headlessState.gameVersion)
                    ? 'Game ' + headlessState.gameVersion + ' · ' : ''}
                  {Number.isSafeInteger(headlessState.replayEvents) && headlessState.replayEvents >= 0
                    ? headlessState.replayEvents + (headlessState.replayEvents === 1 ? ' replay event' : ' replay events')
                    : 'Replay event count unavailable'}
                </EngineStatusDetail>
              ) : null}
              {headlessState?.liveStateMatch === true ? (
                <EngineStatusDetail>
                  Matched {headlessState.comparedFields} state fields across {headlessState.replayEvents} replay events. RNG replayed from checkpoint, not directly compared.
                </EngineStatusDetail>
              ) : null}
              {headlessState?.policyModelFile ? (
                <EngineStatusDetail>
                  Checkpoint: {headlessState.policyModelFile}
                  {headlessState.policyInferenceMs != null ? ' · ' + headlessState.policyInferenceMs.toFixed(1) + ' ms inference' : ''}
                </EngineStatusDetail>
              ) : null}
              {headlessState?.policyWinProbability != null || headlessState?.policyValue != null ? (
                <EngineStatusDetail>
                  {headlessState.policyWinProbability != null ? 'Predicted P(win): ' + (headlessState.policyWinProbability * 100).toFixed(1) + '%' : ''}
                  {headlessState.policyValue != null ? (headlessState.policyWinProbability != null ? ' · ' : '') + 'Policy value: ' + headlessState.policyValue.toFixed(3) : ''}
                  {headlessState.policyEntropy != null ? ' · Entropy: ' + headlessState.policyEntropy.toFixed(3) : ''}
                </EngineStatusDetail>
              ) : headlessState?.liveStateMatch === true && !headlessState.recommendation ? (
                <EngineStatusDetail>
                  Live state was reconstructed, but no pretrained policy suggestion is currently available.
                </EngineStatusDetail>
              ) : null}
              </EngineStatus>
            </Disclosure>
          ) : null}

        </Body>
      ) : null}
      {!collapsed && <PanelCorner panel={panel} label="Combat Advisor" />}
    </Panel>
  )
}


type Recommendation = NonNullable<Sts2HeadlessAdvisorState['recommendation']>
type SequenceAlternative = Sts2HeadlessAdvisorState['alternatives'][number]

interface SequenceStepView {
  key: string
  action: Sts2CombatAdvisorStep
  name: string
  upgrade: number
  info: Sts2CardData[string] | undefined
  art: string | null
  tag: string
  target: string | null
  selection: string | null
  stars: { before: number; after: number } | null
}

function humanizeId(id: string | null | undefined): string {
  return (id ?? '').replace(/[_-]+/g, ' ').toLowerCase().replace(/\b\w/g, value => value.toUpperCase()).trim()
}
function actionTag(step: Sts2CombatAdvisorStep): string {
  switch (step.kind) {
    case 'play-card': return 'PLAY'
    case 'use-potion': return 'USE POTION'
    case 'discard-potion': return 'DISCARD POTION'
    case 'discard-card': return 'DISCARD'
    case 'remove-card': return 'REMOVE'
    case 'upgrade-card': return 'UPGRADE'
    case 'transform-card': return 'TRANSFORM'
    case 'enchant-card': return 'ENCHANT'
    case 'select-card': return 'SELECT'
    case 'confirm-selection': return 'CONFIRM'
    case 'skip-selection': return 'SKIP'
    case 'cancel-selection': return 'CANCEL'
    case 'end-turn': return 'END TURN'
    case 'undo-end-turn': return 'UNDO'
    default: return humanizeId(step.verb)
  }
}
function targetLabel(step: Sts2CombatAdvisorStep): string | null {
  if (step.targetIsSelf || step.targetType === 'Self') return 'SELF'
  if (step.targetName) {
    const side = step.targetSide === 'ally' ? 'ALLY' : step.targetSide === 'enemy' ? 'ENEMY' : 'TARGET'
    return (side === 'ALLY' ? 'Ally · ' : '') + step.targetName + (step.targetId != null ? ' #' + step.targetId : '')
  }
  switch (step.targetType) {
    case 'AnyEnemy': return 'CHOOSE ENEMY'
    case 'AllEnemies': return 'ALL ENEMIES'
    case 'RandomEnemy': return 'RANDOM ENEMY'
    case 'AnyAlly': return 'CHOOSE ALLY'
    case 'AllAllies': return 'ALL ALLIES'
    case 'AnyPlayer': return 'CHOOSE PLAYER'
    case 'Osty': return 'OSTY'
    case 'TargetedNoCreature': return 'CHOOSE TARGET'
    default: return null
  }
}
function sequenceStepView(action: Sts2CombatAdvisorStep,index: number,group: string,cardData: Sts2CardData | null,showStars: boolean): SequenceStepView {
  const before = observedStarBalance(action.starsBefore)
  const after = observedStarBalance(action.starsAfter)
  const info = action.cardId ? cardData?.[action.cardId] : undefined
  const name = info?.name ?? (action.cardId ? humanizeId(action.cardId)
    : action.potionId ? humanizeId(action.potionId) : action.label)
  return {
    key: group + ':' + index + ':' + action.verb + ':' + (action.cardId ?? action.potionId ?? action.sourceIndex),
    action, name, upgrade: action.cardUpgrade ?? 0, info,
    art: action.cardId ? getCardArtUrl(info?.color ?? 'colorless', action.cardId) : null,
    tag: actionTag(action), target: targetLabel(action),
    stars: showStars && action.kind !== 'end-turn' && action.verb !== 'EndTurn' &&
      before !== null && after !== null ? { before, after } : null,
    selection: action.selectionKind
      ? humanizeId(action.selectionKind) + (action.selectionPile ? ' · ' + humanizeId(action.selectionPile) : '')
      : null
  }
}

/** Same visual card tiles as the solo advisor, but independent measured
 * options rather than a fictitious recommended full-turn sequence. */
export function MultiplayerOptions({comparison,cardData}: {
  comparison:Sts2MultiplayerComparison;cardData:Sts2CardData|null
}):JSX.Element {
  const signed=(n:number)=>n>0?'+'+n:String(n)
  const rows=comparison.cards
  return <RecommendedPanel aria-label="Verified local co-op card options">
    <RecommendedHeader><span>YOUR TURN</span><RecommendedConfidence $defeat={false}>CO-OP · LOW LOAD</RecommendedConfidence></RecommendedHeader>
    <PreviewCoverage>{comparison.checked}/{comparison.total} options checked{comparison.pending?' · testing…':''} · Immediate effects only; not a sequence.</PreviewCoverage>
    {rows.length===0 ? <EmptyNote>{comparison.pending?'Checking local actions…':'No settled deterministic card effect to compare.'}</EmptyNote> :
      <CoopOptionsStrip role="list" aria-label="Independent local card options">
        {rows.map((row,i)=>{
          const info=cardData?.[row.cardId], name=info?.name??humanizeId(row.cardId)
          const label=row.bestDamage&&row.bestBlock?'DMG / BLOCK':row.bestDamage?'DAMAGE':row.bestBlock?'BLOCK':'OPTION'
          const target=row.targetName?(row.targetSide==='ally'?'Ally · ':'Target · ')+humanizeId(row.targetName):null
          return <SequenceTile as="div" role="listitem" key={row.handIndex+'-'+row.targetName+'-'+i}
            $active={row.bestDamage||row.bestBlock} $compact={false} $defeat={false}>
            <Thumb $art={getCardArtUrl(info?.color??'colorless',row.cardId)}><SequenceNumber>{label}</SequenceNumber></Thumb>
            <StepText><strong>{name}{row.upgrade>0?'+'+(row.upgrade>1?row.upgrade:''):''}</strong>
              {target&&<small>{target}</small>}
              <small>{row.enemyHpRemoved} HP dmg · {signed(row.localBlockDelta)} block</small>
              <Energy $gain={row.localEnergyDelta>0}>{signed(row.localEnergyDelta)} E</Energy>
              {row.enemyBlockRemoved!==0&&<small>{row.enemyBlockRemoved} enemy block removed</small>}
              {row.localHpDelta!==0&&<small>HP {signed(row.localHpDelta)}</small>}
              {row.teammateHpDelta!==0&&<small>Allies HP {signed(row.teammateHpDelta)}</small>}
              {row.teammateBlockDelta!==0&&<small>Allies block {signed(row.teammateBlockDelta)}</small>}
            </StepText>
          </SequenceTile>
        })}
      </CoopOptionsStrip>}
    {comparison.checked<comparison.total&&<PreviewCoverage>Partial comparison · highlights are best among measured options only.</PreviewCoverage>}
  </RecommendedPanel>
}

/** Visual SpireNet action order, including targets, potions and card-selection choices. */
export function RecommendedSequence({
  recommendation, alternatives, cardData, note, advancedFrom, currentStars
}: {
  recommendation: Recommendation
  alternatives: SequenceAlternative[]
  cardData: Sts2CardData | null
  note?: string
  advancedFrom?: number
  /** Live Regent balance, supplied only for a verified root. */
  currentStars?: number | null
}): JSX.Element {
  const [preview, setPreview] = useState<{ key: string; top: number; right: number } | null>(null)
  const showPreview = (key: string, tile: HTMLButtonElement): void => {
    const rect = tile.getBoundingClientRect()
    const edge = tile.closest('aside')?.getBoundingClientRect().left ?? rect.left
    setPreview({ key, top: Math.max(8, Math.min(rect.top, window.innerHeight - 230)),
      right: Math.min(window.innerWidth - 258, window.innerWidth - edge + 8) })
  }
  const liveStars = observedStarBalance(currentStars)
  const lines = [recommendation, ...alternatives].map((line, row) => {
    const rootStars = observedStarBalance(line.sequence[0]?.starsBefore)
    const showStars = liveStars !== null && rootStars === liveStars
    return line.sequence.slice(0, 3).map((step, index) => sequenceStepView(step, index, String(row), cardData, showStars))
  })
  const active = lines.flat().find(step => step.key === preview?.key)
  const promoted = advancedFrom != null && advancedFrom > 0
  const projectedDefeat = (line: Recommendation): boolean => line.preview?.note === 'Projected defeat'
  const coverage = (line: Recommendation, fallback?: string): string => {
    const reason = line.preview?.note ?? fallback ?? 'Opening only · continuation not evaluated'
    const label = reason === 'End turn' ? 'End turn planned · outcome not simulated'
      : reason === 'Projected defeat' ? 'Projected defeat · do not follow this line' : reason
    return label + (line.sequence.length > 3 ? ' · showing 3 of ' + line.sequence.length + ' steps' : '')
  }

  const strip = (steps: SequenceStepView[], row: number, defeat: boolean): JSX.Element => (
    <SequenceStrip $from={row === 0 ? advancedFrom : undefined}
      aria-label={defeat ? 'Projected defeat, avoid this line' : row === 0 ? 'Recommended action sequence' : 'Alternative ' + row}>
      {steps.map(({ key, name, upgrade, art, tag, action, target, selection, stars }, index) => (
        <SequenceTile key={key} type="button" $active={index === 0 && !defeat} $compact={row > 0} $defeat={defeat}
          aria-label={`Step ${index + 1}, ${action.label}${target ? ', ' + target : ''}${stars ? ', engine stars: ' + stars.before + ' to ' + stars.after : ''}${action.sameNamedSelectionOptions ? ', multiple matching options, check in game' : ''}${defeat ? ', projected defeat, avoid this line' : ''}`}
          onMouseEnter={event => showPreview(key, event.currentTarget)} onMouseLeave={() => setPreview(null)}
          onFocus={event => showPreview(key, event.currentTarget)} onBlur={() => setPreview(null)}
          onClick={event => showPreview(key, event.currentTarget)}>
          <Thumb $art={art}>
            {!art && <span>{action.kind === 'end-turn' ? '✓' : '◆'}</span>}
            <SequenceNumber>{index === 0 ? defeat ? 'AVOID' : row === 0 ? 'NOW' : 'ALT ' + row : index + 1}</SequenceNumber>
          </Thumb>
          <StepText>
            <strong>{action.kind !== 'play-card' && (action.cardId || action.potionId) ? tag + ' · ' : ''}
              {name}{upgrade ? '+' + (upgrade > 1 ? upgrade : '') : ''}</strong>
            {target || selection ? <small>{target ?? selection}</small> : null}
            {action.fairyConsumed ? <small>Fairy in a Bottle consumed</small> : null}
            {action.sameNamedSelectionOptions ? <small>Multiple matching options · check in game</small> : null}
            {action.cardModifiers === null ? <small>Modifiers unknown</small> : null}
            {action.cardModifiers?.enchantment ? <small>
              Enchantment · {humanizeId(action.cardModifiers.enchantment.id)} ×{action.cardModifiers.enchantment.amount}
              {action.cardModifiers.enchantment.status === 1 ? ' · Disabled' : ''}
            </small> : null}
            {action.cardModifiers?.affliction ? <small>
              Affliction · {humanizeId(action.cardModifiers.affliction.id)} ×{action.cardModifiers.affliction.amount}
            </small> : null}
            {action.kind === 'play-card' && (
              <small>{action.resolvedEnergyCost === 'x' ? 'Cost X' :
                action.resolvedEnergyCost == null ? 'Current cost unknown' : 'Cost ' + action.resolvedEnergyCost + ' E'}</small>
            )}
            {(action.kind === 'use-potion' || action.kind === 'discard-potion') && (
              <small>{action.potionSlot == null ? 'Potion slot unknown' : 'Potion slot ' + (action.potionSlot + 1)}</small>
            )}
            {action.kind === 'use-potion' && action.potionId === 'FOUL_POTION' ? (
              <PotionRisk $danger={!!action.potionDefeat || !action.potionHp || action.potionHp.after < action.potionHp.before}>
                {action.potionDefeat ? 'Projected defeat' : action.potionHp
                  ? 'HP ' + action.potionHp.before + ' → ' + action.potionHp.after
                  : 'Can harm you · HP outcome unknown'}
              </PotionRisk>
            ) : null}
            {row === 0 && action.energyBefore != null && action.energyAfter != null ? (
              <Energy $gain={action.energyAfter > action.energyBefore}>
                {action.energyBefore} → {action.energyAfter} E
              </Energy>
            ) : null}
            {stars ? <StarChange $gain={stars.after > stars.before} title="Engine-observed star balance">
              ★ {stars.before} → {stars.after}
            </StarChange> : null}
          </StepText>
        </SequenceTile>
      ))}
    </SequenceStrip>
  )
  return (
    <RecommendedPanel aria-label={projectedDefeat(recommendation) ? 'SpireNet policy preview, projected defeat' : 'SpireNet recommended action sequence'}>
      <RecommendedHeader>
        <span>{projectedDefeat(recommendation) ? 'AVOID THIS LINE' : promoted ? 'FROM ALT ' + advancedFrom : 'THIS TURN'}</span>
        <RecommendedConfidence $defeat={projectedDefeat(recommendation)}>{coverage(recommendation, note)}</RecommendedConfidence>
      </RecommendedHeader>
      <PreviewCoverage>Policy previews · outcomes not compared</PreviewCoverage>
      {strip(lines[0]!, 0, projectedDefeat(recommendation))}
      {active && preview ? createPortal(
        <SequencePreview role="tooltip" style={{ top: preview.top, right: preview.right }}>
          {active.art ? <SequencePreviewArt $art={active.art}/> : null}
          <SequencePreviewText>
            <SequencePreviewName>{active.name}{active.upgrade?'+'+active.upgrade:''}</SequencePreviewName>
            <SequencePreviewMeta>{active.tag} · {active.action.label}</SequencePreviewMeta>
            {typeof active.action.energyBefore === 'number' && typeof active.action.energyAfter === 'number' ? (
              <SequencePreviewMeta>Energy: {active.action.energyBefore} → {active.action.energyAfter}</SequencePreviewMeta>
            ) : null}
            {active.stars ? <SequencePreviewMeta>Engine stars: {active.stars.before} → {active.stars.after}</SequencePreviewMeta> : null}
            {active.target ? <SequencePreviewMeta>Target: {active.target}</SequencePreviewMeta> : null}
            {active.selection ? <SequencePreviewMeta>Choice: {active.selection}</SequencePreviewMeta> : null}
            {active.action.selectionPrompt ? <SequencePreviewMeta>Prompt: {humanizeId(active.action.selectionPrompt.split('/').pop())}</SequencePreviewMeta> : null}
            <SequencePreviewMeta>
              {active.info?.type && active.info?.rarity
                ? active.info.type+' · '+active.info.rarity+(active.info.cost!=null?' · '+active.info.cost+' energy':'')
                : active.action.targetType?'Target type: '+humanizeId(active.action.targetType):active.action.decisionKind}
            </SequencePreviewMeta>
            {active.info?.description ? <SequenceDescription>{active.info.description.replace(/\[\/?[a-z]+\]/gi,'')}</SequenceDescription> : null}
            {active.info?.upgradeDescription ? <SequencePreviewMeta>Upgrade: {active.info.upgradeDescription.replace(/\[\/?[a-z]+\]/gi,'')}</SequencePreviewMeta> : null}
          </SequencePreviewText>
        </SequencePreview>, document.body
      ) : null}
      {alternatives.length > 0 && <>
        <OtherLines>Other plays</OtherLines>
        {lines.slice(1).map((steps, index) => <div key={index}>{strip(steps, index + 1, projectedDefeat(alternatives[index]!))}<PreviewCoverage>{coverage(alternatives[index]!)}</PreviewCoverage></div>)}
      </>}
    </RecommendedPanel>
  )
}

const PreviewCoverage = styled.div`
  color: #c3b8cb;
  font-size: 11px;
  line-height: 1.4;
  padding: 3px 8px;
`

const Panel = styled.aside<{ $collapsed: boolean }>`
  position: absolute;
  z-index: 45;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: #fff3dc;
  background: linear-gradient(160deg, rgba(29, 22, 43, 0.97), rgba(13, 12, 24, 0.97));
  border: 1px solid rgba(208, 174, 116, 0.42);
  border-radius: 9px;
  box-shadow: 0 8px 26px rgba(0, 0, 0, 0.36), inset 0 1px rgba(255, 255, 255, 0.06);
  pointer-events: auto;
  font-family: var(--font-body);
  > :first-child { flex-shrink: 0; }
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
  font-size: 10px;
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
  font-size: 9px;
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
  box-sizing: border-box; flex: 1 1 auto; min-height: 0;
  > * { flex-shrink: 0; }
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
  flex-wrap: wrap;
  gap: 2px 6px;
  color: #c4a878;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.65px;
`

const EngineStatusValue = styled.strong`
  color: #ead9b9;
  font-size: 10px;
`

const EngineStatusDetail = styled.div`
  overflow-wrap: anywhere;
  color: rgba(255, 243, 220, 0.76);
  font-size: 9px;
  line-height: 1.35;
`

const StateGrid = styled.div<{ $showStars: boolean }>`
  display: grid;
  grid-template-columns: repeat(${p => p.$showStars ? 2 : 3}, minmax(0, 1fr));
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
  font-size: 9px;
  font-weight: 800;
  letter-spacing: 0.65px;
`

const SectionHeading = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: #d3bb90;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.8px;
`

const Coverage = styled.span<{ $partial: boolean }>`
  padding: 3px 5px;
  color: ${(p) => (p.$partial ? '#f0d7a4' : '#b8e4c4')};
  background: ${(p) => (p.$partial ? 'rgba(190, 139, 51, 0.15)' : 'rgba(67, 144, 91, 0.15)')};
  border: 1px solid ${(p) => (p.$partial ? 'rgba(190, 139, 51, 0.35)' : 'rgba(67, 144, 91, 0.3)')};
  border-radius: 4px;
  font-size: 9px;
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
  font-size: 10px;
  font-weight: 700;
`

const Explanation = styled.div`
  padding-left: 25px;
  color: #bfb4a6;
  font-size: 10px;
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
  font-size: 10px;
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
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.5px;
`

const Warning = styled.div`
  color: #c8b99f;
  font-size: 10px;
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
  font-size: 10px;
  line-height: 1.5;
`

const Disclosure = styled.details`
  color: #c7bca9; font-size: 10px; line-height: 1.5; overflow-wrap: anywhere;
  summary { cursor: pointer; color: #dec99e; padding: 4px 2px; font-weight: 600; }
  small { display: block; color: #b6a99c; margin-top: 5px; }
`

const RecommendedPanel = styled.section`
  display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 8px 7px;
  background: linear-gradient(155deg, rgba(30, 24, 43, 0.98), rgba(15, 13, 25, 0.98));
  border: 1px solid rgba(208, 174, 116, 0.36); border-radius: 6px;
  box-shadow: inset 0 1px rgba(255,255,255,0.05);
`
const RecommendedHeader = styled.div`
  display: flex; align-items: baseline; justify-content: space-between; gap: 8px;
  color: #e9c987; font-size: 10px; font-weight: 800; letter-spacing: 0.8px;
  > span:first-child { white-space: nowrap; }
`
const RecommendedConfidence = styled.span<{ $defeat: boolean }>`
  color: ${p => p.$defeat ? '#ffaaa1' : '#addcc7'}; font-size: 9px; font-weight: 600; letter-spacing: 0; text-align: right;
`
// Translate a tile by exactly one column plus the gap. The strip stays
// stationary, clipping the incoming third card without a scrollable track.
const advanceCard = keyframes`
  from { transform: translate3d(calc(100% + var(--gap)), var(--lift), 0); opacity: var(--previous-opacity); }
  to { transform: translate3d(0, 0, 0); opacity: var(--rest-opacity); }
`
const revealCard = keyframes`
  from { transform: translate3d(12px, 0, 0); opacity: 0; }
  to { transform: translate3d(0, 0, 0); opacity: var(--rest-opacity); }
`
const SequenceStrip = styled.div<{ $from?: number }>`
  --gap: 5px;
  --lift: ${p => p.$from != null && p.$from > 0 ? '32px' : '0px'};
  display: grid; grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: stretch; gap: var(--gap); padding: 2px 0 4px; overflow: clip;
  > button { --rest-opacity: 1; --previous-opacity: .84; opacity: var(--rest-opacity); }
  > :nth-child(2) { --rest-opacity: .84; --previous-opacity: .58; }
  > :nth-child(3) { --rest-opacity: .58; --previous-opacity: 0; }
  > :hover, > :focus-visible { opacity: 1; }
  @media (prefers-reduced-motion: no-preference) {
    > button {
      animation-name: ${p => p.$from == null ? revealCard : advanceCard};
      animation-duration: ${p => p.$from == null ? '190ms' : '360ms'};
      animation-timing-function: cubic-bezier(.22, .75, .22, 1);
      transition: opacity 140ms ease;
    }
  }
`
const CoopOptionsStrip=styled.div`
  display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px;align-items:stretch;
  > div {cursor:default;}
`
const SequenceTile = styled.button<{ $active: boolean; $compact: boolean; $defeat: boolean }>`
  display: flex; flex-direction: column; text-align: left;
  min-width: 0; padding: 0; overflow: hidden; border-radius: 6px; cursor: help;
  font: inherit; color: #fff1d2;
  --art-height: ${p => p.$compact ? '32px' : '76px'};
  --name-size: ${p => p.$compact ? '9px' : '11px'};
  border: 1px solid ${p => p.$defeat ? '#d0645b' : p.$active ? p.$compact ? '#917c61' : '#f5cb7f' : '#ffffff29'};
  background: ${p => p.$active && !p.$compact ? '#443126' : '#292338'};
  &:hover, &:focus-visible { border-color: #e8c992; }
`
const Thumb = styled.span<{ $art: string | null }>`
  display: grid; place-items: center; position: relative; width: 100%; height: var(--art-height);
  color: #a9dec1; font-size: 19px;
  background: linear-gradient(140deg, #20172388, transparent), ${p => p.$art ? 'url(' + p.$art + ')' : 'linear-gradient(120deg,#463955,#223039)'} center 28% / cover no-repeat;
`
const SequenceNumber = styled.span`
  position: absolute; top: 3px; left: 3px; padding: 2px 4px; border-radius: 3px;
  font-size: 8px; font-weight: 900; color: #ffe2aa; background: #171321ed;
`
const StepText = styled.span`
  display: flex; flex-direction: column; gap: 3px; padding: 5px;
  font-size: var(--name-size); line-height: 1.2; overflow-wrap: anywhere;
  small { font-size: 9px; color: #ecdabe; }
`
const PotionRisk = styled.small<{ $danger: boolean }>`
  && { color: ${p => p.$danger ? '#ffaaa1' : '#ecdabe'}; font-weight: 700; }
`
const Energy = styled.span<{ $gain: boolean }>`
  color: ${p => p.$gain ? '#a0ebca' : '#ebc985'};
  font-size: 10px; font-weight: 700; font-variant-numeric: tabular-nums;
`
const StarChange = styled.span<{ $gain: boolean }>`
  color: ${p => p.$gain ? '#b7eee8' : '#9ad9ef'};
  font-size: 10px; font-weight: 700; font-variant-numeric: tabular-nums;
`
const OtherLines = styled.div`
  border-top: 1px solid #ffffff21; padding-top: 6px; color: #cab591;
  font-weight: 700; font-size: 9px; text-transform: uppercase; letter-spacing: .8px;
`
const SequencePreview = styled.div`
  position: fixed; z-index: 9999; pointer-events: none; box-sizing: border-box;
  width: 250px; max-width: calc(100vw - 16px); max-height: 220px; overflow: hidden;
  font-family: var(--font-body); box-shadow: 0 6px 24px #0008;
  display: flex; gap: 8px; min-width: 0; padding: 9px;
  background: #191523fa; border: 1px solid rgba(218,187,131,0.18); border-radius: 5px;
`
const SequencePreviewArt = styled.div<{ $art: string }>`
  flex: 0 0 48px; width: 48px; height: 66px; border-radius: 4px;
  background: #211a24 url(${p => p.$art}) center 24% / cover no-repeat;
  border: 1px solid rgba(255,255,255,0.14); box-shadow: 0 2px 4px rgba(0,0,0,0.4);
`
const SequencePreviewText = styled.div`
  display: flex; flex-direction: column; gap: 3px; min-width: 0;
`
const SequencePreviewName = styled.strong`
  color: #fff1d2; font-size: 10px;
`
const SequencePreviewMeta = styled.span`
  color: #c3b4a0; font-size: 9px; line-height: 1.35;
`
const SequenceDescription = styled.p`
  margin: 1px 0 0; color: #f0e2c7; font-size: 10px; line-height: 1.35;
`
