/**
 * Pure readers that walk the live StS2 scene tree and return plain snapshots.
 *
 * Ported from the original companion's scry readers (decomp/scry:
 * ScrySts2PileState@9802, ScrySts2NGame@9088, toCardData@9862). Each function
 * throws if the tree isn't in the expected shape; the polling loop in
 * provider.ts catches and backs off. Stateful bits (card cycling) live in the
 * provider, not here.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import type { GodotContext } from './godot'
import type { NGlobalUi } from './models'
import type { DefectOrbQueueObservation } from '../../shared/defectOrbQueue'
import type { FoolArrowSlotsObservation } from '../../shared/foolArrowSlots'
import type { IroncladRelicObservation } from '../../shared/ironcladRelicState'

// Per-reader-process cursor for incremental reads from the game's live MCR list.
let lastCombatReplayToken: string | null = null
let lastCombatReplayEventCount = 0
let lastCombatInventoryDiagnostic: string | null = null
let ostyPetsAccessorObserved = false

function resetCombatReplayCursor(): void {
  lastCombatReplayToken = null
  lastCombatReplayEventCount = 0
}

/** Reset the incremental cursor when the live state changed during a poll. */
export function resetCombatReplayReadCursor(): void {
  resetCombatReplayCursor()
}

/** Stable identity/count fence used to bracket all raw combat readers. */
export interface CombatReplayFence {
  token: string
  eventCount: number
}

export function readCombatReplayFence(context: GodotContext): CombatReplayFence | null {
  const manager = RunManager.getInstance(context)
  const replay = manager?.CombatReplayWriter?.Replay ?? null
  if (!replay) return null
  const eventCount = replay.Events.length
  if (!Number.isSafeInteger(eventCount) || eventCount < 0) {
    throw new Error('Combat replay event count was invalid while fencing the raw snapshot.')
  }
  return { token: String(replay.baseAddress), eventCount }
}

function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const lastCombatPowerDiagnostics = new Map<string, string>()
const lastEnemyIdentityDiagnostics = new Map<string, string>()

function reportEnemyIdentityDiagnostic(key: string, message: string | null): void {
  const previous = lastEnemyIdentityDiagnostics.get(key) ?? null
  if (previous === message) return
  if (message === null) {
    lastEnemyIdentityDiagnostics.delete(key)
    if (previous !== null) console.info('[reader] ' + key + ' identity read recovered')
    return
  }
  lastEnemyIdentityDiagnostics.set(key, message)
  console.warn('[reader] ' + message)
}

function reportCombatPowerDiagnostic(label: string, message: string | null): void {
  const previous = lastCombatPowerDiagnostics.get(label) ?? null
  if (previous === message) return
  if (message === null) {
    lastCombatPowerDiagnostics.delete(label)
    if (previous !== null) console.info(label + ' power list read recovered')
    return
  }
  lastCombatPowerDiagnostics.set(label, message)
  console.warn(message)
}

/** Log the first actionable cause, but do not flood the reader log every poll. */
function reportCombatInventoryDiagnostic(relics: string | null, potions: string | null): void {
  const parts = [relics, potions].filter((value): value is string => value !== null)
  const next = parts.length > 0 ? parts.join('; ') : null
  if (next === lastCombatInventoryDiagnostic) return
  const previous = lastCombatInventoryDiagnostic
  lastCombatInventoryDiagnostic = next
  if (next) {
    console.warn('[reader] combat inventory incomplete: ' + next)
  } else if (previous !== null) {
    console.log('[reader] combat inventory read recovered')
  }
}
import { List, ScryObject } from './scryObject'
import {
  CombatManager,
  CombatReplayEventModel,
  Creature,
  readReplayNetCardIndex,
  NCombatRoom,
  NEventRoom,
  NGame,
  NGridCardHolder,
  NHoverTipSet,
  NMapRoomClassName,
  NMerchantRoom,
  NRestSiteRoom,
  NRestSiteRoomClassName,
  NRun,
  NTreasureRoomClassName,
  isMerchantRoomClass,
  ReleaseInfoManager,
  RunManager,
  findLocalPlayer,
  readPlayers,
  type CardModel,
  type Player,
  type PlayerCombatState,
  type IOverlayScreen
} from './models'

/**
 * What the game itself knows about a card type, read off the live `CardModel`
 * (auto-property backing fields, constant per card id). Enough to place a card
 * no catalog has heard of: its printed cost, its type group and its rarity.
 * The host turns it into display data (`synthesizeCardInfo` in cardData.ts).
 */
export interface RawCardMeta {
  canonicalCost: number
  /** `CardType`: None=0 Attack=1 Skill=2 Power=3 Status=4 Curse=5 Quest=6. */
  type: number
  /** `CardRarity`: None=0 Basic=1 … Curse=9 Quest=10. */
  rarity: number
  /**
   * The card's colour, from its pool id: `FOOL_CARD_POOL` -> `fool`. These are
   * exactly the folder names Untapped's art CDN files portraits under
   * (`card_portraits/<colour>/<id>.png`), which it still updates for cards its
   * data files never got. Null when the pool did not read.
   */
  color: string | null
}

/** `FOOL_CARD_POOL` -> `fool`; anything that doesn't look like a pool id -> null. */
function poolColor(card: CardModel): string | null {
  try {
    const entry = card._pool?.Id.Entry
    const m = typeof entry === 'string' ? /^([A-Z][A-Z0-9_]*?)_CARD_POOL$/.exec(entry) : null
    return m ? m[1].toLowerCase() : null
  } catch {
    return null
  }
}

/**
 * True when a meta read looks like the enum/cost values it should be, not a
 * torn read. Bounds are the v0.113.1 `CardType` (0–6) and `CardRarity` (0–10)
 * enums. Lives here rather than in cardData.ts so the reader imports nothing
 * from main-process modules (see the note at the top of cardData.ts).
 */
function isPlausibleMeta(meta: RawCardMeta): boolean {
  return (
    Number.isInteger(meta.type) &&
    meta.type >= 0 &&
    meta.type <= 6 &&
    Number.isInteger(meta.rarity) &&
    meta.rarity >= 0 &&
    meta.rarity <= 10 &&
    Number.isInteger(meta.canonicalCost) &&
    meta.canonicalCost >= -2 &&
    meta.canonicalCost <= 20
  )
}

/** A card as read from memory, plus its base address for cycle de-duplication. */
export interface RawCard {
  /** Stable while this live model instance exists; stringified address only, never a wrapper. */
  instanceId: string
  id: string
  upgradeLevel: number
  enchantment: string | null
  /** Read from EnchantmentModel.Amount; zero when no enchantment exists. */
  enchantmentAmount?: number | null
  /** Read from EnchantmentModel.Status; zero when no enchantment exists. */
  enchantmentStatus?: number | null
  affliction?: string | null
  /** Read from AfflictionModel.Amount; zero when no affliction exists. */
  afflictionAmount?: number | null
  costsX: boolean | null
  cost: number | null
  defaultCost: number | null
  /** Optional direct Regent observations, separate from required pile completeness. */
  regentState?: import('./models').RegentCardObservation
  /** Optional per-instance replay counters, not an estimated play count. */
  replayState?: import('./models').CardReplayObservation
  geneticBlock?: import('./models').GeneticBlockObservation | null
  isPermanent: boolean
  baseAddress: any
  /**
   * The card type's printed cost, type and rarity, straight from memory. Lets
   * the host describe a card no catalog knows (a character newer than every
   * data source). Null when the read failed or looked torn.
   */
  meta: RawCardMeta | null
}

/**
 * Per-id cache of `RawCardMeta`. The three fields are constant for a card id,
 * so they are read once per id per reader process rather than on every card of
 * every poll. Only plausible reads are cached; a torn one is retried next time.
 */
const cardMetaCache = new Map<string, RawCardMeta>()

function cardMeta(card: CardModel, id: string): RawCardMeta | null {
  const hit = cardMetaCache.get(id)
  if (hit) return hit
  try {
    const meta: RawCardMeta = {
      canonicalCost: card.CanonicalEnergyCost,
      type: card.Type,
      rarity: card.Rarity,
      color: poolColor(card)
    }
    if (!isPlausibleMeta(meta)) return null
    if (cardMetaCache.size < 4096) cardMetaCache.set(id, meta)
    return meta
  } catch {
    return null
  }
}

/**
 * A pile slot can be empty while the game is mutating the list, so this accepts
 * absence rather than trusting a cast. The old call sites wrote
 * `toCardData(c as CardModel)` over a `T | undefined`, which asserted away the
 * one case that actually happens and threw on it — losing the whole poll tick.
 */
function stableInstanceAddress(value: any): string {
  if (value === null || value === undefined) throw new Error("Missing model instance address")
  const address = String(value)
  if (!address || address === "null" || address === "undefined" || address === "[object Object]") {
    throw new Error("Invalid model instance address")
  }
  return address
}

export function toCardData(card: CardModel | null | undefined, observeRegent = false, observeReplay = false): RawCard | null {
  if (!card) return null
  try {
    const energyCost = card._energyCost
    const id = card.Id.Entry
    const meta = cardMeta(card, id)
    const enchantment = card.Enchantment
    const affliction = card.Affliction
    return {
      instanceId: stableInstanceAddress(card.baseAddress),
      id,
      meta,
      upgradeLevel: card._currentUpgradeLevel,
      enchantment: enchantment?.Id.Entry ?? null,
      enchantmentAmount: enchantment?.Amount ?? 0,
      enchantmentStatus: enchantment ? enchantment.Status : 0,
      affliction: affliction?.Id.Entry ?? null,
      afflictionAmount: affliction?.Amount ?? 0,
      costsX: energyCost ? energyCost.CostsX : null,
      cost: energyCost?.getCurrentCost() ?? null,
      defaultCost: energyCost?.Canonical ?? meta?.canonicalCost ?? null,
      ...(observeRegent ? { regentState: card.observeRegentState(id) } : {}),
      ...(observeReplay ? { replayState: card.observeReplayCounts() } : {}),
      ...(observeReplay && id === 'GENETIC_ALGORITHM' ? { geneticBlock: card.observeGeneticBlock() } : {}),
      isPermanent: card._deckVersion !== null,
      baseAddress: card.baseAddress
    }
  } catch {
    // One torn card object invalidates only this identity, not the entire pile.
    return null
  }
}

