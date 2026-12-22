
import { useMemo, useState } from 'react'
import styled from 'styled-components'
import type { Sts2Card, Sts2CardData, Sts2CombatAdvisorStep, Sts2EnemiesState, Sts2HeadlessAdvisorState } from '@shared/types'
import { getCardArtUrl } from './theme'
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
  headlessState
}: {
  hand: Sts2Card[]
  drawPileCount: number
  cardData: Sts2CardData | null
  enemiesState: Sts2EnemiesState
  currentSide?: number
  mode: 'live' | 'stub'
  headlessState: Sts2HeadlessAdvisorState | null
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
                    ? 'PRETRAINED POLICY READY'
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
                                ? 'NOT INSTALLED'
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

          {headlessState?.recommendation ? (
            <RecommendedSequence
              recommendation={headlessState.recommendation}
              alternatives={headlessState.alternatives}
              cardData={cardData}
              searchNodes={headlessState.searchNodes}
              searchDepth={headlessState.searchDepth}
              rootActionsEvaluated={headlessState.rootActionsEvaluated}
              rootActionsTotal={headlessState.rootActionsTotal}
              confidence={headlessState.confidence}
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
          ) : (
            <EmptyState>
              <EmptyTitle>{reason}</EmptyTitle>
              {isStub ? (
                <EmptyNote>
                  Stub values and example card effects are illustrative only. They are not sourced
                  from the live game.
                </EmptyNote>
              ) : (
                <EmptyNote>
                  A SpireNet sequence appears here as card images when the saved replay can be
                  reconstructed and matched against the current combat state.
                </EmptyNote>
              )}
            </EmptyState>
          )}

                    <Footer>
            SpireNet card images show the recommended play order. Hover to inspect a card. Nothing is played automatically.
          </Footer>
        </Body>
      ) : null}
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
    return side + ' · ' + step.targetName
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
function sequenceStepView(action: Sts2CombatAdvisorStep,index: number,group: string,cardData: Sts2CardData | null): SequenceStepView {
  const info = action.cardId ? cardData?.[action.cardId] : undefined
  const name = info?.name ?? (action.cardId ? humanizeId(action.cardId)
    : action.potionId ? humanizeId(action.potionId) : action.label)
  return {
    key: group + ':' + index + ':' + action.verb + ':' + (action.cardId ?? action.potionId ?? action.sourceIndex),
    action, name, upgrade: action.cardUpgrade ?? 0, info,
    art: action.cardId ? getCardArtUrl(info?.color ?? 'colorless', action.cardId) : null,
    tag: actionTag(action), target: targetLabel(action),
    selection: action.selectionKind
      ? humanizeId(action.selectionKind) + (action.selectionPile ? ' · ' + humanizeId(action.selectionPile) : '')
      : null
  }
}

