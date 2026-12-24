import type { RecommendationEvidence } from './recommendationScore'
/**
 * Types shared across the main process, preload bridge, and renderer.
 * One source of truth for the IPC contract and the StS2 domain model.
 *
 * The domain shapes mirror what the vendored `untapped-scry` readers produce
 * (see decomp/scry). Values are supplied by the live scry provider in
 * src/main/scry by default; the stub provider in src/main/stub is a
 * developer-only fallback (SPECTRA_STUB) that emits the same keyed snapshots so
 * the overlays can be exercised without the game running.
 */

/**
 * The spire-codex compendium model lives in its own file — it is a large,
 * self-contained third-party schema and mixing it in here would bury the StS2
 * domain. It is re-exported so `@shared/types` stays the single import every
 * surface reaches for.
 */
export * from './codex'

/**
 * The run journal's on-disk model (run files, catalog, events) is likewise its
 * own file, for the same reason and re-exported the same way.
 */
export * from './journal'

import type {
  CatalogPayload,
  CodexCatalogKind,
  CodexPushMessage,
  MetricsPayload,
  MetricsQuery
} from './codex'
import type {
  AmbiguityResolution,
  AnalysisStatus,
  CatalogEntry,
  JournalCurrentRun,
  JournalPushMessage,
  JournalResult,
  RunFile
} from './journal'

/** Screen-space rectangle the overlay is pinned to. */
export interface WindowBounds {
  x: number
  y: number
  width: number
  height: number
}

/** Whether the tracked target window is currently visible/available. */
export interface TrackerState {
  /** True when a target window was found and has valid bounds. */
  attached: boolean
  bounds: WindowBounds | null
  /** Human label for what we're tracking (e.g. "Slay the Spire 2"). */
  target: string
}

// ── StS2 domain model ─────────────────────────────────────────────────────

/** A single card instance in a pile. */
export interface Sts2Card {
  /** Stable live model identity string; never a Scry/Godot object reference. */
  instanceId?: string
  id: string
  upgradeLevel: number
  enchantment: string | null
  /** A non-null affliction can change card behavior; such cards are not simulated. */
  affliction?: string | null
  isPermanent: boolean
  hasBeenCycled: boolean
  /** Local-only cost after card-local modifiers; excludes global combat hooks. */
  cost: number | null
  /** True only when the producer has verified global cost hooks are included. */
  costIsHookComplete?: boolean
  /** Printed/base cost; null = variable. */
  defaultCost: number | null
  costsX: boolean | null
  /** Populated by the DeckTracker grouping pass (not from scry). */
  count?: number
  total?: number
}

/** Static card metadata keyed by card id (mirrors sts2.cardData). */
export interface Sts2CardInfo {
  name: string
  /** attack | skill | power | status | curse | quest | … */
  type: string
  /** ironclad | silent | regent | necrobinder | defect | colorless */
  color: string
  /** basic | common | uncommon | rare | event | status | quest | curse | ancient */
  rarity: string
  cost?: string
  starCost?: string
  upgrade?: { cost: string }
  /**
   * The cost pill's energy icon as a data URL, lifted from the player's own
   * game files. Only set for colours the art CDN has no icon for (a character
   * newer than it); everything else uses the CDN icon for `color`.
   */
  energyIcon?: string
  /** Card rules text from the current Codex catalog, when available. */
  description?: string
  upgradeDescription?: string
  target?: string
  keywords?: string[]
}

export type Sts2CardData = Record<string, Sts2CardInfo>

/**
 * Count and composition availability are independent. Composition is marked
 * available only when every entry in that pile was materialized. Internal-state
 * planning may use ordered draw and play pile identities when the read is complete.
 */
export interface Sts2PileAvailability {
  counts: {
    draw: boolean
    play?: boolean
    hand: boolean
    discard: boolean
    exhaust: boolean
  }
  compositions: {
    draw?: boolean
    play?: boolean
    hand: boolean
    discard: boolean
    exhaust: boolean
  }
  relics: boolean
}

/**
 * Combat pile snapshot. Pile arrays preserve the game's ordered CardPile
 * contents. Composition availability independently certifies every slot.
 */
export interface Sts2RelicInstance {
  id: string
  status: number | null
  stackCount: number | null
  isWax: boolean | null
  isMelted: boolean | null
}

export interface Sts2PotionSlot {
  /** null is a known-empty slot only when readable is true. */
  id: string | null
  readable: boolean
}

export interface Sts2PileState {
  draw: Sts2Card[]
  hand: Sts2Card[]
  discard: Sts2Card[]
  /** Current-turn play pile, when the combat model list was readable. */
  play?: Sts2Card[]
  /** Present when the exhaust pile was read. */
  exhaust?: Sts2Card[]
  /** Native list sizes, independent of successful card materialisation. */
  drawCount?: number | null
  playCount?: number | null
  handCount?: number | null
  discardCount?: number | null
  exhaustCount?: number | null
  /** Owned local-player relic IDs, or null when their list could not be read. */
  relics?: string[] | null
  relicInstances?: Sts2RelicInstance[] | null
  relicInstancesComplete?: boolean
  potionSlots?: Sts2PotionSlot[] | null
  potionSlotsComplete?: boolean
  /** Explicitly distinguishes an empty readable list from an unavailable list. */
  availability?: Sts2PileAvailability
}