export interface RawPileState {
  draw: RawCard[]
  discard: RawCard[]
  play: RawCard[]
  hand: RawCard[]
  /** Exhaust pile — not drawable this combat, but part of the owned deck. */
  exhaust: RawCard[]
  /**
   * The owned deck, read from the player rather than assembled from combat
   * piles. Present outside combat too, which is exactly when card offers appear.
   *
   * May be SHORT — see `deckSize`/`deckPartial` before treating it as the deck.
   */
  deck: RawCard[]
  /** IDs of the local player's currently owned relics, read outside combat too. */
  relics: string[] | null
  relicInstances: Array<{
    id: string
    status: number | null
    stackCount: number | null
    isWax: boolean | null
    isMelted: boolean | null
    ironcladState?: IroncladRelicObservation
  }> | null
  relicInstancesComplete: boolean
  potionSlots: Array<{ id: string | null; readable: boolean }> | null
  potionSlotsComplete: boolean
  /** Availability flags preserve the difference between empty and unreadable piles. */
  availability: {
    counts: {
      draw: boolean
      play: boolean
      hand: boolean
      discard: boolean
      exhaust: boolean
    }
    compositions: {
      draw: boolean
      play: boolean
      hand: boolean
      discard: boolean
      exhaust: boolean
    }
    relics: boolean
  }
  /** Native list sizes, independent of successfully materialised card identities. */
  drawCount: number | null
  playCount: number | null
  handCount: number | null
  discardCount: number | null
  exhaustCount: number | null
  /**
   * The owned deck list's own `_size`, captured before the cards were
   * materialised, or null when the deck could not be reached at all this poll
   * (no local player, no `Deck` object, or the read threw).
   *
   * `deck.length` alone cannot be trusted as the deck size: a slot that
   * reads back empty is dropped, so a partial read can return a short list
   * of *real* cards. Carrying the size lets a consumer
   * tell a 9-card read of a 12-card deck from a genuine 9-card deck.
   */
  deckSize: number | null
  /**
   * True when this deck read is known to be incomplete — either nothing was
   * readable (`deckSize === null`, where the empty array is an absence rather
   * than an empty deck), a changed list revision/size, or fewer cards
   * materialised than `_size` promised.
   *
   * Anything deriving run identity from the deck must discard such a poll
   * outright: a truncated deck hashes to a plausible-looking wrong value, and a
   * failed read that fell back to `[]` looks like a deck that was emptied.
   * A genuinely empty deck reads as `deckSize: 0, deckPartial: false`.
   */
  deckPartial: boolean
}