/** Visual SpireNet action order, including targets, potions and card-selection choices. */
function RecommendedSequence({
  recommendation, alternatives, cardData, searchNodes, searchDepth,
  rootActionsEvaluated, rootActionsTotal, confidence
}: {
  recommendation: Recommendation
  alternatives: SequenceAlternative[]
  cardData: Sts2CardData | null
  searchNodes: number
  searchDepth: number
  rootActionsEvaluated: number
  rootActionsTotal: number
  confidence: 'policy' | 'approximate' | 'uncertain' | null
}): JSX.Element {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null)
  const mainSteps = recommendation.sequence.map((action,index) => sequenceStepView(action,index,'recommended',cardData))
  const alternativeSteps = alternatives.slice(0,2).map((alternative,altIndex) => ({
    alternative,
    steps: alternative.sequence.map((action,index) => sequenceStepView(action,index,'alternative-'+altIndex,cardData))
  }))
  const allSteps = [...mainSteps,...alternativeSteps.flatMap(item => item.steps)]
  const active = allSteps.find(step => step.key === hoveredKey) ?? null
  const renderStep = (step: SequenceStepView,index: number,compact = false): JSX.Element => (
    <SequenceTile
      key={step.key} type="button" $active={hoveredKey === step.key}
      $art={step.art} $compact={compact}
      aria-label={'Step '+(index+1)+': '+step.action.label+(step.target?', '+step.target:'')}
      title={step.action.label+(step.target?' · '+step.target:'')}
      onMouseEnter={() => setHoveredKey(step.key)}
      onFocus={() => setHoveredKey(step.key)}
    >
      <SequenceNumber>{String(index+1).padStart(2,'0')}</SequenceNumber>
      <SequenceActionTag>{step.tag}</SequenceActionTag>
      {!step.art && step.action.potionId ? <SequenceActionMark>POTION</SequenceActionMark> : null}
      <SequenceTileName>{step.name}{step.upgrade?'+'+step.upgrade:''}</SequenceTileName>
      {step.target ? <SequenceTarget>{step.target}</SequenceTarget> : null}
      {!compact && typeof step.action.energyBefore === 'number' && typeof step.action.energyAfter === 'number' ? (
        <SequenceEnergy>{step.action.energyBefore}E → {step.action.energyAfter}E</SequenceEnergy>
      ) : null}
    </SequenceTile>
  )
  return (
    <RecommendedPanel aria-label="SpireNet recommended action sequence">
      <RecommendedHeader><span>PRETRAINED POLICY RANKING</span><RecommendedConfidence>
        {recommendation.probability != null
          ? (recommendation.probability * 100).toFixed(1) + '% PROBABILITY'
          : confidence ?? 'UNCERTAIN'}
      </RecommendedConfidence></RecommendedHeader>
      {mainSteps.length ? <SequenceStrip aria-label="Recommended action sequence">{mainSteps.map((step,index)=>renderStep(step,index))}</SequenceStrip>
        : <SequenceEmpty>No actionable steps were returned by the engine search.</SequenceEmpty>}
      {alternativeSteps.length ? (
        <AlternativeSection>
          <AlternativeLabel>ALTERNATIVE LINES</AlternativeLabel>
          {alternativeSteps.map(({alternative,steps},altIndex)=>(
            <AlternativeRow key={altIndex}>
              <AlternativeRank>{String(altIndex+1).padStart(2,'0')}</AlternativeRank>
              <SequenceStrip $compact aria-label={'Alternative sequence '+(altIndex+1)}>
                {steps.map((step,index)=>renderStep(step,index,true))}
              </SequenceStrip>
              <AlternativeScore>{alternative.probability != null ? (alternative.probability * 100).toFixed(1) + '%' : '—'}</AlternativeScore>
            </AlternativeRow>
          ))}
        </AlternativeSection>
      ) : null}
      {active ? (
        <SequencePreview>
          {active.art ? <SequencePreviewArt $art={active.art}/> : null}
          <SequencePreviewText>
            <SequencePreviewName>{active.name}{active.upgrade?'+'+active.upgrade:''}</SequencePreviewName>
            <SequencePreviewMeta>{active.tag} · {active.action.label}</SequencePreviewMeta>
            {typeof active.action.energyBefore === 'number' && typeof active.action.energyAfter === 'number' ? (
              <SequencePreviewMeta>Energy: {active.action.energyBefore} → {active.action.energyAfter}</SequencePreviewMeta>
            ) : null}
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
        </SequencePreview>
      ) : <SequenceHoverHint>Hover or focus a step to inspect its target or card choice.</SequenceHoverHint>}
      <SequenceFooter>Ranked {rootActionsEvaluated}/{rootActionsTotal} game legal actions by the pretrained checkpoint policy.</SequenceFooter>
    </RecommendedPanel>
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


const RecommendedPanel = styled.section`
  display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 8px 7px;
  background: linear-gradient(155deg, rgba(30, 24, 43, 0.98), rgba(15, 13, 25, 0.98));
  border: 1px solid rgba(208, 174, 116, 0.36); border-radius: 6px;
  box-shadow: inset 0 1px rgba(255,255,255,0.05);
`
const RecommendedHeader = styled.div`
  display: flex; align-items: center; justify-content: space-between; gap: 7px;
  color: #e9c987; font-size: 8px; font-weight: 900; letter-spacing: 0.8px;
`
const RecommendedConfidence = styled.span`
  color: #a9d8b7; font-size: 7px; letter-spacing: 0.35px;
`
const SequenceStrip = styled.div<{ $compact?: boolean }>`
  display: flex; gap: 5px; min-width: 0; max-width: 100%; overflow-x: auto; overflow-y: hidden;
  padding: 3px 2px 7px; scrollbar-width: thin;
  scrollbar-color: rgba(190,154,102,0.55) rgba(255,255,255,0.05);
`
const SequenceTile = styled.button<{ $active: boolean; $art: string | null; $compact?: boolean }>`
  position: relative; isolation: isolate; flex: 0 0 ${p => p.$compact ? '49px' : '61px'};
  width: ${p => p.$compact ? '49px' : '61px'}; height: ${p => p.$compact ? '78px' : '98px'};
  padding: 0; overflow: hidden; color: #fff2d6; text-align: left; cursor: help;
  border: 1px solid ${p => p.$active ? 'rgba(242,207,135,0.95)' : 'rgba(220,200,166,0.25)'};
  border-left: 2px solid #78cf91; border-radius: 5px; background-color: #211a24;
  background-image: ${p => p.$art
    ? `linear-gradient(180deg, rgba(8,8,12,0.04) 20%, rgba(8,8,12,0.88) 100%), url(${p.$art})`
    : 'linear-gradient(155deg, rgba(66,51,74,0.96), rgba(21,17,29,0.98))'};
  background-size: cover; background-position: center 24%;
  box-shadow: ${p => p.$active ? '0 0 0 1px rgba(242,207,135,0.26), 0 2px 5px rgba(0,0,0,0.5)' : '0 2px 4px rgba(0,0,0,0.38)'};
  &:hover, &:focus-visible { outline: none; border-color: rgba(242,207,135,0.92); filter: brightness(1.12); }
`
const SequenceNumber = styled.span`
  position: absolute; top: 3px; left: 3px; z-index: 1; min-width: 15px; padding: 2px 3px;
  color: #241a24; text-align: center; background: linear-gradient(180deg,#f3d9a1,#c59c5e);
  border-radius: 3px; box-shadow: 0 1px 3px rgba(0,0,0,0.55); font-size: 7px; font-weight: 900;
`
const SequenceTileName = styled.span`
  position: absolute; left: 3px; right: 3px; bottom: 4px; z-index: 1; display: -webkit-box;
  overflow: hidden; color: #fff3dc; font-size: 8px; font-weight: 900; line-height: 1.15;
  text-shadow: 0 1px 3px #000, 0 1px 5px rgba(0,0,0,0.95);
  -webkit-line-clamp: 2; -webkit-box-orient: vertical;
`
const SequenceTarget = styled.span`
  position: absolute; left: 3px; right: 3px; bottom: 34px; z-index: 1; overflow: hidden;
  color: #f0d39a; font-size: 6px; font-weight: 900; text-overflow: ellipsis; white-space: nowrap;
  text-shadow: 0 1px 3px #000, 0 1px 4px rgba(0,0,0,0.9);
`
const SequenceEnergy = styled.span`
  position: absolute; left: 2px; right: 2px; bottom: 18px; z-index: 1;
  padding: 2px 1px; overflow: hidden; color: #e7f2ce; text-align: center;
  background: rgba(8,10,14,0.82); border-radius: 3px;
  font-size: 6px; font-weight: 900; white-space: nowrap;
  text-shadow: 0 1px 2px #000;
`
const SequenceActionTag = styled.span`
  position: absolute; top: 3px; right: 3px; z-index: 1; max-width: calc(100% - 25px);
  padding: 2px 3px; overflow: hidden; color: #f4e3c2; background: rgba(15,12,22,0.82);
  border: 1px solid rgba(220,192,145,0.38); border-radius: 3px;
  font-size: 5px; font-weight: 900; letter-spacing: 0.25px; text-overflow: ellipsis; white-space: nowrap;
`
const SequenceActionMark = styled.span`
  position: absolute; inset: 27px 3px auto; z-index: 1; overflow: hidden; color: #e6d3ad;
  text-align: center; font-size: 8px; font-weight: 900; line-height: 1.25; text-shadow: 0 1px 3px #000;
`
const SequenceEmpty = styled.div`
  padding: 5px 2px; color: #bfb4a6; font-size: 8px;
`
const AlternativeSection = styled.div`
  display: flex; flex-direction: column; gap: 5px; padding-top: 6px;
  border-top: 1px solid rgba(218,187,131,0.16);
`
const AlternativeLabel = styled.div`
  color: #bba67e; font-size: 7px; font-weight: 900; letter-spacing: 0.7px;
`
const AlternativeRow = styled.div`
  display: flex; align-items: center; gap: 5px; min-width: 0;
`
const AlternativeRank = styled.span`
  flex: 0 0 13px; color: #d3bb90; font: 8px 'Cascadia Code', monospace;
`
const AlternativeScore = styled.span`
  flex: 0 0 18px; color: #a9d8b7; text-align: right; font: 700 8px 'Cascadia Code', monospace;
`
const SequencePreview = styled.div`
  display: flex; gap: 8px; min-width: 0; padding: 7px;
  background: rgba(255,255,255,0.035); border: 1px solid rgba(218,187,131,0.18); border-radius: 5px;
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
  color: #c3b4a0; font-size: 7px; line-height: 1.35;
`
const SequenceDescription = styled.p`
  margin: 1px 0 0; color: #f0e2c7; font-size: 8px; line-height: 1.35;
`
const SequenceHoverHint = styled.div`
  color: #9c9184; font-size: 7px;
`
const SequenceFooter = styled.div`
  padding-top: 5px; color: #958a7d; border-top: 1px solid rgba(218,187,131,0.12); font-size: 7px;
`