/** One enemy intent (attack/defend/buff/etc). */
export interface Sts2Intent {
  /** Fully-qualified runtime intent model class. */
  type: string
  /** Rendered game label retained for diagnostics only, never parsed as mechanics. */
  valueLabel: string
  /** Runtime Repeats getter for attack intents. Null when not safely readable. */
  hitCount?: number | null
  /** Not currently readable without invoking the game's hook-aware method. */
  damagePerHit?: number | null
  /** GetSingleDamage applies Hook.ModifyDamage before returning its value. */
  damageAlreadyModified?: boolean | null
  /** False until every required structured attack field is read and validated. */
  attackDataComplete?: boolean
}

/** A power observed on a player or enemy. Mechanical effects are resolved only by verified rules. */
export interface Sts2CombatPower {
  id: string
  amount: number
  /** Public PowerModel lifecycle flag; null when the read is unavailable. */
  skipNextDurationTick?: boolean | null
}

/** Verified mechanical interpretation of a power or a card-applied status. */
export interface Sts2CombatModifier extends Sts2CombatPower {
  damageDealtMultiplier?: number
  damageReceivedMultiplier?: number
  flatDamageReduction?: number
  retaliationDamagePerHit?: number
  damageDealtBonusPerStack?: number
  /** Extra damage per stack when playing a Shiv-tagged card. */
  shivDamageBonusPerStack?: number
  /** Block gained per stack, e.g. Dexterity. */
  blockBonusPerStack?: number
  /** Damage per stack applied by poison at the next enemy turn boundary. */
  poisonDamagePerStack?: number
  /** Block gained each time the player plays a card, e.g. Afterimage. */
  blockPerCardPlayed?: number
  /** Block gained after each Attack card is played, e.g. Rage. */
  blockPerAttackCard?: number
  /** Prevents playing effects from drawing additional cards this turn, e.g. Battle Trance. */
  preventsDraw?: boolean
  /** Maximum HP loss from a single incoming hit, e.g. Intangible. */
  damageCapPerHit?: number
  /** Block gained for each card exhausted, e.g. Feel No Pain. */
  blockPerExhaustedCard?: number
  /** Strength gained for each card generated for combat, e.g. Arsenal. */
  strengthPerGeneratedCard?: number
  /** Number of incoming HP-damage instances fully prevented per stack, e.g. Buffer. */
  preventDamageHitCount?: number
  drawPerExhaustedCard?: number
  skillsCostZero?: boolean
  skillsExhaust?: boolean
  preservesBlock?: boolean
}

/** Combat resources read from the player's live combat state. */
export interface Sts2CombatPlayerState {
  energy: number | null
  maxEnergy?: number | null
  stars?: number | null
  orbQueue?: import('./defectOrbQueue').DefectOrbQueueObservation
  arrows?: import('./foolArrowSlots').FoolArrowSlotsObservation
  osty?: { status: 'unknown' | 'absent' | 'unobserved' } | { status: 'present'; currentHp: number; maxHp: number; block: number; powers: Sts2CombatPower[] }
  currentHp: number | null
  maxHp: number | null
  block: number | null
  /** null means the powers list could not be read, not that it was empty. */
  powers: Sts2CombatPower[] | null
  /** False when one or more list entries could not be materialized. */
  powersComplete?: boolean
}

export interface Sts2Enemy {
  id?: string | null
  /** Stable game model ID, e.g. the enemy model entry. */
  modelId?: string | null
  /** Current MonsterModel.NextMove.StateId, not the action implementation. */
  nextMoveId?: string | null
  name?: string
  currentHp?: number | null
  maxHp?: number | null
  block?: number | null
  /** null means the powers list could not be read, not that it was empty. */
  powers?: Sts2CombatPower[] | null
  /** False when one or more list entries could not be materialized. */
  powersComplete?: boolean
  /** null means the intent list could not be read; [] can be a known-empty list. */
  intents?: Sts2Intent[] | null
  /** False means the returned prefix may be incomplete. */
  intentsComplete?: boolean
}

export interface Sts2EnemiesState {
  enemies: Sts2Enemy[]
  /** False when one or more CombatState._enemies entries failed to materialize. */
  enemiesComplete?: boolean
  /** null means the local player's combat state could not be read. */
  player?: Sts2CombatPlayerState | null
  isCombatInProgress: boolean | null
  /** 1 = Player turn, 2 = Enemy turn (mirrors CombatSide); null when unreadable. */
  currentSide: number | null
  roundNumber?: number | null
}

export interface Sts2Room {
  type: 'combat' | 'merchant' | 'event' | 'rest' | 'treasure' | string
}

/** Top-level game/UI state that gates which overlays are visible. */
export interface Sts2NGameState {
  room: Sts2Room | null
  isPeekButtonVisible: boolean
  isPeeking: boolean
  capstoneScreen: boolean
  isSubMenuOpen: boolean
  isMapOpen: boolean
  isTraveling: boolean
  isPreviewContainerOpen: boolean
  isInspectCardScreenOpen: boolean
  isInspectRelicScreenOpen: boolean
  isGameOver: boolean
  /**
   * 0-based act index, or null when the game has not told us yet (a run that is
   * still loading, or a read that failed). Nullable so "act 1" and "unknown"
   * stay distinguishable — a 0 standing in for both reads as a run that
   * regressed. Consumers render absence as a dash, never as act 1.
   */
  currentActIndex: number | null
  /**
   * How many players are in this run (`RunState._players`), or null when the
   * run state was unreadable. Nullable rather than defaulted to 1 for the same
   * reason the reader keeps it nullable: a run mis-recorded as solo would be
   * compared against the wrong archive cohort forever.
   */
  playerCount: number | null
  localPlayer: { characterId: string } | null
}