/** Returns null only when there is no run at all. Piles are empty outside combat. */
export function readPileState(context: GodotContext): RawPileState | null {
  const nGame = NGame.getInstance(context)
  const scene = nGame.getCurrentScene()
  if (!scene || (scene as any).className !== NRun.ClassName) return null
  const run = scene as NRun

  const readPileCards = (
    list: { version: number; number: (key: string) => number | null; items: { at: (index: number) => CardModel | undefined } } | undefined | null,
    observeRegent = false,
    observeCombatReplay = true
  ): { cards: RawCard[]; count: number | null; complete: boolean } => {
    if (!list) return { cards: [], count: null, complete: false }
    try {
      const versionBefore = list.version
      const count = list.number('_size')
      if (count === null || !Number.isInteger(count) || count < 0) {
        return { cards: [], count: null, complete: false }
      }
      const items = list.items
      const result: RawCard[] = []
      for (let index = 0; index < count; index++) {
        try {
          const card = toCardData(items.at(index), observeRegent, observeCombatReplay)
          if (card) result.push(card)
        } catch {
          // Keep the readable prefix/slots. Composition will be marked incomplete.
        }
      }
      const versionAfter = list.version
      const stable = versionBefore === versionAfter &&
        // The owned deck can change in place without changing its size (e.g.
        // a transformation). Require a real revision and a stable size there.
        (observeCombatReplay || (Number.isSafeInteger(versionBefore) && list.number('_size') === count))
      if (!stable) return { cards: [], count: null, complete: false }
      return {
        cards: result,
        count,
        complete: result.length === count
      }
    } catch {
      return { cards: [], count: null, complete: false }
    }
  }

  // Read the owned deck first and unconditionally: it is the thing advice needs,
  // and card offers happen outside combat where the piles below do not exist.
  let deck: RawCard[] = []
  let relics: string[] | null = null
  let relicsComplete = false
  let relicInstances: RawPileState['relicInstances'] = null
  let relicInstancesComplete = false
  let potionSlots: Array<{ id: string | null; readable: boolean }> | null = null
  let potionSlotsComplete = false
  let relicsFailure: string | null = null
  let potionsFailure: string | null = null
  let deckSize: number | null = null
  let deckComplete = false
  try {
    const player = findLocalPlayer(context, run)
    if (!player) {
      relicsFailure = 'local player could not be resolved from RunState._players and LocalContext.NetId'
      potionsFailure = 'local player could not be resolved from RunState._players and LocalContext.NetId'
    }
    try {
      if (player) {
        const relicList = player.Relics
        const relicVersion = relicList.version
        const relicCount = relicList.number('_size')
        if (relicCount === null || !Number.isInteger(relicCount) || relicCount < 0) throw new Error('Relics._size was invalid: ' + String(relicCount))
        const relicItems = relicList.items
        relics = []
        relicsComplete = true
        relicInstances = []
        relicInstancesComplete = true
        for (let relicIndex = 0; relicIndex < relicCount; relicIndex++) {
          const relic = relicItems.at(relicIndex)
          if (!relic) {
            relicsComplete = false
            relicInstancesComplete = false
            relicsFailure = 'Relics slot ' + relicIndex + ' was null or unreadable'
            break
          }
          let id: string
          try {
            id = relic.Id.Entry
          } catch (error) {
            relicsComplete = false
            relicInstancesComplete = false
            relicsFailure = 'Relics[' + relicIndex + '].Id.Entry: ' + readErrorMessage(error)
            break
          }
          relics.push(id)
          let status: number | null = null
          let stackCount: number | null = null
          let isWax: boolean | null = null
          let isMelted: boolean | null = null
          try { status = relic.Status } catch (error) {
            relicInstancesComplete = false
            relicsFailure ??= 'Relics[' + relicIndex + '].Status: ' + readErrorMessage(error)
          }
          try { stackCount = relic.StackCount } catch (error) {
            relicInstancesComplete = false
            relicsFailure ??= 'Relics[' + relicIndex + '].StackCount: ' + readErrorMessage(error)
          }
          try { isWax = relic.IsWax } catch (error) {
            relicInstancesComplete = false
            relicsFailure ??= 'Relics[' + relicIndex + '].IsWax: ' + readErrorMessage(error)
          }
          try { isMelted = relic.IsMelted } catch (error) {
            relicInstancesComplete = false
            relicsFailure ??= 'Relics[' + relicIndex + '].IsMelted: ' + readErrorMessage(error)
          }
          const ironcladState = relic.observeIroncladState(id)
          relicInstances.push({ id, status, stackCount, isWax, isMelted, ...(ironcladState ? { ironcladState } : {}) })
        }
        if (relicList.version !== relicVersion) {
          relicsComplete = false
          relicInstancesComplete = false
          relicsFailure = 'Relics._version changed while the list was being read'
        }
      }
    } catch (error) {
      relics = null
      relicsComplete = false
      relicInstances = null
      relicInstancesComplete = false
      relicsFailure ??= 'Player.Relics list access: ' + readErrorMessage(error)
    }
    try {
      if (player) {
        const potionList = player.PotionSlots
        const potionVersion = potionList.version
        const potionCount = potionList.number('_size')
        if (potionCount === null || !Number.isInteger(potionCount) || potionCount < 0) throw new Error('PotionSlots._size was invalid: ' + String(potionCount))
        const potionItems = potionList.items
        potionSlots = []
        potionSlotsComplete = true
        for (let potionIndex = 0; potionIndex < potionCount; potionIndex++) {
          const potion = potionItems.at(potionIndex)
          if (!potion) {
            potionSlots.push({ id: null, readable: true })
          } else {
            try {
              potionSlots.push({ id: potion.Id.Entry, readable: true })
            } catch (error) {
              potionSlots.push({ id: null, readable: false })
              potionSlotsComplete = false
              potionsFailure ??= 'PotionSlots[' + potionIndex + '].Id.Entry: ' + readErrorMessage(error)
            }
          }
        }
        if (potionList.version !== potionVersion) {
          potionSlots = null
          potionSlotsComplete = false
          potionsFailure = 'PotionSlots._version changed while the list was being read'
        }
      }
    } catch (error) {
      potionSlots = null
      potionSlotsComplete = false
      potionsFailure ??= 'Player.PotionSlots list access: ' + readErrorMessage(error)
    }
    const pile = player?.Deck
    // Fence the owned list just like combat piles; count equality alone does
    // not detect replacement/reordering. Owned cards need no combat counters.
    const owned = readPileCards(pile?._cards ?? null, false, false)
    deckSize = owned.count
    deck = owned.cards
    deckComplete = owned.complete
    if (process.env['SPECTRA_DEBUG']) {
      console.log(
        `[reader] deck read: player=${player ? 'yes' : 'NO'} pile=${pile ? 'yes' : 'NO'} ` +
          `cards=${deck.length} size=${deckSize ?? '?'}`
      )
    }
  } catch (err) {
    // The fallback stays `[]` so existing consumers (which ignore empty deck
    // reads) are unaffected; `deckSize: null` is what tells the new consumers
    // that this emptiness is a failure rather than an answer.
    if (process.env['SPECTRA_DEBUG']) {
      console.log(`[reader] deck read failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  const deckPartial = !deckComplete

  const currentRoom = run.getCurrentRoom()
  if (!currentRoom || (currentRoom as any).className !== NCombatRoom.ClassName) {
    reportCombatInventoryDiagnostic(null, null)
    return {
      draw: [],
      discard: [],
      play: [],
      hand: [],
      exhaust: [],
      deck,
      relics,
      relicInstances,
      relicInstancesComplete,
      potionSlots,
      potionSlotsComplete,
      availability: {
        counts: { draw: false, play: false, hand: false, discard: false, exhaust: false },
        compositions: { draw: false, play: false, hand: false, discard: false, exhaust: false },
        relics: relics !== null && relicsComplete
      },
      drawCount: null,
      playCount: null,
      handCount: null,
      discardCount: null,
      exhaustCount: null,
      deckSize,
      deckPartial
    }
  }

  const localPlayer = findLocalPlayer(context, run)
  const combatState = localPlayer?.PlayerCombatState
  // Read the model-owned CardPile lists, not UI pile containers. These are the
  // exact ordered lists consumed by game mechanics, including the hidden draw pile.
  const draw = combatState?.DrawPile._cards ?? null
  const hand = combatState?.Hand._cards ?? null
  const discard = combatState?.DiscardPile._cards ?? null
  const exhaust = combatState?.ExhaustPile._cards ?? null
  const play = combatState?.PlayPile._cards ?? null

  // Scope additional native reads to the Regent's active combat piles.
  // Class detection failure must not make an otherwise readable pile vanish.
  const character = safeReplay(() => localPlayer?.Character.Id.Entry ?? '', '').replace(/^THE_/, '').toUpperCase()
  const observeRegent = character === 'REGENT'
  const drawRead = readPileCards(draw, observeRegent)
  const handRead = readPileCards(hand, observeRegent)
  const discardRead = readPileCards(discard, observeRegent)
  const exhaustRead = readPileCards(exhaust, observeRegent)
  const playRead = readPileCards(play, observeRegent)
  const drawCards = drawRead.cards
  const handCards = handRead.cards
  const discardCards = discardRead.cards
  const exhaustCards = exhaustRead.cards
  const playCards = playRead.cards

  reportCombatInventoryDiagnostic(
    relicInstancesComplete ? null : relicsFailure ?? 'relic instances were not confirmed complete',
    potionSlotsComplete ? null : potionsFailure ?? 'potion slots were not confirmed complete'
  )

  return {
    draw: drawCards,
    hand: handCards,
    discard: discardCards,
    exhaust: exhaustCards,
    play: playCards,
    deck,
    relics,
    relicInstances,
    relicInstancesComplete,
    potionSlots,
    potionSlotsComplete,
    availability: {
      // Counts remain known when a card slot fails to materialize.
      counts: {
        draw: drawRead.count !== null,
        play: playRead.count !== null,
        hand: handRead.count !== null,
        discard: discardRead.count !== null,
        exhaust: exhaustRead.count !== null
      },
      compositions: {
        draw: drawRead.complete,
        play: playRead.complete,
        hand: handRead.complete,
        discard: discardRead.complete,
        exhaust: exhaustRead.complete
      },
      relics: relics !== null && relicsComplete
    },
    drawCount: drawRead.count,
    playCount: playRead.count,
    handCount: handRead.count,
    discardCount: discardRead.count,
    exhaustCount: exhaustRead.count,
    deckSize,
    deckPartial
  }
}

export interface RawCombatPower {
  id: string
  amount: number
  jugglingAttacksPlayedThisTurn?: number | null
  /** Public PowerModel lifecycle getter, nullable when this field cannot be read. */
  skipNextDurationTick: boolean | null
}

export type RawOstyState =
  | { status: 'unknown' | 'absent' | 'unobserved' }
  | { status: 'present'; currentHp: number; maxHp: number; block: number; powers: RawCombatPower[] }

export interface RawEnemiesState {
  enemiesComplete: boolean
  enemies: Array<{
    id: string
    modelId: string | null
    nextMoveId: string | null
    name: string
    currentHp: number | null
    maxHp: number | null
    block: number | null
    powers: RawCombatPower[] | null
    powersComplete: boolean
    intents: Array<{
      type: string
      valueLabel: string
      hitCount: number | null
      damagePerHit: null
      damageAlreadyModified: boolean | null
      attackDataComplete: false
    }> | null
    intentsComplete: boolean
  }>
  player: {
    energy: number | null
    maxEnergy: number | null
    stars: number | null
    /** Defect-only observation, distinguishing unavailable shape from partial read. */
    orbQueue?: DefectOrbQueueObservation
    arrows?: FoolArrowSlotsObservation
    osty?: RawOstyState
    currentHp: number | null
    maxHp: number | null
    block: number | null
    powers: RawCombatPower[] | null
    powersComplete: boolean
  } | null
  roundNumber: number | null
  isCombatInProgress: boolean | null
  currentSide: number | null
}

/** A single ordered event read from the game's live CombatReplayWriter. */
export interface RawCombatReplayEvent {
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
  diagnostic?: string | null
}

/** Read-only, bounded delta from the game's CombatReplayWriter._replay. */
export interface RawCombatReplay {
  status: 'recording' | 'inactive' | 'unavailable'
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
  eventsFrom: number
  events: RawCombatReplayEvent[]
  deltaComplete: boolean
  replayReset: boolean
  checksumCount: number
  diag: string | null
}

type ReplayFieldRead<T> = { ok: true; value: T | null } | { ok: false; value: null };

function safeReplay<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback;
  }
}

function replayNumberField(owner: ScryObject, name: string): ReplayFieldRead<number> {
  try {
    const value = owner.field(name, true);
    if (value === null || value === undefined) return { ok: true, value: null };
    return typeof value === "number" && Number.isFinite(value)
      ? { ok: true, value }
      : { ok: false, value: null };
  } catch {
    return { ok: false, value: null };
  }
}

function replayBooleanField(owner: ScryObject, name: string): ReplayFieldRead<boolean> {
  try {
    const value = owner.field(name, true);
    if (value === null || value === undefined) return { ok: true, value: null };
    return typeof value === "boolean"
      ? { ok: true, value }
      : { ok: false, value: null };
  } catch {
    return { ok: false, value: null };
  }
}

function replayIdField(owner: ScryObject, name: string): ReplayFieldRead<string> {
  try {
    const value = owner.field(name, true);
    if (value === null || value === undefined) return { ok: true, value: null };
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") {
      return { ok: false, value: null };
    }
    return { ok: true, value: String(value) };
  } catch {
    return { ok: false, value: null };
  }
}

/**
 * NetUsePotionAction represents combat target and player target independently
 * as CLR Nullable<uint>/Nullable<ulong>. A native get() may expose either the
 * unboxed primitive/null or the explicit hasValue/value members. Unlike the
 * generic field helpers, do not collapse undefined/missing into a valid
 * absent target, or treat a present wrapper with unreadable payload as null.
 */
function replayNullableTarget<T>(owner: ScryObject, name: string,
  decode: (value: unknown) => T | null): ReplayFieldRead<T> {
  try {
    let value: unknown = owner.unsafe(name);
    if (value === null) return { ok: true, value: null };
    if (value !== null && typeof value === "object") {
      const wrapped = new ScryObject(value);
      const hasValue = wrapped.unsafe("hasValue");
      if (hasValue === false) return { ok: true, value: null };
      if (hasValue !== true) return { ok: false, value: null };
      value = wrapped.unsafe("value");
    }
    const decoded = decode(value);
    return decoded === null ? { ok: false, value: null } : { ok: true, value: decoded };
  } catch {
    return { ok: false, value: null };
  }
}

function replayPotionTargetId(value: unknown): number | null {
  const numeric = typeof value === "bigint" ? Number(value) : value;
  return typeof numeric === "number" && Number.isSafeInteger(numeric) &&
    numeric >= 0 && numeric <= 0xffffffff ? numeric : null;
}

function replayPotionPlayerId(value: unknown): string | null {
  if (typeof value === "number" && !Number.isSafeInteger(value)) return null;
  if (typeof value === "string" && !/^\d+$/.test(value)) return null;
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return null;
  try {
    const id = BigInt(value);
    return id >= 0n && id <= 0xffffffffffffffffn ? id.toString() : null;
  } catch { return null; }
}

function replayObjectField(owner: ScryObject, name: string): ReplayFieldRead<ScryObject> {
  try {
    const value = owner.field(name, true);
    if (value === null || value === undefined) return { ok: true, value: null };
    if (typeof value !== "object") return { ok: false, value: null };
    return { ok: true, value: new ScryObject(value) };
  } catch {
    return { ok: false, value: null };
  }
}

function replayEvent(event: CombatReplayEventModel, index: number): RawCombatReplayEvent {
  const base: RawCombatReplayEvent = {
    index,
    kind: "unknown",
    actionType: null,
    playerId: null,
    modelId: null,
    cardIndex: null,
    targetId: null,
    targetPlayerId: null,
    potionIndex: null,
    enqueuedInCombat: null,
    potionSlotIndex: null,
    wasEnqueuedInCombat: null,
    combatRound: null,
    hookId: null,
    gameActionType: null,
    actionId: null,
    choiceId: null,
    choiceType: null,
    choicePlayerId: null,
    choiceIndexes: null,
    choiceCombatCardIndexes: null,
    choiceDeckCardIndexes: null,
    choiceCanonicalCardIds: null,
    complete: false,
    diagnostic: null
  };

  try {
    const eventType = event.EventType;
    const playerId = eventType === 3 ? null : safeReplay(() => event.PlayerId, null);
    switch (eventType) {
      case 1: { // CombatReplayEventType.GameAction
        const action = event.Action;
        if (!action) return base;
        const actionType = action.className.split(".").pop() ?? action.className;
        const common = { ...base, kind: "game-action" as const, actionType, playerId };
        if (playerId === null || playerId.length === 0) {
          return { ...common, diagnostic: "GameAction replay event has no playerId." };
        }

        if (actionType === "NetPlayCardAction") {
          const cardRead = replayObjectField(action, "card");
          const modelRead = replayObjectField(action, "modelId");
          const targetRead = replayNumberField(action, "targetId");
          const missing: string[] = [];
          let cardIndex: number | null = null;
          let modelId: string | null = null;

          if (cardRead.ok && cardRead.value) {
            cardIndex = safeReplay(() => readReplayNetCardIndex(cardRead.value!, "CombatCardIndex"), null);
            if (!Number.isInteger(cardIndex)) {
              cardIndex = null;
              missing.push("card.CombatCardIndex");
            }
          } else {
            missing.push("card");
          }

          if (modelRead.ok && modelRead.value) {
            modelId = safeReplay(() => modelRead.value!.string("Entry", true), null);
            if (typeof modelId !== "string" || modelId.length === 0) {
              modelId = null;
              missing.push("modelId.Entry");
            }
          } else {
            missing.push("modelId");
          }

          if (!targetRead.ok) missing.push("targetId");
          const diagnostic = missing.length > 0
            ? "NetPlayCardAction unreadable fields: " + missing.join(", ")
            : null;

          return {
            ...common,
            modelId,
            cardIndex,
            targetId: targetRead.value,
            diagnostic,
            complete: missing.length === 0
          };
        }

        if (actionType === "NetUsePotionAction") {
          const potionIndex = replayNumberField(action, "potionIndex");
          const targetId = replayNullableTarget(action, "targetId", replayPotionTargetId);
          const targetPlayerId = replayNullableTarget(action, "targetPlayerId", replayPotionPlayerId);
          const enqueuedInCombat = replayBooleanField(action, "enqueuedInCombat");
          const missing: string[] = [];
          if (!potionIndex.ok || potionIndex.value === null ||
              replayPotionTargetId(potionIndex.value) === null) missing.push("potionIndex");
          if (!targetId.ok) missing.push("targetId");
          if (!targetPlayerId.ok) missing.push("targetPlayerId");
          if (!enqueuedInCombat.ok || typeof enqueuedInCombat.value !== "boolean") missing.push("enqueuedInCombat");
          return {
            ...common,
            potionIndex: potionIndex.value,
            targetId: targetId.value,
            targetPlayerId: targetPlayerId.value,
            enqueuedInCombat: enqueuedInCombat.value,
            diagnostic: missing.length > 0 ? "NetUsePotionAction unreadable fields: " + missing.join(", ") : null,
            complete: missing.length === 0
          };
        }

        if (actionType === "NetEndPlayerTurnAction" || actionType === "NetUndoEndPlayerTurnAction") {
          // The v0.115 INetAction structs expose their turn index as the
          // public field turnNumber, not combatRound. Normalize it to
          // combatRound for the replay transport consumed by SpireNet.
          const turnNumber = replayNumberField(action, "turnNumber");
          return {
            ...common,
            combatRound: turnNumber.value,
            complete: turnNumber.ok && Number.isInteger(turnNumber.value)
          };
        }

        if (actionType === "NetDiscardPotionGameAction") {
          const potionSlotIndex = replayNumberField(action, "potionSlotIndex");
          const wasEnqueuedInCombat = replayBooleanField(action, "wasEnqueuedInCombat");
          return {
            ...common,
            potionSlotIndex: potionSlotIndex.value,
            wasEnqueuedInCombat: wasEnqueuedInCombat.value,
            complete: potionSlotIndex.ok && Number.isInteger(potionSlotIndex.value) &&
              wasEnqueuedInCombat.ok && typeof wasEnqueuedInCombat.value === "boolean"
          };
        }

        if (actionType === "NetReadyToBeginEnemyTurnAction") {
          return { ...common, complete: true };
        }

        // Do not skip unrecognized in-combat actions. The event stays visible
        // but the replay prefix is marked incomplete so reconstruction fails closed.
        return common;
      }

      case 2: { // CombatReplayEventType.HookAction
        const hookId = safeReplay(() => event.HookId, null);
        const gameActionType = safeReplay(() => event.GameActionType, null);
        const missing = [
          playerId === null ? "playerId" : null,
          hookId === null ? "hookId" : null,
          gameActionType === null ? "gameActionType" : null
        ].filter((field): field is string => field !== null);
        return {
          ...base,
          kind: "hook-action",
          playerId,
          hookId,
          gameActionType,
          complete: missing.length === 0,
          diagnostic: missing.length ? "HookAction unreadable fields: " + missing.join(", ") : null
        };
      }

      case 3: { // CombatReplayEventType.ResumeAction
        const actionId = safeReplay(() => event.ActionId, null);
        return {
          ...base,
          kind: "resume-action",
          actionId,
          complete: actionId !== null,
          diagnostic: actionId === null ? "ResumeAction unreadable field: actionId" : null
        };
      }

      case 4: { // CombatReplayEventType.PlayerChoice
        const choiceId = safeReplay(() => event.ChoiceId, null);
        const result = event.readChoiceResult();
        const choice = result.choice;
        const choiceType = choice?.ChoiceType ?? null;
        const choiceIndexes = choiceType === 6 ? choice!.ChoiceIndexes : null;
        const choiceCombatCardIndexes = choiceType === 2 ? choice!.ChoiceCombatCardIndexes : null;
        const choiceDeckCardIndexes = choiceType === 3 ? choice!.ChoiceDeckCardIndexes : null;
        const choiceCanonicalCardIds = choiceType === 1 ? choice!.ChoiceCanonicalCardIds : null;
        const choicePlayerId = choice && choiceType === 5 ? replayIdField(choice, "playerId").value : null;
        const missing = !playerId ? "playerId" :
          choiceId === null || choiceId < 0 || choiceId > 0xffffffff ? "choiceId" :
          !choice ? (result.diagnostic ?? "playerChoiceResult") :
          choiceType === 1 ? (choiceCanonicalCardIds ? null : "canonicalCards") :
          choiceType === 2 ? (choiceCombatCardIndexes ? null : "combatCards") :
          choiceType === 3 ? (choiceDeckCardIndexes ? null : "deckCards") :
          choiceType === 5 ? (choicePlayerId ? null : "playerId target") :
          choiceType === 6 ? (choiceIndexes ? null : "indexes") :
          "unsupported choice type";
        return {
          ...base,
          kind: "player-choice",
          playerId,
          choiceId,
          choiceType,
          choicePlayerId,
          choiceIndexes,
          choiceCombatCardIndexes,
          choiceDeckCardIndexes,
          choiceCanonicalCardIds,
          complete: missing === null,
          diagnostic: missing ? `choiceId=${choiceId}, choiceType=${choiceType}, failed to decode ${missing}` : null
        };
      }

      default:
        return base;
    }
  } catch {
    return base;
  }
}

/**
 * Read newly appended game-replay events without walking the entire history
 * every 250 ms. A list mutation during the read yields an incomplete delta,
 * which is retried from the same absolute index on the next poll.
 *
 * The replay is still only an input log plus a map-point SerializableRun
 * checkpoint. Event-triggered fights can require an unrecorded event choice,
 * so consumers must separately validate the restored decision state.
 */
export function readCombatReplay(context: GodotContext): RawCombatReplay {
  const unavailable = (diag: string): RawCombatReplay => ({
    status: 'unavailable',
    replayToken: null,
    version: null,
    gitCommit: null,
    modelIdHash: null,
    checkpointPresent: false,
    headerComplete: false,
    checkpointStartTime: null,
    checkpointActIndex: null,
    checkpointPlayerCount: null,
    checkpointHasPreFinishedRoom: null,
    runStartTime: null,
    choiceIds: null,
    nextActionId: null,
    nextChecksumId: null,
    nextHookId: null,
    rewardIds: null,
    eventCount: 0,
    eventsFrom: 0,
    events: [],
    deltaComplete: false,
    replayReset: false,
    checksumCount: 0,
    diag
  })

  try {
    const manager = RunManager.getInstance(context)
    const writer = manager?.CombatReplayWriter ?? null
    const replay = writer?.Replay ?? null
    if (!replay) {
      resetCombatReplayCursor()
      return {
        status: 'inactive',
        replayToken: null,
        version: null,
        gitCommit: null,
        modelIdHash: null,
        checkpointPresent: false,
        headerComplete: false,
        checkpointStartTime: null,
        checkpointActIndex: null,
        checkpointPlayerCount: null,
        checkpointHasPreFinishedRoom: null,
        runStartTime: manager ? safeReplay(() => manager._startTime, null) : null,
        choiceIds: null,
        nextActionId: null,
        nextChecksumId: null,
        nextHookId: null,
        rewardIds: null,
        eventCount: 0,
        eventsFrom: 0,
        events: [],
        deltaComplete: true,
        replayReset: true,
        checksumCount: 0,
        diag: null
      }
    }

    const replayToken = String(replay.baseAddress)
    const checkpoint = safeReplay(() => replay.Checkpoint, null)
    const replayHeader = {
      version: safeReplay(() => replay.Version, null),
      gitCommit: safeReplay(() => replay.GitCommit, null),
      modelIdHash: safeReplay(() => replay.ModelIdHash, null),
      checkpointPresent: checkpoint !== null,
      headerComplete: false,
      checkpointStartTime: checkpoint ? safeReplay(() => checkpoint.number('StartTime', true), null) : null,
      checkpointActIndex: checkpoint ? safeReplay(() => checkpoint.number('CurrentActIndex', true), null) : null,
      checkpointPlayerCount: checkpoint ? safeReplay(() => new List(checkpoint.object('Players')).length, null) : null,
      checkpointHasPreFinishedRoom: checkpoint
        ? safeReplay(() => checkpoint.object('PreFinishedRoom', true) !== null, null)
        : null,
      runStartTime: manager ? safeReplay(() => manager._startTime, null) : null,
      choiceIds: safeReplay(() => replay.ChoiceIds, null),
      nextActionId: safeReplay(() => replay.NextActionId, null),
      nextChecksumId: safeReplay(() => replay.NextChecksumId, null),
      nextHookId: safeReplay(() => replay.NextHookId, null),
      rewardIds: safeReplay(() => replay.RewardIds, null)
    }
    replayHeader.headerComplete =
      typeof replayHeader.version === 'string' &&
      typeof replayHeader.gitCommit === 'string' &&
      typeof replayHeader.modelIdHash === 'number' &&
      replayHeader.checkpointPresent &&
      typeof replayHeader.checkpointStartTime === 'number' &&
      typeof replayHeader.checkpointActIndex === 'number' &&
      typeof replayHeader.checkpointPlayerCount === 'number' &&
      typeof replayHeader.checkpointHasPreFinishedRoom === 'boolean' &&
      typeof replayHeader.runStartTime === 'number' &&
      replayHeader.runStartTime === replayHeader.checkpointStartTime &&
      replayHeader.choiceIds !== null &&
      typeof replayHeader.nextActionId === 'number' &&
      typeof replayHeader.nextChecksumId === 'number' &&
      typeof replayHeader.nextHookId === 'number' &&
      replayHeader.rewardIds !== null

    const events = replay.Events
    const versionBefore = events.version
    const eventCount = events.length
    const replayReset = replayToken !== lastCombatReplayToken || eventCount < lastCombatReplayEventCount
    const eventsFrom = replayReset ? 0 : lastCombatReplayEventCount
    // Drain in bounded batches. Refusing a delta larger than the batch limit
    // would deadlock after a reader restart on a long combat: the cursor would
    // never advance far enough for the next poll to become readable.
    const MAX_REPLAY_BATCH = 2048
    const batchEnd = Math.min(eventCount, eventsFrom + MAX_REPLAY_BATCH)

    const decoded: RawCombatReplayEvent[] = []
    let readComplete = true
    let readDiagnostic: string | null = null
    for (let index = eventsFrom; index < batchEnd; index++) {
      try {
        const event = events.at(index)
        if (!event) {
          readComplete = false
          readDiagnostic = `replay event ${index} is missing from the event list`
          break
        }
        const item = replayEvent(event, index)
        if (!item.complete) {
          const eventType = safeReplay(() => event.EventType, null)
          const actionType = eventType === 1
            ? safeReplay(() => event.Action?.className.split('.').pop() ?? null, null)
            : null
          const modelType = safeReplay(() => event.className, null)
          const details = [
            `type=${eventType === null ? 'unreadable' : eventType}`,
            modelType ? `model=${modelType.split('.').pop()}` : null,
            actionType ? `action=${actionType}` : null
          ].filter((value): value is string => value !== null)
          readComplete = false
          readDiagnostic = `replay event ${index} (${details.join(', ')}) is incomplete or unsupported` +
            (item.diagnostic ? `: ${item.diagnostic}` : '')
          break
        }
        decoded.push(item)
      } catch (error) {
        readComplete = false
        readDiagnostic = `replay event ${index} threw while reading: ${error instanceof Error ? error.message : String(error)}`
        break
      }
    }
    const versionAfter = events.version
    const stable = versionBefore === versionAfter
    const deltaComplete = readComplete && stable

    if (deltaComplete) {
      lastCombatReplayToken = replayToken
      lastCombatReplayEventCount = batchEnd
    }

    return {
      status: 'recording',
      replayToken,
      ...replayHeader,
      eventCount,
      eventsFrom,
      events: deltaComplete ? decoded : [],
      deltaComplete,
      replayReset,
      checksumCount: safeReplay(() => replay.ChecksumCount, 0),
      diag: stable ? (readComplete ? null : readDiagnostic ?? 'one or more replay events were not readable') : 'replay event list changed during read'
    }
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : String(error))
  }
}

/** Returns null when not in a combat room. */
export function readEnemiesState(context: GodotContext): RawEnemiesState | null {
  const nGame = NGame.getInstance(context)
  const scene = nGame.getCurrentScene()
  if (!scene || (scene as any).className !== NRun.ClassName) return null
  const run = scene as NRun
  const currentRoom = run.getCurrentRoom()
  if (!currentRoom || (currentRoom as any).className !== NCombatRoom.ClassName) return null

  const room = currentRoom as NCombatRoom
  const combatManager = CombatManager.getInstance(context)
  const readNumber = (read: () => number): number | null => {
    try {
      const value = read()
      return Number.isFinite(value) ? value : null
    } catch {
      return null
    }
  }
  const readString = (read: () => string): string | null => {
    try {
      const value = read()
      return typeof value === 'string' && value.length > 0 ? value : null
    } catch {
      return null
    }
  }
  const readBoolean = (read: () => boolean): boolean | null => {
    try {
      const value = read()
      return typeof value === 'boolean' ? value : null
    } catch {
      return null
    }
  }
  const readPowers = (
    creature: any,
    label: string
  ): { powers: RawCombatPower[] | null; complete: boolean } => {
    try {
      const list = creature._powers
      const versionBefore = list.version
      const count = list.number('_size')
      if (count === null || !Number.isInteger(count) || count < 0) {
        reportCombatPowerDiagnostic(label, label + ' power list has invalid size')
        return { powers: null, complete: false }
      }
      const items = list.items
      const powers: RawCombatPower[] = []
      for (let index = 0; index < count; index++) {
        try {
          const power = items.at(index)
          if (!power) {
            reportCombatPowerDiagnostic(label, label + ' power list incomplete: slot ' + index + ' of ' + count + ' was null')
            return { powers, complete: false }
          }
          let id: string
          let amount: number
          try { id = power.Id.Entry } catch (error) {
            reportCombatPowerDiagnostic(label, label + ' power list incomplete: slot ' + index + ' Id.Entry: ' + readErrorMessage(error))
            return { powers, complete: false }
          }
          try { amount = power.Amount } catch (error) {
            reportCombatPowerDiagnostic(label, label + ' power list incomplete: slot ' + index + ' Amount: ' + readErrorMessage(error))
            return { powers, complete: false }
          }
          if (!id || !Number.isFinite(amount)) {
            reportCombatPowerDiagnostic(label, label + ' power list incomplete: slot ' + index + ' had invalid identity or amount')
            return { powers, complete: false }
          }
          powers.push({
            id,
            amount,
            ...(id === 'JUGGLING_POWER' ? { jugglingAttacksPlayedThisTurn: power.JugglingAttacksPlayedThisTurn } : {}),
            // Lifecycle remains optional; the wrapper reads the PowerModel backing field.
            skipNextDurationTick: readBoolean(() => power.SkipNextDurationTick)
          })
        } catch (error) {
          reportCombatPowerDiagnostic(label, label + ' power list incomplete: slot ' + index + ': ' + readErrorMessage(error))
          return { powers, complete: false }
        }
      }
      if (list.version !== versionBefore) {
        reportCombatPowerDiagnostic(label, label + ' power list changed while being read')
        return { powers: null, complete: false }
      }
      reportCombatPowerDiagnostic(label, null)
      return { powers, complete: true }
    } catch (error) {
      reportCombatPowerDiagnostic(label, label + ' power list access failed: ' + readErrorMessage(error))
      return { powers: null, complete: false }
    }
  }

  // v0.115 Flaaax/STS2-source @ 838dbced3bf16b02201c549e485af8ba032b5f57:
  // PlayerCombatState._pets is the actual backing list behind Player.Osty.
  // Never pick the first Osty from combat allies: co-op can have several.
  const readOsty = (localPlayer: Player, combatState: PlayerCombatState | null): RawOstyState => {
    try {
      if (!combatState) return { status: 'unknown' }
      // Only a missing native member is a compatibility fallback. Once the
      // member has materialized in this reader process, even a later missing
      // member is a fault, not permission to stop verifying an observed field.
      let nativePets: unknown
      try {
        nativePets = combatState.unsafe('_pets')
        ostyPetsAccessorObserved = true
      } catch (error) {
        const missingMember = /^reading member '_pets' on [^:]+: No such property(?:[: ]+_pets)?\.?$/i.test(readErrorMessage(error))
        return { status: !ostyPetsAccessorObserved && missingMember ? 'unobserved' : 'unknown' }
      }
      if (!nativePets || typeof nativePets !== 'object') return { status: 'unknown' }
      const list = new List(nativePets, Creature)
      const version = list.version
      const count = list.number('_size')
      if (!Number.isSafeInteger(version) || count === null || !Number.isSafeInteger(count) || count < 0 || count > 128)
        return { status: 'unknown' }
      const ownerAddress = stableInstanceAddress(localPlayer.baseAddress)
      const items = count > 0 ? list.items : null
      let result: RawOstyState = { status: 'absent' }
      for (let i = 0; i < count; i++) {
        const pet = items?.at(i)
        if (!pet) return { status: 'unknown' }
        const identity = pet.Monster?.Id.Entry
        if (!identity) return { status: 'unknown' }
        if (identity !== 'OSTY') continue
        if (result.status === 'present' || stableInstanceAddress(pet.PetOwner?.baseAddress) !== ownerAddress)
          return { status: 'unknown' }
        const currentHp = pet._currentHp, maxHp = pet._maxHp, block = pet._block
        if (![currentHp, maxHp, block].every(value => Number.isSafeInteger(value) && value >= 0) || currentHp > maxHp)
          return { status: 'unknown' }
        const powers = readPowers(pet, 'Osty')
        if (!powers.complete || !powers.powers) return { status: 'unknown' }
        result = { status: 'present', currentHp, maxHp, block, powers: powers.powers }
      }
      if (list.version !== version || list.number('_size') !== count) return { status: 'unknown' }
      return result
    } catch { return { status: 'unknown' } }
  }

  const enemies: RawEnemiesState['enemies'] = []
  let enemiesComplete = true
  const enemyNodes = room.getEnemyNCreatures()
  // The pinned game model stores the ordered enemy list in CombatState._enemies.
  // This is the same list SpireNet's CombatHandler enumerates. The public
  // "Enemies" property does not exist on this game build.
  const orderedEnemies = room._visuals.CombatState._enemies
  const enemyListVersion = orderedEnemies.version
  const rawEnemyCount = orderedEnemies.number('_size')
  const enemyCount = rawEnemyCount !== null && Number.isInteger(rawEnemyCount) && rawEnemyCount >= 0
    ? rawEnemyCount
    : 0
  if (rawEnemyCount === null || !Number.isInteger(rawEnemyCount) || rawEnemyCount < 0) {
    enemiesComplete = false
  }
  let enemyItems: { at: (index: number) => any } | null = null
  try {
    enemyItems = orderedEnemies.items
  } catch {
    enemiesComplete = false
  }
  for (let index = 0; enemyItems && index < enemyCount; index++) {
    const entity = enemyItems.at(index)
    if (!entity) {
      enemiesComplete = false
      continue
    }
    const enemy = enemyNodes.find((candidate) => {
      try {
        return candidate.Entity.baseAddress === entity.baseAddress
      } catch {
        return false
      }
    })
    let instanceAddress: string
    try { instanceAddress = stableInstanceAddress(entity.baseAddress) } catch {
      enemiesComplete = false
      continue
    }
    const currentHp = readNumber(() => entity._currentHp)
    if (currentHp !== null && currentHp <= 0) continue
    let name = 'Enemy ' + (index + 1)
    let modelId: string | null = null
    const identityKey = 'Enemy ' + index + '@' + instanceAddress
    try {
      // Creature.ModelId is a computed getter in the game. The native Scry
      // member reader cannot invoke that getter. For enemies, the actual
      // model identity is MonsterModel.Id (an AbstractModel auto-property).
      modelId = entity.Monster!.Id.Entry
      reportEnemyIdentityDiagnostic(identityKey, null)
    } catch (error) {
      reportEnemyIdentityDiagnostic(
        identityKey,
        'Enemy ' + index + ' Creature.Monster.Id.Entry is unreadable: ' + readErrorMessage(error)
      )
    }
    try {
      name = entity.Name || modelId || name
    } catch {
      // The stable fallback name is enough to identify this target in the panel.
    }
    let intents: RawEnemiesState['enemies'][number]['intents'] = null
    let intentsComplete = false
    if (enemy) {
      try {
        intents = []
        intentsComplete = true
        for (const intent of enemy.getIntents()) {
          try {
            const type = intent._intent.className
            const isAttack = type.endsWith('SingleAttackIntent') || type.endsWith('MultiAttackIntent')
            intents.push({
              type,
              valueLabel: intent.getIntentLabelText(),
              // Repeats is a public game-model getter. DamageCalc is a delegate
              // and GetSingleDamage is a hook-aware method, neither of which the
              // Scry property reader can safely invoke.
              hitCount: isAttack ? readNumber(() => intent._intent.number('Repeats') as number) : null,
              damagePerHit: null,
              damageAlreadyModified: isAttack ? true : null,
              attackDataComplete: false
            })
          } catch {
            // Retain the successfully read prefix but never call it complete.
            intentsComplete = false
            break
          }
        }
      } catch {
        intents = null
        intentsComplete = false
      }
    }
    const powers = readPowers(entity, 'Enemy ' + index)
    enemies.push({
      id: 'enemy@' + instanceAddress,
      modelId,
      nextMoveId: readString(() => entity.Monster!.NextMove.StateId),
      name,
      currentHp,
      maxHp: readNumber(() => entity._maxHp),
      block: readNumber(() => entity._block),
      powers: powers.powers,
      powersComplete: powers.complete,
      intents,
      intentsComplete
    })
  }

  if (orderedEnemies.version !== enemyListVersion) enemiesComplete = false

  let player: RawEnemiesState['player'] = null
  try {
    const localPlayer = findLocalPlayer(context, run)
    if (localPlayer) {
      const creature = localPlayer.Creature
      const combatState = localPlayer.PlayerCombatState
      const powers = readPowers(creature, 'Player')
      const character = readString(() => localPlayer.getCharacterId())
      player = {
        energy: combatState
          ? readNumber(() => combatState._energy) ?? readNumber(() => combatState.Energy)
          : null,
        maxEnergy: readNumber(() => localPlayer.MaxEnergy),
        stars: combatState ? readNumber(() => combatState.Stars) : null,
        ...(['DEFECT', 'THE_DEFECT', 'ROBOT'].includes(character?.trim().toUpperCase() ?? '') ? { orbQueue: combatState?.observeDefectOrbQueue() ?? { status: 'unavailable' as const, queue: null } } : {}),
        ...(['FOOL', 'THE_FOOL'].includes(character?.trim().toUpperCase() ?? '') ? { arrows: combatState?.observeFoolArrowSlots() ?? { status: 'unavailable' as const, slots: null } } : {}),
        ...(['NECROBINDER', 'THE_NECROBINDER'].includes(character ?? '') ? { osty: readOsty(localPlayer, combatState) } : {}),
        currentHp: readNumber(() => creature._currentHp),
        maxHp: readNumber(() => creature._maxHp),
        block: readNumber(() => creature._block),
        powers: powers.powers,
        powersComplete: powers.complete
      }
    }
  } catch {
    // A partial player read is represented as unavailable fields, never fabricated values.
  }

  return {
    enemies,
    enemiesComplete,
    player,
    roundNumber: readNumber(() => room._visuals.CombatState.RoundNumber),
    isCombatInProgress: combatManager?.isInProgress() ?? null,
    currentSide: readNumber(() => room._visuals.CombatState.CurrentSide)
  }
}

export interface RawNGameState {
  /** combat | merchant | event | restSite | treasure | map | other, or null with no room. */
  roomType: string | null
  /**
   * The live class names behind `roomType` and the top overlay, so a screen
   * the game added that no reader knows can name itself (`screen_unrecognized`)
   * instead of silently showing nothing.
   */
  screen: { roomClass: string | null; overlayClass: string | null; overlayHandled: boolean }
  isMapOpen: boolean
  isTraveling: boolean
  isSubMenuOpen: boolean
  isGameOver: boolean
  capstoneScreen: boolean
  isInspectCardScreenOpen: boolean
  isInspectRelicScreenOpen: boolean
  /**
   * 0-based act index, or null when the run has no `_state` yet (loading, or
   * tearing down) or the read failed.
   *
   * Nullable on purpose: this used to fall back to 0, which made "act 1" and
   * "we don't know" the same value. Anything that compares acts across time —
   * "has this run progressed?", "is this the same run?" — reads a load-time 0
   * as a run that went backwards. Null cannot be mistaken for progress.
   */
  currentActIndex: number | null
  characterId: string | null
  /**
   * How many players this run has, from `RunState._players`, or null when the
   * run state was unreadable. 1 in singleplayer.
   *
   * Nullable rather than defaulted to 1 because "we could not read the list"
   * and "this is a solo run" have to stay distinguishable: a run recorded as
   * solo on a bad poll would be compared against the wrong cohort forever.
   * See `readPlayers` for the standing caveat about MP enumeration (Q3).
   */
  playerCount: number | null
  /** Character ids of the other players in the run; empty in singleplayer. */
  otherCharacterIds: string[]
  /**
   * The run's start timestamp in unix SECONDS, from `RunManager.Instance`, or
   * null when it could not be read. The nearest thing to a run id that exists
   * in memory — see `RunManager` in models.ts for what it is, what it is worth,
   * and what still has to be verified before it can be trusted as identity.
   */
  runStartTime: number | null
  /**
   * The game's own cumulative floor number (map points entered across all
   * acts), or null when unreadable. Monotonic within a run, and unlike a
   * counter of our own it does not depend on us having watched the run from
   * its first room.
   */
  totalFloor: number | null
}

/** Preserve read failure separately for the optional local map probe. The
 * normal renderer still treats unknown flags as false, unchanged. */
export type MapScreenFlagObservation = { open: boolean | null; traveling: boolean | null }
export function readMapScreenFlags(ui: NGlobalUi): MapScreenFlagObservation {
  const screen = safe(() => ui.MapScreen, null)
  return {
    open: screen ? safe(() => screen.IsOpen, null) : null,
    traveling: screen ? safe(() => screen.IsTraveling, null) : null
  }
}

/** Top-level UI/room state used to gate which overlays are visible. */
export function readNGameState(context: GodotContext, observeMapFlags?: (flags: MapScreenFlagObservation) => void): RawNGameState | null {
  const nGame = NGame.getInstance(context)
  const scene = nGame.getCurrentScene()
  if (!scene) return null
  if (scene.className !== NRun.ClassName) {
    // A positively identified non-run scene closes the map; missing scene
    // or global UI during a transition is unknown, not a budget reset.
    observeMapFlags?.({ open: false, traveling: false })
    return null
  }
  const run = scene as NRun
  const globalUi = run.GlobalUi
  if (!globalUi) return null
  const currentRoom = run.getCurrentRoom()

  let roomType: string | null = null
  const roomClass: string | null = currentRoom ? safe(() => currentRoom.className, null) : null
  if (roomClass === NCombatRoom.ClassName) roomType = 'combat'
  else if (currentRoom instanceof NMerchantRoom || isMerchantRoomClass(roomClass)) roomType = 'merchant'
  else if (roomClass && roomClass.endsWith('NEventRoom')) roomType = 'event'
  else if (roomClass === NRestSiteRoomClassName) roomType = 'restSite'
  else if (roomClass === NTreasureRoomClassName) roomType = 'treasure'
  else if (roomClass === NMapRoomClassName) roomType = 'map'
  else if (currentRoom) roomType = 'other'

  let isGameOver = false
  let topOverlay: IOverlayScreen | null = null
  for (const overlay of globalUi.Overlays._overlays) {
    // The overlay stack can hold an entry the game has already freed, and
    // reading its class dereferences null. Unknown class simply means "not the
    // game-over screen", which is the only thing being asked here.
    if (safe(() => overlay?.isNGameOverScreen() ?? false, false)) isGameOver = true
    if (overlay) topOverlay = overlay
  }
  const overlayClass = topOverlay ? safe(() => topOverlay.className, null) : null
  // Whether any reader here knows what to do with the top overlay. Mirrors the
  // branches in readVisibleItems plus game-over; anything else is a screen the
  // game added that we have never been taught (the v0.113 bundle picker was).
  const overlayHandled = topOverlay
    ? safe(
        () =>
          topOverlay.isNCardRewardSelectionScreen() ||
          topOverlay.isNChooseACardSelectionScreen() ||
          topOverlay.isNSimpleCardSelectScreen() ||
          topOverlay.isNCardGridSelectionScreen() ||
          topOverlay.isNGameOverScreen(),
        false
      )
    : true

  const inspectCard = safe(() => nGame.InspectCardScreen?.getControl()?.isVisible() ?? false, false)
  const inspectRelic = safe(
    () => nGame.InspectRelicScreen?.getControl()?.isVisible() ?? false,
    false
  )

  // One walk of the player list answers three questions at once: who we are,
  // how many of us there are, and who the others are. Unguarded, exactly as the
  // bare findLocalPlayer call it replaces — a throw here must keep costing the
  // whole nGame read (and raising the reader's error streak) rather than
  // degrading into a state that looks identical to standing on the main menu.
  const players = readPlayers(context, run)
  const localPlayer = players?.local ?? null
  const mapFlags = readMapScreenFlags(globalUi)
  observeMapFlags?.(mapFlags)

  return {
    roomType,
    screen: { roomClass, overlayClass, overlayHandled },
    isMapOpen: mapFlags.open === true,
    isTraveling: mapFlags.traveling === true,
    isSubMenuOpen: safe(() => globalUi.SubmenuStack.Stack._submenus.count > 0, false),
    isGameOver,
    capstoneScreen: safe(() => globalUi.CapstoneContainer.CurrentCapstoneScreen !== null, false),
    isInspectCardScreenOpen: inspectCard,
    isInspectRelicScreenOpen: inspectRelic,
    currentActIndex: safe(() => run._state?._currentActIndex ?? null, null),
    characterId: localPlayer ? safe(() => localPlayer.getCharacterId(), null) : null,
    playerCount: players?.count ?? null,
    otherCharacterIds: players?.otherCharacterIds ?? [],
    runStartTime: safe(() => RunManager.getInstance(context)?._startTime ?? null, null),
    totalFloor: safe(() => run._state?.getTotalFloor() ?? null, null)
  }
}

// ── offered items (card reward / merchant / ancient choice) ──────────────────

/** One offered item with a live, screen-fraction anchor computed from memory. */
export interface RawItem {
  kind: 'card' | 'relic' | 'potion' | 'choice'
  id: string | null
  /** Parent event ID for a normal event choice, when applicable. */
  contextId?: string
  cost?: number
  isHovered: boolean
  /**
   * Anchor as a fraction of the game window, expected by consumers to be the
   * item's centre. Control global positions for card and Skip rectangles are
   * top-left and require the half-size offset. A measured slot rectangle is
   * not necessarily the rendered card-art/hitbox transform (e.g. shop hover).
   */
  cx: number
  cy: number
  /** Item size as a fraction [0..1] of the game window (hitbox size). */
  w: number
  h: number
}

export interface RawVisibleItems {
  /**
   * cardReward   — genuine add-a-card reward (deck-additive)
   * chooseACard  — choose-a-card selection, e.g. from an event (deck-additive)
   * grid         — grid selection: removal / transform / upgrade / deck view
   *                (NOT additive — must not get "add to your deck" advice)
   * merchant     — shop stock · ancient — ancient event choices
   */
  source: 'cardReward' | 'chooseACard' | 'grid' | 'merchant' | 'ancient' | 'event' | 'campfire'
  items: RawItem[]
  /** Total reward holders, including hidden/unreadable choices during transitions. */
  rewardCardCount?: number
  /** Current gold, attached only to merchant screens. */
  gold?: number | null
}

/**
 * Normalise a control's global position + size to screen fractions. Mirrors the
 * original's getCanvasItemData: cx/cy are the item's global position over screen
 * size, w/h are the hitbox size over screen size.
 */
function itemFraction(
  screenSize: [number, number],
  control: any,
  hitbox: any,
  position?: [number, number]
): { cx: number; cy: number; w: number; h: number } {
  const pos = position ?? control.getGlobalPosition()
  const size = hitbox.getSize()
  return {
    cx: pos[0] / screenSize[0],
    cy: pos[1] / screenSize[1],
    w: size[0] / screenSize[0],
    h: size[1] / screenSize[1]
  }
}

/**
 * Reads whatever selectable items are currently on screen — the offered cards on
 * a reward/selection overlay, the merchant's stock, or an ancient event's
 * choices — each with a live position pulled from the scene tree. Returns null
 * when nothing selectable is showing. Only ids/positions/costs come from memory;
 * win-rate style stats are not available here (they need the stats HTTP API).
 */
export function readVisibleItems(context: GodotContext): RawVisibleItems | null {
  const nGame = NGame.getInstance(context)
  const scene = nGame.getCurrentScene()
  if (!scene || (scene as any).className !== NRun.ClassName) return null
  const run = scene as NRun
  const screenSize = run.GlobalUi?.getSize()
  if (!screenSize || !screenSize[0] || !screenSize[1]) return null

  // 1) Card-selection overlay on top. These are DISTINCT screens: only the reward
  // and choose-a-card screens are deck-additive; grid screens (removal / transform
  // / upgrade / deck view) are not and must not be scored as "add to your deck".
  const overlay = run.getCurrentOverlay()
  if (overlay) {
    let holders: NGridCardHolder[] | null = null
    let source: RawVisibleItems['source'] = 'cardReward'
    let isGrid = false
    if (process.env['SPECTRA_DEBUG']) {
      // The overlay's own class, so a wrong `source` can be traced to the game
      // rather than guessed at from the symptom.
      console.log(`[reader] overlay class: ${safe(() => overlay.className, '?')}`)
    }
    if (overlay.isNCardRewardSelectionScreen()) {
      holders = overlay.asNCardRewardSelectionScreen()._cardRow.getCardHolders()
      source = 'cardReward'
    } else if (overlay.isNChooseACardSelectionScreen()) {
      holders = overlay.asNChooseACardSelectionScreen()._cardRow.getCardHolders()
      source = 'chooseACard'
    } else if (overlay.isNSimpleCardSelectScreen()) {
      // Must precede the grid branch: this screen has a `_grid` and would
      // otherwise be swallowed by it and treated as non-additive.
      holders = overlay.asNCardGridSelectionScreen()._grid.getCardHolders()
      source = 'chooseACard'
      isGrid = true
    } else if (overlay.isNCardGridSelectionScreen()) {
      holders = overlay.asNCardGridSelectionScreen()._grid.getCardHolders()
      source = 'grid'
      isGrid = true
    }
    if (holders) {
      const items: RawItem[] = []
      for (const holder of holders) {
        const control = holder.getControl()
        if (!control.isVisible()) continue
        // Grid screens carry not-yet-laid-out holders at local [0,0]; skip them so
        // their tips don't stack in the top-left corner (mirrors the original).
        if (isGrid) {
          const local = safe(() => control.getPosition() as [number, number], [0, 0])
          if (local[0] === 0 && local[1] === 0) continue
        }
        // The holder Control is sized to the visible card-art region, not the
        // full card. Anchoring badges to it puts them across the artwork. The
        // holder's dedicated hitbox follows the complete selectable card frame,
        // so use its own global position AND size as the badge/card rectangle.
        const cardHitbox = holder._hitbox
        const hitboxControl = cardHitbox.getControl()
        // Godot Control positions are top-left. RawItem/Sts2StatPanel anchors
        // are centres, so convert the full hitbox rect before sending it on.
        // Use the wrapper's tree-walk position instead of the cached global
        // transform, which can lag behind cards moved by the reward animation.
        const position = cardHitbox.computeGlobalPosition(screenSize)
        const bounds = itemFraction(screenSize, hitboxControl, hitboxControl, position)
        const cx = bounds.cx + bounds.w / 2
        const cy = bounds.cy + bounds.h / 2
        const { w, h } = bounds
        items.push({
          kind: 'card',
          id: safe(() => holder._baseCard.Id.Entry, null),
          isHovered: safe(() => holder._isHovered, false),
          cx,
          cy,
          w,
          h
        })
      }
      if (source === 'cardReward') {
        const skip = overlay.asNCardRewardSelectionScreen().getSkipButton()
        if (skip) {
          const control = skip.getControl()
          if (control.isVisible()) {
            const pos = skip.computeGlobalPosition(screenSize)
            const { cx, cy, w, h } = itemFraction(screenSize, control, control, pos)
            items.push({
              kind: 'choice',
              id: 'SKIP',
              isHovered: safe(() => skip._isHovered, false),
              // computeGlobalPosition is the button's top-left; panels use centres.
              cx: cx + w / 2,
              cy: cy + h / 2,
              w,
              h
            })
          }
        }
      }
      return { source, items, ...(source === 'cardReward' ? { rewardCardCount: holders.length } : {}) }
    }
  }

  // 2) Merchant room stock.
  const room = run.getCurrentRoom()
  if (room instanceof NMerchantRoom) {
    const inv = (room as NMerchantRoom).Inventory
    if (!inv.IsOpen) return { source: 'merchant', items: [] }
    const items: RawItem[] = []
    for (const slot of [...inv.getCharacterCardSlots(), ...inv.getColorlessCardSlots()]) {
      const id = safe(() => slot.getCardId(), null)
      if (!id) continue
      const control = slot.getControl()
      if (!control.isVisible()) continue
      const { cx, cy, w, h } = itemFraction(screenSize, control, control)
      // The measured slot position is top-left; card badge panels consume centres.
      items.push({ kind: 'card', id, cost: safe(() => slot.getCost(), undefined), isHovered: safe(() => slot._isHovered, false), cx: cx + w / 2, cy: cy + h / 2, w, h })
    }
    for (const slot of inv.getRelicSlots()) {
      const id = safe(() => slot.getRelicId(), null)
      if (!id) continue
      const control = slot.getControl()
      if (!control.isVisible()) continue
      const pos = slot.computeGlobalPosition(screenSize)
      const { cx, cy, w, h } = itemFraction(screenSize, control, slot._hitbox.getControl(), pos)
      items.push({ kind: 'relic', id, cost: safe(() => slot.getCost(), undefined), isHovered: safe(() => slot._isHovered, false), cx, cy, w, h })
    }
    for (const slot of inv.getPotionSlots()) {
      const id = safe(() => slot.getPotionId(), null)
      if (!id) continue
      const control = slot.getControl()
      if (!control.isVisible()) continue
      const pos = slot.computeGlobalPosition(screenSize)
      const { cx, cy, w, h } = itemFraction(screenSize, control, slot._hitbox.getControl(), pos)
      items.push({ kind: 'potion', id, cost: safe(() => slot.getCost(), undefined), isHovered: safe(() => slot._isHovered, false), cx, cy, w, h })
    }
    const gold = safe(() => findLocalPlayer(context, run)?.Gold ?? null, null)
    return { source: 'merchant', items, gold }
  }

  // 3) Ancient and normal event choices.
  if (room instanceof NEventRoom) {
    const eventRoom = room as NEventRoom
    const ancient = eventRoom.getAncientLayout()
    const layout = ancient ?? eventRoom.getEventLayout()
    if (layout) {
      const containerPos = layout._optionsContainer.computeGlobalPosition(screenSize)
      const items: RawItem[] = []
      for (const button of layout.getOptionButtons()) {
        const control = button.getControl()
        if (!control.isVisible()) continue
        if (safe(() => button.Option.IsProceed, false)) continue
        const local = control.getPosition()
        const pos: [number, number] = [containerPos[0] + local[0], containerPos[1] + local[1]]
        const { cx, cy, w, h } = itemFraction(screenSize, control, control, pos)
        items.push({
          kind: 'choice',
          id: safe(() => button.Option.getChoiceId(), null),
          contextId: ancient ? undefined : safe(() => button.Option.getEventId(), undefined),
          isHovered: safe(() => button._isHovered, false),
          cx,
          cy,
          w,
          h
        })
      }
      return { source: ancient ? 'ancient' : 'event', items }
    }
  }

  if (room && safe(() => room.className, '') === NRestSiteRoomClassName) {
    const restSite = room.cast(NRestSiteRoom)
    const items: RawItem[] = []
    for (const button of restSite.getOptionButtons()) {
      const control = button.getControl()
      if (!control.isVisible()) continue
      const pos = button.computeGlobalPosition(screenSize)
      const { cx, cy, w, h } = itemFraction(screenSize, control, control, pos)
      items.push({
        kind: 'choice',
        id: safe(() => button.Option.OptionId, null),
        isHovered: safe(() => button._isHovered, false),
        cx,
        cy,
        w,
        h
      })
    }
    return { source: 'campfire', items }
  }

  return null
}

// ── the game's own hover tips ────────────────────────────────────────────────

/**
 * A rectangle over the game window in screen fractions [0..1]. Unlike `RawItem`,
 * whose cx/cy is a CENTRE, x/y here is the TOP-LEFT corner — that is what the
 * tip controls report and what an overlap test wants.
 */
export interface RawRect {
  x: number
  y: number
  w: number
  h: number
}

/** Where the GAME is currently drawing its own popups. */
export interface RawHoverTips {
  /**
   * The tip dictionary's `_version`. Only useful as a cheap "did the set of
   * live tips change" signal; null when it could not be read.
   */
  version: number | null
  /** Keyword / relic / effect tips, stacked vertically beside the hovered thing. */
  text: RawRect[]
  /** The enlarged card preview the game shows beside a hovered card. */
  card: RawRect[]
  /**
   * True when this read is known to be INCOMPLETE rather than empty: the game
   * was mutating the tip dictionary as we walked it, so no rectangles came back
   * and none of them can be trusted to mean "there is nothing there".
   *
   * The same distinction `RawPileState.deckPartial` draws, for the same reason.
   * A torn walk and a quiet screen both produce zero rectangles, and treating
   * the first as the second would have the panel confidently place itself where
   * a tooltip it failed to see is sitting. Consumers hold their last known-good
   * placement through a partial poll instead of acting on it.
   */
  partial: boolean
  /**
   * Null when the read worked — including when it worked and the game simply
   * had no tips up. Otherwise the step that failed and what it saw.
   *
   * This exists because empty and broken were indistinguishable from outside:
   * both produced no rectangles, so a log line saying "no tips" was true of a
   * working reader on a quiet screen AND of a reader that could not find the
   * game's dictionary at all. Carrying the reason over the wire — rather than
   * only logging it in the child — means the one line the provider prints is
   * the whole answer.
   */
  diag: string | null
}

/**
 * Read the rectangles the game's own hover tips occupy.
 *
 * Ported from the original companion's `ScrySts2HoverTips` (decomp/scry:10122-
 * 10210), which existed for exactly the reason we need it: its stat tip had to
 * be placed somewhere that did not cover the game's explanation of the item
 * being hovered. The margin fudges below are its numbers, kept because they
 * describe the game's art, not our layout — the tip frames carry a few pixels
 * of transparent border that would otherwise read as occupied space.
 *
 * Never throws and never returns null: a failure reports itself in `diag` and
 * yields no rectangles, and the renderer treats "no rectangles" as "place the
 * panel the way you always did". A build that renames these fields costs us
 * the improvement and nothing else — but it says so.
 */
/**
 * Consecutive polls whose dictionary walk came back torn, and the running total.
 *
 * The only state in this file, and deliberately so: "has this been failing the
 * whole time or did it just blink?" cannot be answered from a single poll, and
 * that question is the entire difference between a mismatch worth reporting and
 * a race worth ignoring.
 */
let tornStreak = 0
let tornWalks = 0

/**
 * How many consecutive torn walks before it stops being a race and starts being
 * a mismatch. Four polls is a full second at the reader's cadence — orders of
 * magnitude longer than a dictionary rehash, and short enough that a genuine
 * layout break still names itself within a second of the first hover.
 */
const TORN_TOLERANCE = 4

/** True at 1, 10, 100, … — for logging a rate without logging every instance. */
function isMilestone(n: number): boolean {
  return n > 0 && Math.log10(n) % 1 === 0
}

export function readHoverTips(context: GodotContext): RawHoverTips {
  const tips: RawHoverTips = { version: null, text: [], card: [], partial: false, diag: null }
  const fail = (step: string, detail: string): RawHoverTips => {
    tips.diag = `${step}: ${detail}`
    hoverDbg(tips.diag)
    return tips
  }

  let failure: string | null = null
  const dict = NHoverTipSet.getActive(context, (step, detail) => {
    failure = `${step}: ${detail}`
  })
  if (!dict) return fail('getActive', failure ?? 'returned null with no reason')

  const screen = safe(() => NGame.getInstance(context).getSize(), null)
  if (!screen || !screen[0] || !screen[1]) {
    return fail('screenSize', `NGame control size is ${screen ? screen.join('x') : 'unreadable'}`)
  }

  tips.version = safe(() => dict.version, null)
  const count = safe(() => dict.count, -1)
  let sets: NHoverTipSet[] = []
  let threw: string | null = null
  try {
    sets = dict.values()
  } catch (err) {
    threw = err instanceof Error ? err.message : String(err)
  }
  const walk = dict.lastWalk

  // An empty dictionary is the normal state — the game has no tips up most of
  // the time. A walk that THREW, or one that claimed entries and yielded none,
  // is something else, and which something else depends only on whether it
  // persists: the game rehashing the dictionary under us produces exactly this
  // for a poll or two, while a field-layout mismatch produces it forever.
  //
  // Both incomplete cases go through the SAME streak. They used to diverge —
  // the throw returned a hard failure immediately while the empty-but-counted
  // case was allowed a second chance — which meant a single unlucky poll during
  // a rehash was reported as a permanent layout break. A throw is evidence of
  // the same kind and gets the same benefit of the doubt.
  if (sets.length === 0 && (threw || count > 0)) {
    tornWalks++
    if (++tornStreak < TORN_TOLERANCE) {
      tips.partial = true
      // Counted, not announced: once per order of magnitude, so a persistent
      // background rate stays visible without a line per poll.
      if (isMilestone(tornWalks)) {
        hoverDbg(
          `transient incomplete walk (${threw ?? `count=${count} yielded nothing`}) · ` +
            `${tornWalks} so far`
        )
      }
      return tips
    }
    return fail(
      'values',
      `${threw ?? `count=${count} yielded no entries`} · ` +
        `slots read=${walk.slots} failed=${walk.failed} · persisted for ` +
        `${tornStreak} consecutive polls — a layout mismatch, not tearing`
    )
  }

  tornStreak = 0

  if (walk.failed > 0) {
    // Not a failure: individual struct slots can be unreadable while the live
    // entries beside them come back fine. Worth one line, because a walk that
    // is quietly losing most of its slots is a layout question in waiting.
    hoverDbg(`${walk.failed} of ${walk.slots} entry slot(s) unreadable, ${walk.yielded} yielded`)
  }

  if (sets.length === 0) {
    // Version deliberately left out of this line: it changes constantly, and
    // the dedupe is by message, so including it would print a fresh copy of
    // "nothing here" forever and bury the line that matters.
    hoverDbg(`ok, dictionary reachable, no tip sets (count=${count})`)
    return tips
  }

  let containers = 0
  for (const set of sets) {
    if (!set) continue

    const textContainer = safe(() => set._textHoverTipContainer, null)
    if (textContainer) {
      containers++
      // One walk for the container, then each child's LOCAL offset added to it:
      // the children are laid out by the flow container, so their own global
      // transforms are the ones most likely to be a frame stale.
      const base = safe(() => textContainer.computeGlobalPosition(screen), null)
      const nodes = safe(() => textContainer.getChildNodes(), null)
      if (!base) drop('text', 'base', 'computeGlobalPosition failed on the container')
      if (!nodes) drop('text', 'children', 'child-node walk threw')
      else if (nodes.length === 0) drop('text', 'children', 'container has no child nodes')
      if (base && nodes) {
        for (let i = 0; i < nodes.length; i++) {
          const box = measureTip(nodes[i], base, 1, (why, detail) =>
            drop('text', why, `child#${i} ${detail}`)
          )
          // Adjust for uneven tooltip margins (the original's constants).
          if (box) tips.text.push(toFraction(box, screen, 10.5, 3.5))
        }
      }
    }

    const cardContainer = safe(() => set._cardHoverTipContainer, null)
    if (cardContainer) {
      containers++
      const base = safe(() => cardContainer.computeGlobalPosition(screen), null)
      const size = safe(() => cardContainer.getSize(), null)
      if (!base) {
        drop('card', 'base', 'computeGlobalPosition failed on the container')
      } else if (size && size[0] > 0 && size[1] > 0) {
        tips.card.push(
          toFraction({ x0: base[0], y0: base[1], x1: base[0] + size[0], y1: base[1] + size[1] }, screen, 11, 5)
        )
      } else {
        // The container itself is an unsized wrapper sitting at its parent's
        // origin — confirmed live, 0x0 at 0,0 with one child — so its zero size
        // means "look lower", not "nothing here".
        const kids = safe(() => cardContainer.getChildNodes(), null)
        if (!kids || kids.length === 0) {
          drop(
            'card',
            !size ? 'size-err' : 'zero-size',
            `size=${size ? size.join('x') : 'THREW'} with no children to descend into`
          )
        } else {
          const box = union(
            kids.map((kid: any, i: number) =>
              measureTip(kid, base, 1, (why, detail) => drop('card', why, `child#${i} ${detail}`))
            )
          )
          if (box) tips.card.push(toFraction(box, screen, 11, 5))
        }
      }
    }
  }
  hoverDbg(
    `ok, ${sets.length} tip set(s), ${containers} container(s) → ` +
      `${tips.text.length} text + ${tips.card.length} card rects`
  )
  return tips
}