/** Compact Untapped-style in-game choice metrics. Missing values stay null. */
export interface Sts2ChoiceBadgeStats {
  score: number | null
  tier: string | null
  pickRate: number | null
  actWinDelta: number | null
  runWinDelta: number | null
  winRate: number | null
  sample: number | null
  pickLabel: 'Pick' | 'Buy' | 'Choose' | 'Use' | 'Upgrade'
  sampleLabel: string
  /** Smith-specific community preference stats, separate from ordinary pick metrics. */
  smithing?: boolean
  smithElo?: number | null
  smithPicks?: number | null
}

/** Offer context only; no independent Skip-vs-take evaluation. */
export interface Sts2SkipRecommendation {
  /** Unavailable until unchanged-deck and card-addition utility can be compared. */
  skipScore: null
  /** Historical win rate of the nearest winning archetype for the current deck. */
  runWinRate: number | null
  /** Current deck similarity to its nearest winning archetype, in percent. */
  archetypeSimilarity: number | null
  bestCardId: string
  bestCardName: string
  bestCardScore: number
  scoreEvidence?: RecommendationEvidence
  /** Aggregate community skip frequency, independent of the current deck. */
  communitySkipRate: number | null
  communitySkipOffers?: number | null
  ratedOffers?: number
  totalOffers?: number
  /** All offers have known, settled ratings and measured deck context.
   * Permits a qualitative card-rating heuristic, never an independent Skip score. */
  guidanceReady?: boolean
  decision: 'UNAVAILABLE'
}

/** A single "hover tip" style stat panel positioned at a screen fraction. */
export interface Sts2StatPanel {
  /** Stable live entity id, e.g. SKIP for the card reward skip control. */
  id?: string | null
  /**
   * Anchor as a fraction of the overlay [0..1] — the CENTRE of the game item the
   * panel belongs to. The renderer offsets by w/h to sit the tip beside the item
   * rather than on top of it (matching the original's hover-tip placement).
   */
  x: number
  y: number
  /** Item size as a fraction of the overlay [0..1], used to offset the tip. */
  w: number
  h: number
  /**
   * Whether the game reports this item as hovered (from memory `_isHovered`).
   * The original only renders the full stat tip for the hovered item; the
   * renderer gates on this so at most one tip shows at a time.
   */
  isHovered: boolean
  header: string
  rows: Array<[string, string]>
  /** True when this panel belongs to an actual card, not a choice button. */
  isCard?: boolean
  /** Gold remaining after purchasing the hovered shop item, when known. */
  remainingGold?: number | null
  /** Always-visible compact score / pick / act / run badge for this option. */
  badge?: Sts2ChoiceBadgeStats | null
  // ── Spire Codex enrichment (all optional; absent on stub/no-data paths) ──
  /** metrics tier (A/B/C/…) for the item, from the primed snapshot. */
  tier?: string | null
  /** Display score 0–100; additive cards use scoreEvidence, other surfaces retain their baseline. */
  score?: number | null
  scoreEvidence?: RecommendationEvidence
  /** Take/skip verdict — only set once scoring is deck-conditioned (phase 2). */
  verdict?: 'TAKE' | 'SITUATIONAL' | 'SKIP' | 'NO_DATA'
  /** Sample-size confidence for the win-rate figure. */
  confidence?: 'high' | 'med' | 'low'
  /** True when the id resolved against the Codex vocabulary; false ⇒ "no data". */
  known?: boolean
  /** True when rows reflect the player's actual deck (draft-advice), not global stats. */
  deckScored?: boolean
  /**
   * True while the deck-conditioned advice for this offer is still in flight (the
   * async draft-advice call hasn't returned). The renderer shows an animated
   * placeholder in the "For your deck" slot instead of a blank until it lands.
   */
  deckAdvicePending?: boolean
  /** Deck-conditioned reasons from draft-advice (the held cards driving the pick). */
  reasons?: string[]
  /** Revealed-preference vs outcome divergence: >0 overdrafted, <0 sleeper. */
  trap?: number | null
}

/**
 * A rectangle over the overlay in fractions [0..1]. Unlike a panel's anchor,
 * whose x/y is the item's CENTRE, x/y here is the TOP-LEFT corner.
 */
export interface Sts2Rect {
  x: number
  y: number
  w: number
  h: number
}

/** A deck-advisor suggestion backed by nearby winning runs. */
export interface Sts2WatchlistItem {
  id: string
  name: string
  /** Final 0–100 score: pairwise-adjusted card quality blended with archetype coach fit when available. */
  score: number
  /** Unadjusted community Codex Score; null when unavailable. Support is not a rating. */
  baseScore: number | null
  scoreEvidence?: RecommendationEvidence
  /** Product of measured pairwise lifts; 1.0 is neutral, null is unavailable. */
  synergyLift: number | null
  /** Share of nearby winning decks carrying this card, when available. */
  winnerSupport: number | null
  /** Pick-coach score for movement toward the nearest winning archetype, when available. */
  coachScore: number | null
  /** Change in similarity to the nearest winning archetype after adding this card. */
  commitmentDelta: number | null
  /** Number of copies already in the owned deck. Non-zero cards are shown only as positive synergies. */
  ownedCopies: number
  scoreType: 'synergy' | 'support'
  /** Individual card/relic contributions returned by deck-conditioned draft advice. */
  contributions?: Array<{
    id: string
    sourceType: 'card' | 'relic'
    name: string
    lift: number | null
    winRate: number | null
  }>
  /** Human-readable explanation of the baseline and deck adjustment. */
  reason: string
}

/** A real-card Smith recommendation, ranked from observed community Smith choices. */
export interface Sts2SmithingRecommendation {
  id: string
  name: string
  /** Upgrade Elo, a revealed-preference ranking from real Smith selections. */
  elo: number | null
  picks: number
  wins: number | null
  /** Percentage units, matching the rest of the Codex metrics UI. */
  winRate: number | null
}

/** Reward/merchant/event/ancient overlays render from these panels. */
export interface Sts2LayoutState {
  source: 'cardReward' | 'chooseACard' | 'grid' | 'merchant' | 'ancient' | 'event' | 'campfire' | 'none'
  panels: Sts2StatPanel[]
  /** Live player gold when the current decision surface is the merchant. */
  shopGold?: number | null
  /** Optional deck-aware cards to watch for during the current run. */
  watchlist?: { items: Sts2WatchlistItem[]; pending: boolean; retrying?: boolean }
  /** Skip-vs-take evaluation for the current card reward. */
  skipRecommendation?: Sts2SkipRecommendation | null
  /** True while Skip-vs-take scoring is being computed for this reward. */
  skipRecommendationPending?: boolean
  /** Unupgraded cards ranked by historical Smith-choice data while at a Rest Site. */
  smithing?: {
    items: Sts2SmithingRecommendation[]
    pending: boolean
    characterSpecific: boolean
  }
  /**
   * Where the GAME is drawing its own hover popups right now, read from the
   * live scene tree. Our stat panel steps around these instead of landing on
   * top of them — two overlapping tooltips make both unreadable, and the game's
   * is the one the player asked for.
   *
   * Absent when the game is showing none, or when the read is unavailable (an
   * older/newer build that moved the fields). Absence means "place the panel
   * the way you always did", so the feature degrades to the previous behaviour
   * rather than to a broken one.
   */
  gameTips?: { text: Sts2Rect[]; card: Sts2Rect[] }
}

/** User-toggleable overlay switches (mirrors the sts2.enable* settings). */
export interface Sts2Settings {
  /**
   * Send anonymous crash/error reports. A privacy control belongs in the UI —
   * requiring an environment variable to turn one off is not a real choice for
   * the people it protects. SPECTRA_TELEMETRY=0 still forces it off.
   */
  enableTelemetry: boolean
  enableDeckTracker: boolean
  /**
   * The movable deck tracker: place it anywhere, drag a corner to set its
   * area, and the cards pack themselves inside. Off = the classic left-edge
   * strip. Ships default-off while the layout engine earns trust.
   */
  enableFreeTrackerLayout: boolean
  enableAttackSummary: boolean
  enableCombatAdvisor: boolean
  enableCardRewardStats: boolean
  enableShopStats: boolean
  enableAncientChoiceStats: boolean
  enableDebugStats: boolean
}

/** Single source of truth for default toggles (shared by the store + providers). */
export const DEFAULT_SETTINGS: Sts2Settings = {
  enableTelemetry: true,
  enableDeckTracker: true,
  enableFreeTrackerLayout: false,
  enableAttackSummary: true,
  enableCombatAdvisor: false,
  enableCardRewardStats: true,
  enableShopStats: true,
  enableAncientChoiceStats: true,
  enableDebugStats: true
}

/** One ordered action/choice from the game's own CombatReplayWriter. */
export interface Sts2CombatReplayEvent {
  index: number
  kind: 'game-action' | 'hook-action' | 'resume-action' | 'player-choice' | 'unknown'
  actionType: string | null
  playerId: string | null
  modelId: string | null
  cardIndex: number | null
  targetId: number | null
  targetPlayerId: string | null
  potionIndex: number | null
  enqueuedInCombat: boolean | null
  potionSlotIndex: number | null
  wasEnqueuedInCombat: boolean | null
  combatRound: number | null
  hookId: number | null
  gameActionType: number | null
  actionId: number | null
  choiceId: number | null
  choiceType: number | null
  choicePlayerId: string | null
  choiceIndexes: number[] | null
  choiceCombatCardIndexes: number[] | null
  choiceDeckCardIndexes: number[] | null
  choiceCanonicalCardIds: string[] | null
  complete: boolean
}

/**
 * Accumulated live replay stream. \`complete\` is true only when the ordered
 * event history has been read through \`eventCount\`; an incomplete or
 * unavailable stream must never be treated as a reconstructed decision state.
 */