/** A rectangle in absolute game pixels, as two corners. */
interface PxBox {
  x0: number
  y0: number
  x1: number
  y1: number
}

/**
 * How deep below a container to look for geometry, counting its direct children
 * as depth 1.
 *
 * The container's own children are what the evidence demanded —
 * `_cardHoverTipContainer` reads 0x0 at its parent's origin with a single child
 * holding the actual card preview — and depth 2 is one level of slack for that
 * same pattern repeating. It costs a handful of reads on a path that only runs
 * while something is hovered. Deeper than that would be guessing at a tree we
 * have not seen.
 */
const MAX_TIP_DESCENT = 2

/**
 * The box a tip node occupies, in game pixels, relative to `base`.
 *
 * A zero size here does not mean "nothing is drawn": the containers in this
 * tree are frequently unsized wrappers sitting at their parent's origin, with
 * the real geometry one level down. So an empty box is a reason to look lower
 * before it is a reason to give up.
 *
 * The UNION of the sized descendants is returned rather than the first one. A
 * wrapper may hold a frame and its shadow as siblings, and for the one thing
 * these rectangles are used for — keeping our panel off the game's tooltip — a
 * rectangle slightly too large is the harmless direction to be wrong in, while
 * picking the wrong single child is not.
 */
function measureTip(
  node: any,
  base: [number, number],
  depth: number,
  drop: (why: string, detail: string) => void
): PxBox | null {
  // Cast per node, not across a list: one non-Control sibling must cost one tip
  // rather than every tip beside it.
  const control = safe(() => node.castControl(), null)
  if (!control) {
    drop('not-control', `depth ${depth}: not castable to a Control`)
    return null
  }
  const pos = safe(() => control.getPosition() as [number, number], null)
  if (!pos) {
    drop('pos-err', `depth ${depth}: getPosition threw`)
    return null
  }
  const size = safe(() => control.getSize() as [number, number], null)
  if (!size) {
    drop('size-err', `depth ${depth}: getSize threw`)
    return null
  }
  const x0 = base[0] + pos[0]
  const y0 = base[1] + pos[1]
  if (size[0] > 0 && size[1] > 0) return { x0, y0, x1: x0 + size[0], y1: y0 + size[1] }

  if (depth >= MAX_TIP_DESCENT) {
    drop('zero-size', `depth ${depth}: 0x0 with no descent budget left`)
    return null
  }
  const children = safe(() => node.getChildren(), null)
  if (!children || children.length === 0) {
    drop('zero-size', `depth ${depth}: 0x0 with no children to descend into`)
    return null
  }
  const box = union(children.map((child: any) => measureTip(child, [x0, y0], depth + 1, drop)))
  if (!box) {
    drop('zero-size', `depth ${depth}: 0x0 and all ${children.length} child(ren) were unusable`)
  }
  return box
}