export interface Sts2CombatReplayState {
  status: 'recording' | 'inactive' | 'unavailable' | 'incomplete' | 'overflow'
  replayToken: string | null
  version: string | null
  gitCommit: string | null
  modelIdHash: number | null
  checkpointPresent: boolean
  headerComplete: boolean
  checkpointStartTime: number | null
  checkpointActIndex: number | null
  checkpointPlayerCount: number | null
  checkpointHasPreFinishedRoom: boolean | null
  runStartTime: number | null
  choiceIds: number[] | null
  nextActionId: number | null
  nextChecksumId: number | null
  nextHookId: number | null
  rewardIds: number[] | null
  eventCount: number
  events: Sts2CombatReplayEvent[]
  eventsComplete: boolean
  complete: boolean
  checksumCount: number
  diag: string | null
}

export interface SpireNetModelFileState {
  character: string
  filename: string
  sizeBytes: number
  downloadedBytes: number
  status: 'missing' | 'downloading' | 'ready' | 'error'
  error: string | null
}

export interface SpireNetModelLibraryState {
  release: string
  directory: string
  status: 'checking' | 'missing' | 'partial' | 'downloading' | 'ready' | 'error'
  files: SpireNetModelFileState[]
  totalBytes: number
  installedBytes: number
  downloadedBytes: number
  progressPercent: number
  updatedAt: number
  error: string | null
}

/** Runtime, installation and setup health for the isolated SpireNet host. */
export interface SpireNetRuntimeState {
  status: 'checking' | 'unsupported' | 'not-installed' | 'installing' | 'ready' | 'error'
  detail: string
  progress: string | null
  /** Last completed setup milestone, 0-100. Long-running stages hold this value. */
  progressPercent?: number
  gameDir: string | null
  gameVersion: string | null
  gameCommit: string | null
  hostGameVersion: string | null
  hostGameCommit: string | null
  hostAvailable: boolean
  hostRunningWorkers: number
  hostWorkerCount: number
  /** Persistent, checksum-verified local Standard-mode model checkpoints. */
  modelLibrary?: SpireNetModelLibraryState
  updatedAt: number
  error: string | null
}

export type Sts2CombatAdvisorStepKind =
  | 'play-card' | 'use-potion' | 'discard-potion' | 'discard-card' | 'remove-card'
  | 'upgrade-card' | 'transform-card' | 'enchant-card' | 'select-card'
  | 'confirm-selection' | 'skip-selection' | 'cancel-selection' | 'end-turn' | 'undo-end-turn' | 'other'

/** One actual SpireNet legal action, including its target or card-selection context. */
export interface CombatAdvisorCardModifiers {
  enchantment: { id: string; amount: number; status: 0 | 1 } | null
  affliction: { id: string; amount: number } | null
}

export interface Sts2CombatAdvisorStep {
  /** Null means an older or incomplete host snapshot. */
  cardModifiers?: CombatAdvisorCardModifiers | null
  /** Multiple legal selector rows share the displayed card model and upgrade. */
  sameNamedSelectionOptions?: boolean
  kind: Sts2CombatAdvisorStepKind
  label: string
  verb: string
  decisionKind: string
  selectionKind: string | null
  selectionPrompt: string | null
  selectionPile: string | null
  sourceKind: string
  sourceIndex: number
  sourceId: string | null
  cardId: string | null
  cardUpgrade: number | null
  resolvedEnergyCost?: number | 'x' | null
  potionSlot?: number | null
  potionId: string | null
  targetId: number | null
  targetModelId: string | null
  targetName: string | null
  targetSide: 'ally' | 'enemy' | null
  targetIsSelf: boolean
  targetType: string | null
  /** Engine-reported available energy immediately before this action. */
  energyBefore?: number | null
  /** Engine-reported available energy at the next decision after this action. */
  energyAfter?: number | null
  /** Foul Potion HP observed around the verified engine branch. */
  potionHp?: { before: number; after: number }
  potionDefeat?: boolean
  /** A verified surviving successor has an empty slot that held a Fairy. */
  fairyConsumed?: boolean
  /** Engine-reported star balance immediately before this action. */
  starsBefore?: number | null
  /** Engine-reported star balance at a verified same-turn next decision. Never inferred from card text. */
  starsAfter?: number | null
}

export interface Sts2MultiplayerCardComparison {
  cardId: string
  upgrade: number
  handIndex: number
  targetName: string | null
  targetSide: 'ally' | 'enemy' | null
  enemyHpRemoved: number
  enemyBlockRemoved: number
  localHpDelta: number
  localBlockDelta: number
  localEnergyDelta: number
  teammateHpDelta: number
  teammateBlockDelta: number
  bestDamage: boolean
  bestBlock: boolean
}
export interface Sts2MultiplayerComparison {
  cards: Sts2MultiplayerCardComparison[]
  checked: number
  total: number
  pending: boolean
  localSeat: number
}

export interface Sts2HeadlessAdvisorState {
  /** Measured local immediate co-op card outcomes; not a trained policy. */
  multiplayerComparison?: Sts2MultiplayerComparison | null
  diagnosticKind?: 'replay-retrying' | 'state-mismatch' | 'host-repair' | 'multiplayer'
  status: 'idle' | 'preparing' | 'verifying' | 'verified' | 'inferring' | 'searching' | 'recommended' | 'rejected' | 'unavailable' | 'error'
  detail: string | null
  replayEvents: number
  comparedFields: number
  liveStateMatch: boolean | null
  gameVersion: string | null
  gameCommit: string | null
  updatedAt: number
  /** RNG was replayed from the saved checkpoint but is not independently observable through the Scry contract. */
  rngValidation: 'replayed-not-directly-compared' | null
  turnNote?: string
  advancedFrom?: number
  recommendation: {
    label: string
    verb: string
    cardId: string | null
    targetId: number | null
    score: number
    probability?: number
    /** Preview coverage, not a simulated outcome or calibrated action value. */
    preview?: { note: string; complete: boolean }
    sequence: Sts2CombatAdvisorStep[]
  } | null
  alternatives: Array<{
    label: string
    verb: string
    cardId: string | null
    targetId: number | null
    score: number
    probability?: number
    /** Preview coverage, not a simulated outcome or calibrated action value. */
    preview?: { note: string; complete: boolean }
    sequence: Sts2CombatAdvisorStep[]
  }>
  searchNodes: number
  /** Legal first actions with a successfully evaluated successor. */
  rootActionsEvaluated: number
  /** Total legal first actions offered by SpireNet at this decision. */
  rootActionsTotal: number
  searchDepth: number
  searchBudgetMs: number
  searchElapsedMs: number
  searchComplete: boolean
  confidence: 'policy' | 'approximate' | 'uncertain' | null
  /** Values returned directly by the selected pretrained SpireNet checkpoint. */
  policyWinProbability?: number | null
  policyValue?: number | null
  policyEntropy?: number | null
  policyModel?: string | null
  policyModelFile?: string | null
  policyCharacter?: string | null
  policyInferenceMs?: number | null
}

/** The keyed data contract. `useIpc(key)` returns the matching value type. */
export interface Sts2StateMap {
  'sts2.nGameState': Sts2NGameState
  'sts2.cardData': Sts2CardData
  'sts2.pileState': Sts2PileState
  'sts2.enemiesState': Sts2EnemiesState
  'sts2.combatReplay': Sts2CombatReplayState
  'sts2.headlessAdvisor': Sts2HeadlessAdvisorState
  'sts2.layoutState': Sts2LayoutState
  'sts2.settings': Sts2Settings
  /**
   * The run being recorded, or null when there is none. It rides the keyed
   * snapshot channel rather than a push of its own so `RequestState` replays it
   * to a freshly-opened dashboard for free, exactly like every other key.
   */
  'journal.currentRun': JournalCurrentRun | null
}

export type Sts2Key = keyof Sts2StateMap

/** Named developer stub scenarios the dashboard can switch between (SPECTRA_STUB). */
export type StubScenario = 'combat' | 'merchant' | 'event' | 'reward' | 'ancient' | 'idle'

/** A keyed snapshot pushed main -> renderer on IPC.Data. */
export interface KeyedSnapshot<K extends Sts2Key = Sts2Key> {
  key: K
  value: Sts2StateMap[K]
}

/** One captured main-process log line, streamed to the in-app Logs tab. */
export interface LogLine {
  /** Epoch ms when captured. */
  t: number
  level: 'log' | 'warn' | 'error'
  text: string
}

/** Window control actions the custom titlebar can request (renderer -> main). */
export type WindowAction = 'minimize' | 'maximize' | 'close'

/** Diagnostics surfaced on the dashboard. */
export interface DiagnosticsState {
  /** 'live' = real scry provider, 'stub' = hardcoded demo data. */
  mode: 'live' | 'stub'
  overlayCreated: boolean
  overlayVisible: boolean
  overlayBounds: WindowBounds | null
  scryModuleLoaded: boolean
  scryLoadError: string | null
  /** The running app version (build-pinned, not Electron's). */
  appVersion?: string
  /**
   * The hide-overlay accelerator that actually bound this launch, or null if
   * every candidate was taken. The UI must render this rather than a constant —
   * naming a shortcut that does nothing is worse than admitting there isn't one.
   */
  hideHotkey?: string | null
  /** Telemetry client state, surfaced in the Debug tab. */
  telemetry?: Record<string, unknown>
  /**
   * Health of the isolated reader process. A rising restart count is the
   * signal that the memory reader is crashing repeatedly — invisible otherwise,
   * because the app now survives it.
   */
  readerRestarts?: number
  /** Age of the newest reads in ms; null before the first successful poll. */
  snapshotAgeMs?: number | null
  gameDetected: boolean
  gamePid: number | null
  scenario: StubScenario
  /** Spire Codex advisor snapshot status (null until first prime attempt). */
  codex?: CodexStatus | null
  /** Readiness of the live game-authored combat replay and matching save checkpoint. */
  combatReplay?: {
    status: Sts2CombatReplayState['status']
    headerComplete: boolean
    eventsComplete: boolean
    complete: boolean
    eventCount: number
    decodedEvents: number
    checkpointStatus: string | null
    checkpointDiag: string | null
  } | null
}