/** The smallest box containing every box given; null when none survived. */
function union(boxes: Array<PxBox | null>): PxBox | null {
  let result: PxBox | null = null
  for (const box of boxes) {
    if (!box) continue
    result = result
      ? {
          x0: Math.min(result.x0, box.x0),
          y0: Math.min(result.y0, box.y0),
          x1: Math.max(result.x1, box.x1),
          y1: Math.max(result.y1, box.y1)
        }
      : box
  }
  return result
}

/**
 * Absolute game pixels to screen fractions, less the tip art's transparent
 * border (the original's per-container constants) so the frame's margin does
 * not read as occupied space. Clamped at zero: a rectangle smaller than its own
 * margin would otherwise invert.
 */
function toFraction(
  box: PxBox,
  screen: [number, number],
  marginW: number,
  marginH: number
): RawRect {
  return {
    x: box.x0 / screen[0],
    y: box.y0 / screen[1],
    w: Math.max(0, box.x1 - box.x0 - marginW) / screen[0],
    h: Math.max(0, box.y1 - box.y0 - marginH) / screen[1]
  }
}

/**
 * Report why a candidate rectangle was thrown away, once per distinct reason.
 *
 * Counting the rectangles that survived could never explain the ones that did
 * not, and the plausible causes are not variations of one fault: a tip that has
 * not been laid out yet is a transient worth waiting out, a child that will not
 * cast to a Control is a wrong assumption about the container's contents, and a
 * read that throws is a wrong member path. Only the reason separates them.
 */
function drop(kind: 'text' | 'card', why: string, detail: string): void {
  hoverDbg(`${kind} dropped [${why}]: ${detail}`)
}

/** Failure signatures already logged, so one bad hover does not spam the log. */
const hoverSeen = new Set<string>()

/**
 * Log a hover-tip step ONCE per distinct message. The poll runs four times a
 * second and a shape mismatch is identical on every one of them, so an
 * unthrottled line would bury the answer under thousands of copies of itself.
 */
function hoverDbg(message: string): void {
  if (!process.env['SPECTRA_DEBUG']) return
  if (hoverSeen.has(message)) return
  if (hoverSeen.size > 64) hoverSeen.clear()
  hoverSeen.add(message)
  console.log(`[reader] hoverTips ${message}`)
}

/** The running game's build version, used to fetch matching card metadata. */
export function readGameVersion(context: GodotContext): string | null {
  const mgr = ReleaseInfoManager.getInstance(context)
  if (!mgr) return null
  try {
    return mgr.ReleaseInfo.Version
  } catch {
    return null
  }
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}