/** Status of the primed Spire Codex snapshot, surfaced on the dashboard. */
export interface CodexStatus {
  /** 'priming' | 'ready' | 'stale' | 'error' | 'idle' */
  state: 'idle' | 'priming' | 'ready' | 'stale' | 'error'
  /** API aggregate snapshot version the local cache was built from. */
  apiVersion: number | null
  /** Number of cards in the validator vocabulary (577 when healthy). */
  cardVocab: number
  relicVocab: number
  potionVocab: number
  /** Offered ids seen live vs how many resolved (runtime coverage, all kinds). */
  idsSeen: number
  idsResolved: number
  error: string | null
}

/** IPC channel names — one place so main/preload/renderer never drift. */
export const IPC = {
  /** main -> renderer: a keyed state snapshot ({ key, value }) */
  Data: 'spectra:data',
  /** main -> renderer: tracker attach/bounds updates */
  Tracker: 'spectra:tracker',
  /** main -> renderer: diagnostics for the dashboard */
  Diagnostics: 'spectra:diagnostics',
  /** renderer -> main: toggle whether the overlay swallows mouse input */
  SetInteractive: 'spectra:set-interactive',
  /** renderer -> main: replay all current state to this window */
  RequestState: 'spectra:request-state',
  /** renderer -> main: switch the active stub scenario */
  SetScenario: 'spectra:set-scenario',
  /** renderer -> main: patch overlay settings */
  SetSettings: 'spectra:set-settings',
  /** main -> renderer: SpireNet installation and worker health updates. */
  SpireNetStatus: 'spectra:spirenet-status',
  /** renderer -> main: read the current SpireNet runtime snapshot. */
  SpireNetStatusRequest: 'spectra:spirenet-status-get',
  /** renderer -> main: install or repair the game-specific SpireNet host. */
  SpireNetInstall: 'spectra:spirenet-install',
  /** renderer -> main: ask the user to select the Slay the Spire 2 install directory. */
  SpireNetChooseGameDir: 'spectra:spirenet-choose-game-dir',
  /** renderer -> main: download and verify any missing Standard-mode policy checkpoints. */
  SpireNetDownloadModels: 'spectra:spirenet-download-models',
  /** main -> renderer: captured log line(s) for the Logs tab (array; 1 live, N on replay) */
  Log: 'spectra:log',
  /** renderer -> main: perform a window control action on the dashboard window */
  WindowControl: 'spectra:window-control',
  /** main -> renderer: dashboard maximized-state changed (boolean) */
  WindowMaximized: 'spectra:window-maximized',
  /** renderer -> main: a renderer error / diagnostic event to report */
  Telemetry: 'spectra:telemetry',
  /** main -> renderer: over-the-air update status changed */
  Update: 'spectra:update',
  /** renderer -> main: check for an update now, or install a downloaded one */
  UpdateAction: 'spectra:update-action',
  /** renderer -> main: open an allow-listed external link in the default browser */
  OpenExternal: 'spectra:open-external',
  // ── Codex compendium (invoke/response, unlike everything above) ──
  // These four are request/reply rather than fire-and-forget because the
  // renderer needs the *answer*, not a later broadcast: a table that cannot say
  // "still loading" versus "there is no data" is a table that lies while empty.
  /** renderer -> main: `(kind) => CatalogPayload` — one whole catalog list */
  CodexCatalog: 'spectra:codex-catalog',
  /** renderer -> main: `({kind, bracket, character}) => MetricsPayload` */
  CodexMetrics: 'spectra:codex-metrics',
  /** renderer -> main: `(kind) => void` — force a revalidation now */
  CodexRefresh: 'spectra:codex-refresh',
  /** main -> renderer: a background revalidation landed ({ key, value }) */
  CodexPush: 'spectra:codex-push',
  // ── Run journal (invoke/response, plus one push) ──
  // Same reasoning as the codex block: the Archive needs the *answer*, and the
  // live run rides the keyed-snapshot channel instead of appearing here.
  /** renderer -> main: `() => JournalResult<CatalogEntry[]>` — the Archive index */
  JournalList: 'spectra:journal-list',
  /** renderer -> main: `(id) => JournalResult<RunFile>` — one whole run file */
  JournalGet: 'spectra:journal-get',
  /** renderer -> main: `(id) => JournalResult<boolean>` — the Archive's Delete */
  JournalDelete: 'spectra:journal-delete',
  /** renderer -> main: `(id) => JournalResult<AnalysisStatus>` — re-kick analysis */
  JournalReanalyze: 'spectra:journal-reanalyze',
  /** renderer -> main: `(id) => JournalResult<{path}>` — write the Export JSON copy */
  JournalExport: 'spectra:journal-export',
  /** renderer -> main: `({id, resolution}) => JournalResult<…>` — answer the banner */
  JournalResolveAmbiguity: 'spectra:journal-resolve-ambiguity',
  /** main -> renderer: catalog or analysis progress changed */
  JournalPush: 'spectra:journal-push'
} as const

/** One installable release, as listed on GitHub. */
export interface ReleaseInfo {
  version: string
  publishedAt: string
  /** Direct download URL of the NSIS installer asset. */
  installerUrl: string
  /** URL of this release's latest.yml, which carries the installer's sha512. */
  manifestUrl: string | null
  size: number | null
}

/**
 * What the updater is doing. The updater only ever CHECKS on its own;
 * downloading and installing happen exclusively on user request, and any
 * listed version — older or newer — can be chosen.
 */
export interface UpdateState {
  status:
    | 'idle'
    | 'checking'
    /** A different version than the running one is available to pick. */
    | 'available'
    /** Running the newest listed version. */
    | 'current'
    | 'downloading'
    /** An installer is downloaded, verified, and waiting for the user. */
    | 'ready'
    | 'error'
    /** Unpackaged run — there is no installed copy to replace. */
    | 'dev-disabled'
    /** Turned off via SPECTRA_NO_UPDATE. */
    | 'disabled'
  /** The running version. */
  current: string
  /** Newest listed version, when known. */
  latest: string | null
  /** Installable releases, newest first. */
  versions: ReleaseInfo[]
  /** The version being downloaded / ready to install. */
  target: string | null
  /** Download progress 0-100. */
  percent: number
  error: string | null
}

export interface UpdateCommand {
  action: 'check' | 'download' | 'install' | 'cancel'
  /** For 'download': which version to fetch. Defaults to the newest. */
  version?: string
}

/**
 * A diagnostic event raised in a renderer and forwarded to the main process,
 * which owns the only telemetry client. Renderers never talk to the network.
 */
export interface RendererTelemetryEvent {
  kind: 'error' | 'event' | 'crumb'
  /** Stable grouping key, e.g. 'overlay_render_failed'. */
  name: string
  /** Which window raised it. */
  surface: 'overlay' | 'dashboard' | 'unknown'
  message?: string
  stack?: string
  componentStack?: string
  props?: Record<string, unknown>
}

/** The typed API the preload script exposes on window.spectra. */
export interface SpectraApi {
  /** Report a renderer error or diagnostic event to the main-process telemetry. */
  report(event: RendererTelemetryEvent): void

  onSpireNetStatus(cb: (state: SpireNetRuntimeState) => void): () => void
  spireNetStatus(): Promise<SpireNetRuntimeState>
  spireNetInstall(): Promise<SpireNetRuntimeState>
  spireNetChooseGameDirectory(): Promise<SpireNetRuntimeState>
  spireNetDownloadModels(): Promise<SpireNetRuntimeState>
  onUpdate(cb: (state: UpdateState) => void): () => void
  updateAction(command: UpdateCommand): void
  onData(cb: (snapshot: KeyedSnapshot) => void): () => void
  onTracker(cb: (state: TrackerState) => void): () => void
  onDiagnostics(cb: (state: DiagnosticsState) => void): () => void
  /** true = overlay is clickable; false = clicks pass through to the game */
  setInteractive(interactive: boolean): void
  /** ask main to replay all current state (call on mount) */
  requestState(): void
  setScenario(scenario: StubScenario): void
  setSettings(patch: Partial<Sts2Settings>): void
  /** main -> renderer: captured log lines (batched array). Returns unsubscribe. */
  onLog(cb: (lines: LogLine[]) => void): () => void
  /** main -> renderer: dashboard maximized-state changed. Returns unsubscribe. */
  onWindowMaximized(cb: (maximized: boolean) => void): () => void
  /** renderer -> main: minimize / maximize-toggle / close the dashboard window */
  windowControl(action: WindowAction): void
  /** Open an external link in the default browser. Main only honours allow-listed URLs. */
  openExternal(url: string): void

  // ── Codex compendium ──
  /**
   * One catalog list. Resolves to cached data (possibly `stale`) or `{error}` —
   * it never rejects, so callers render a state instead of catching one.
   */
  codexCatalog<K extends CodexCatalogKind>(kind: K): Promise<CatalogPayload<K>>
  /** One metrics table for a kind × bracket × character slice. */
  codexMetrics(query: MetricsQuery): Promise<MetricsPayload>
  /** Force a catalog revalidation; the fresh copy arrives via `onCodexPush`. */
  codexRefresh(kind: CodexCatalogKind): Promise<void>
  /** main -> renderer: a revalidation landed. Returns unsubscribe. */
  onCodexPush(cb: (message: CodexPushMessage) => void): () => void

  // ── Run journal ──
  // Every one of these resolves `{data}` or `{error}` and never rejects, so the
  // Archive renders a state instead of catching one. The *live* run is not
  // here: it arrives on the keyed snapshot channel as `journal.currentRun`.
  /** The Archive index, newest first. */
  journalList(): Promise<JournalResult<CatalogEntry[]>>
  /** One whole run file — the report and the review both render from it. */
  journalGet(id: string): Promise<JournalResult<RunFile>>
  /** The Archive's per-run Delete. Nothing else prunes. */
  journalDelete(id: string): Promise<JournalResult<boolean>>
  /** Queue a closed run for (re)analysis; progress arrives on the push channel. */
  journalReanalyze(id: string): Promise<JournalResult<AnalysisStatus>>
  /** Write a copy of the run file somewhere the user can find it. */
  journalExport(id: string): Promise<JournalResult<{ path: string; bytes: number }>>
  /**
   * Answer the ambiguity banner. `'resumed'` merges the provisional run into
   * its candidate and returns the surviving id; `'fresh'` just clears the flag.
   */
  journalResolveAmbiguity(
    id: string,
    resolution: AmbiguityResolution
  ): Promise<JournalResult<{ id: string; merged: boolean }>>
  /** main -> renderer: catalog / analysis changed. Returns unsubscribe. */
  onJournalPush(cb: (message: JournalPushMessage) => void): () => void
}
