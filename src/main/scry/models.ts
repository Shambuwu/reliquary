/**
 * StS2 scene-tree model classes, ported from the original companion's scry
 * bundle (decomp/scry). Each class wraps a live .NET/Godot object and exposes
 * the fields the readers walk. Only the subset needed to drive the implemented
 * overlays (deck tracker + attack summary + overlay gating) is ported here.
 *
 * Class/field names must match the game exactly — they are read out of process
 * memory by the native module, so these strings are the real contract.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import {
  Dictionary,
  List,
  ScryError,
  ScryObject,
  ScryGodotObject,
  Stack,
  getValid,
  getValidOrNull,
  probeFields
} from './scryObject'
import type { IroncladRelicKey, IroncladRelicObservation } from '../../shared/ironcladRelicState'
import type { GodotContext } from './godot'
import { readPlayerNetId, readLocalNetId, type NetId } from './playerNetId'
import type { DefectOrbQueueObservation } from '../../shared/defectOrbQueue'
import type { FoolArrowSlot, FoolArrowSlotsObservation } from '../../shared/foolArrowSlots'

// ── card models ────────────────────────────────────────────────────────────

export class ModelId extends ScryObject {
  get Entry(): string {
    return this.string('Entry') as string
  }
}

export class AbstractModel extends ScryObject {
  get Id(): ModelId {
    return new ModelId(this.object('Id'))
  }
}

const LOCAL_COST_ABSOLUTE = 1

export class LocalCostModifier extends ScryObject {
  get Amount(): number {
    return this.number('Amount') as number
  }
  get Type(): number {
    return this.number('Type') as number
  }
  get IsReduceOnly(): boolean {
    return this.boolean('IsReduceOnly') as boolean
  }
  modify(cost: number): number {
    const amount = this.Amount
    const type = this.Type
    if (type === LOCAL_COST_ABSOLUTE) {
      return this.IsReduceOnly ? Math.min(cost, amount) : amount
    }
    if (type !== 2) throw new Error('Unknown local cost modifier type')
    return this.IsReduceOnly ? Math.min(cost, cost + amount) : cost + amount
  }
}

export class CardEnergyCost extends ScryObject {
  get _base(): number {
    return this.number('_base') as number
  }
  get Canonical(): number {
    return this.number('Canonical') as number
  }
  get CostsX(): boolean {
    return this.boolean('CostsX') as boolean
  }
  get _localModifiers(): List<LocalCostModifier> {
    return new List(this.object('_localModifiers'), LocalCostModifier)
  }
  getCurrentCost(): number {
    let cost = this._base
    // Match GetWithModifiers(Local): X costs and negative sentinels bypass locals.
    if (cost < 0 || this.CostsX) return Math.max(0, cost)
    const modifiers = this._localModifiers
    const version = modifiers.version
    for (const modifier of modifiers) {
      if (!modifier) throw new Error('Unreadable local cost modifier')
      cost = modifier.modify(cost)
    }
    if (modifiers.version !== version) throw new Error('Local cost modifiers changed during read')
    return Math.max(0, cost)
  }
}

export class CardModifierModel extends AbstractModel {
  // EnchantmentModel and AfflictionModel both store Amount in _amount.
  // Their inherited computed getters are not exposed reliably by native Scry.
  get Amount(): number {
    return this.number('_amount') as number
  }
  // Only enchantments have Status; afflictions never read this member.
  get Status(): number {
    return this.number('_status') as number
  }
}

/** Optional observations of Regent-specific mutable card data. Null is unreadable,
 * never an assumed cost or damage. These values exclude global cost/damage hooks. */
export interface RegentCardObservation {
  baseStarCost: number | null
  localStarCost: number | null
  lastStarsSpent: number | null
  forgeDamage: number | null
  forgeRepeats: number | null
}

function observedInt(read: () => number | null, min: number): number | null {
  try {
    const n = read()
    return n !== null && Number.isSafeInteger(n) && n >= min && n <= 0x7fffffff ? n : null
  } catch { return null }
}

export interface CardReplayObservation {
  baseReplayCount: number | null
  extraReplayThisTurn: number | null
}

export interface GeneticBlockObservation {
  current: number
  increased: number
}

export class CardModel extends AbstractModel {
  observeGeneticBlock(): GeneticBlockObservation | null {
    const current = observedInt(() => this.number('_currentBlock'), 1)
    const increased = observedInt(() => this.number('_increasedBlock'), 0)
    // Both saved fields must be stable in the same read window. Without a live
    // native capture, absence cannot be distinguished reliably from a torn read.
    if (current === null || increased === null ||
        current !== observedInt(() => this.number('_currentBlock'), 1) ||
        increased !== observedInt(() => this.number('_increasedBlock'), 0)) return null
    return { current, increased }
  }

  /** Pinned v0.115 CardModel's own mutable counters (not enchantment or global replay hooks). */
  observeReplayCounts(): CardReplayObservation {
    const base = observedInt(() => this.number('_baseReplayCount'), 0)
    const extra = observedInt(() => this.number('_extraReplayThisTurn'), 0)
    return {
      baseReplayCount: base !== null && base === observedInt(() => this.number('_baseReplayCount'), 0) ? base : null,
      extraReplayThisTurn: extra !== null && extra === observedInt(() => this.number('_extraReplayThisTurn'), 0) ? extra : null
    }
  }

  /**
   * v0.115 CardModel.CurrentStarCost uses the most recent TemporaryCardCost
   * (local only), preserving a negative no-star sentinel when set to zero.
   * Do not substitute CanonicalStarCost for an uninitialized backing field,
   * and do not call the computed getter or simulate global modifiers.
   */
  observeRegentState(id: string): RegentCardObservation {
    const observation: RegentCardObservation = {
      baseStarCost: null, localStarCost: null, lastStarsSpent: null,
      forgeDamage: null, forgeRepeats: null
    }
    try {
      if (this.boolean('_starCostSet') === true) {
        const base = observedInt(() => this.number('_baseStarCost'), -1)
        if (base !== null) {
          observation.baseStarCost = base
          const temporary = new List(this.object('_temporaryStarCosts'), ScryObject)
          const version = temporary.version
          const count = temporary.length
          if (Number.isSafeInteger(count) && count >= 0 && count <= 1024) {
            const last = count === 0 ? null : temporary.at(count - 1)
            const override = last ? observedInt(() => last.number('Cost'), 0) : null
            if (temporary.version === version && temporary.length === count &&
              this.boolean('_starCostSet') === true &&
              this.number('_baseStarCost') === base) {
              if (count === 0) observation.localStarCost = base
              else if (override !== null) observation.localStarCost = override === 0 && base < 0 ? base : override
            } else {
              // A changing cost must not be sent as a stale known base value.
              observation.baseStarCost = null
            }
          }
        }
      }
    } catch {
      // A torn or unreadable local state does not become an observed cost.
      observation.baseStarCost = null
      observation.localStarCost = null
    }
    observation.lastStarsSpent = observedInt(() => this.number('_lastStarsSpent'), 0)
    if (id === 'SOVEREIGN_BLADE') {
      // Exact mutable decimal fields on v0.115 SovereignBlade, updated by
      // AddDamage/SetRepeats. Only send losslessly readable integral values.
      // Native decimal boxes are not guessed or coerced.
      const damage = observedInt(() => this.number('_currentDamage'), 0)
      const repeats = observedInt(() => this.number('_currentRepeats'), 0)
      if (damage !== null && damage === observedInt(() => this.number('_currentDamage'), 0)) observation.forgeDamage = damage
      if (repeats !== null && repeats === observedInt(() => this.number('_currentRepeats'), 0)) observation.forgeRepeats = repeats
    }
    return observation
  }

  get _currentUpgradeLevel(): number {
    return this.number('_currentUpgradeLevel') as number
  }
  get _energyCost(): CardEnergyCost | null {
    const value = this.object('_energyCost', true)
    return value ? new CardEnergyCost(value) : null
  }
  get Enchantment(): CardModifierModel | null {
    const value = this.object('Enchantment', true)
    return value ? new CardModifierModel(value) : null
  }
  get Affliction(): CardModifierModel | null {
    const value = this.object('Affliction', true)
    return value ? new CardModifierModel(value) : null
  }
  get _deckVersion(): AbstractModel | null {
    const value = this.object('_deckVersion', true)
    return value ? new AbstractModel(value) : null
  }
  // Auto-property backing fields, constant per card id. `_energyCost` is
  // created lazily, so a deck card that has never been in combat has none;
  // these are what the card *is*, readable either way.
  get CanonicalEnergyCost(): number {
    return this.number('CanonicalEnergyCost') as number
  }
  get Type(): number {
    return this.number('Type') as number
  }
  get Rarity(): number {
    return this.number('Rarity') as number
  }
  /** The card pool it belongs to (`FOOL_CARD_POOL`, `CURSE_CARD_POOL`, …). */
  get _pool(): AbstractModel | null {
    const value = this.object('_pool', true)
    return value ? new AbstractModel(value) : null
  }
}

// ── combat piles / creatures ─────────────────────────────────────────────────

export class CardPile extends ScryObject {
  get _cards(): List<CardModel> {
    return new List(this.object('_cards'), CardModel)
  }
}

/** OrbModel.Id and OrbQueue.Capacity are auto-properties in v0.115;
 * the ordered occupied slots are physically stored in OrbQueue._orbs. */
class LiveOrbModel extends AbstractModel {
  override get Id(): ModelId {
    try { return super.Id }
    catch { return new ModelId(this.object('<Id>k__BackingField')) }
  }
}

function missingOrbMember(error: unknown): boolean {
  return /no such (?:member|property)|not found/i.test(String(error))
}

/** The pinned source declares both members as auto-properties. Some native
 * wrappers surface only the generated field. Treat a truly absent shape as
 * unavailable, but do not hide a memory-access failure as absent. */
function readOrbAutoProperty(owner: ScryObject, key: string): unknown {
  let firstFailure: unknown
  try {
    const value = owner.field(key, true)
    if (value !== null) return value
  } catch (error) {
    if (!missingOrbMember(error)) firstFailure = error
  }
  try {
    const value = owner.field('<' + key + '>k__BackingField', true)
    if (value !== null) return value
  } catch (error) {
    if (!missingOrbMember(error)) throw error
  }
  if (firstFailure) throw firstFailure
  return null
}

class LiveOrbQueue extends ScryObject {
  private capacity(): unknown { return readOrbAutoProperty(this, 'Capacity') }

  observe(): DefectOrbQueueObservation {
    const unavailable = { status: 'unavailable', queue: null } as const
    const incomplete = { status: 'incomplete', queue: null } as const
    let capacity: unknown
    let rawList: unknown
    try { capacity = this.capacity() } catch { return incomplete }
    if (capacity === null) return unavailable
    // A readable but malformed value is not a valid zero/default.
    if (typeof capacity !== 'number' || !Number.isInteger(capacity) || capacity < 0 || capacity > 10) return incomplete
    try { rawList = this.field('_orbs', true) }
    catch (error) {
      // No observed list may mean the native wrapper cannot expose this
      // source-confirmed field. A torn read, however, must be retried.
      return missingOrbMember(error) ? unavailable : incomplete
    }
    if (rawList === null) return unavailable
    if (typeof rawList !== 'object') return incomplete
    try {
      const list = new List(rawList, LiveOrbModel)
      const version = list.version
      const count = list.number('_size')
      if (!Number.isSafeInteger(version) || count === null || !Number.isInteger(count) ||
          count < 0 || count > capacity || list.length !== count) return incomplete
      const ids: string[] = []
      const items = count > 0 ? list.items : null
      for (let i = 0; i < count; i++) {
        const orb = items?.at(i)
        if (!orb) return incomplete
        ids.push(orb.Id.Entry)
      }
      // A capacity-only change need not update List._version. Fence both,
      // and reject a count that moved even if its version appears unchanged.
      if (list.version !== version || list.number('_size') !== count || this.capacity() !== capacity) return incomplete
      // The unpacked reader must stay self-contained; main independently validates its IPC payload.
      if (ids.some(id => typeof id !== 'string' || id.length === 0 || id.trim() !== id)) return incomplete
      return { status: 'observed', queue: { capacity, ids } }
    } catch { return incomplete }
  }
}

export class PlayerCombatState extends ScryObject {
  get Hand(): CardPile {
    return new CardPile(this.object('Hand'))
  }
  get DrawPile(): CardPile {
    return new CardPile(this.object('DrawPile'))
  }
  get DiscardPile(): CardPile {
    return new CardPile(this.object('DiscardPile'))
  }
  get ExhaustPile(): CardPile {
    return new CardPile(this.object('ExhaustPile'))
  }
  get PlayPile(): CardPile {
    return new CardPile(this.object('PlayPile'))
  }
  get Stars(): number {
    return this.number('_stars') as number
  }
  observeDefectOrbQueue(): DefectOrbQueueObservation {
    let queue: unknown
    try { queue = readOrbAutoProperty(this, 'OrbQueue') }
    catch { return { status: 'incomplete', queue: null } }
    if (queue === null) return { status: 'unavailable', queue: null }
    if (typeof queue !== 'object') return { status: 'incomplete', queue: null }
    return new LiveOrbQueue(queue).observe()
  }
  /** PlayerCombatState._arrows is the actual ordered List<ArrowSlot>.
   * ArrowSlot._status enum is Retrieved=0, Away=1. It can change without
   * changing List._version, so sample each slot twice inside the list fence.
   */
  observeFoolArrowSlots(): FoolArrowSlotsObservation {
    const unavailable = { status: 'unavailable', slots: null } as const
    const incomplete = { status: 'incomplete', slots: null } as const
    let raw: unknown
    try { raw = this.field('_arrows', true) }
    catch (error) {
      return /no such (?:member|property|field)|not found/i.test(String(error)) ? unavailable : incomplete
    }
    if (raw === null) return unavailable
    if (typeof raw !== 'object') return incomplete
    try {
      const list = new ScryObject(raw)
      const version = list.number('_version')
      const count = list.number('_size')
      if (version === null || !Number.isSafeInteger(version) || count === null ||
          !Number.isSafeInteger(count) || count < 0 || count > 4096) return incomplete
      const items = count > 0 ? list.array<unknown>('_items') : null
      if (count > 0 && (!items || !Number.isSafeInteger(items.length) || items.length < count)) return incomplete
      const readSlot = (i: number): FoolArrowSlot | null => {
        const slot = items?.at(i)
        if (!slot || typeof slot !== 'object') return null
        const value = replayInteger(new ScryObject(slot).field('_status', true))
        return value === 0 ? 'retrieved' : value === 1 ? 'away' : null
      }
      const slots: FoolArrowSlot[] = []
      for (let i = 0; i < count; i++) {
        const slot = readSlot(i)
        if (slot === null) return incomplete
        slots.push(slot)
      }
      for (let i = 0; i < count; i++) if (readSlot(i) !== slots[i]) return incomplete
      if (list.number('_version') !== version || list.number('_size') !== count) return incomplete
      return { status: 'observed', slots }
    } catch { return incomplete }
  }
  /**
   * Current energy is held in the game's private backing field. The public
   * Energy accessor returns this value, but the memory reader should prefer
   * the field that is physically stored on PlayerCombatState.
   */
  get _energy(): number {
    return this.number('_energy') as number
  }
  get Energy(): number {
    return this.number('Energy') as number
  }
}

/** Live combat power instance. The id and stack amount are observations only. */
export class CombatPowerModel extends AbstractModel {
  /** PowerModel getters are inherited and not surfaced on concrete Scry subclasses. */
  get Amount(): number {
    return this.number('_amount') as number
  }
  get SkipNextDurationTick(): boolean {
    return this.boolean('_skipNextDurationTick') as boolean
  }
  get JugglingAttacksPlayedThisTurn(): number | null {
    try {
      const data = this.object('_internalData', true)
      if (!data) return null
      const first = new ScryObject(data)
      const address = first.baseAddress
      if (!address) return null
      const count = first.number('attacksPlayedThisTurn', true)
      const reread = this.object('_internalData', true)
      if (!reread) return null
      const second = new ScryObject(reread)
      if (second.baseAddress !== address || second.number('attacksPlayedThisTurn', true) !== count) return null
      const finalData = this.object('_internalData', true)
      return finalData && new ScryObject(finalData).baseAddress === address &&
        typeof count === 'number' && Number.isInteger(count) && count >= 0 && count <= 0x7fffffff ? count : null
    } catch { return null }
  }
}

// Native reader is a self-contained, separately unpacked bundle. Keep runtime
// mapping here rather than sharing a value import with the main process.
const IRONCLAD_RELIC_FIELDS: readonly { id: string; key: IroncladRelicKey; field: string }[] = [
  { id: 'DEMON_TONGUE', key: 'demon_tongue_triggered_this_turn', field: '_triggeredThisTurn' },
  { id: 'RUINED_HELMET', key: 'ruined_helmet_used_this_combat', field: '_usedThisCombat' },
  { id: 'RED_SKULL', key: 'red_skull_strength_applied', field: '_strengthApplied' }
]

export class RelicModel extends AbstractModel {
  /** Read only the pinned concrete relic's exact private bool field. A torn
   * read or unknown native type omits the optional observation. */
  observeIroncladState(id: string): IroncladRelicObservation | undefined {
    const spec = IRONCLAD_RELIC_FIELDS.find(item => item.id === id)
    if (!spec) return undefined
    try {
      const first = this.boolean(spec.field, true)
      if (first === null || first !== this.boolean(spec.field, true)) return undefined
      return { [spec.key]: first }
    } catch { return undefined }
  }

  /**
   * RelicModel stores the status enum in its private _status field. The
   * v0.115 native Scry wrapper does not expose the inherited Status property,
   * but it does expose the backing field through get().
   */
  get Status(): number {
    return this.number('_status') as number
  }
  /**
   * Wax and melted flags are stored directly in private fields in RelicModel.
   * Read those fields because Scry's native property lookup does not surface
   * these inherited C# properties on concrete relic instances.
   */
  get IsWax(): boolean {
    return this.boolean('_isWax') as boolean
  }
  get IsMelted(): boolean {
    return this.boolean('_isMelted') as boolean
  }
  get StackCount(): number {
    return this.number('StackCount') as number
  }
}

export class PotionModel extends AbstractModel {}

export class Player extends ScryObject {
  get NetId(): NetId {
    return readPlayerNetId(key => this.unsafe(key))
  }
  get Gold(): number {
    return this.number('Gold') as number
  }
  get MaxEnergy(): number {
    return this.number('MaxEnergy') as number
  }
  get Character(): AbstractModel {
    return new AbstractModel(this.object('Character'))
  }
  get Creature(): Creature {
    return new Creature(this.object('Creature'))
  }
  private _characterId: string | null = null
  getCharacterId(): string {
    if (this._characterId === null) this._characterId = this.Character.Id.Entry
    return this._characterId
  }
  get PlayerCombatState(): PlayerCombatState | null {
    const value = this.object('PlayerCombatState', true)
    return value ? new PlayerCombatState(value) : null
  }
  /**
   * The owned deck, independent of combat.
   *
   * Deck-conditioned advice previously reconstructed this from the combat piles,
   * which only exist inside a fight — so on a reward screen straight after
   * launch there was no deck at all and advice fell back to global stats. This
   * is the real thing and is readable anywhere in a run.
   */
  get Deck(): CardPile | null {
    const value = this.object('Deck', true)
    return value ? new CardPile(value) : null
  }
  /**
   * Owned relics. Scry's native get() reads instance members, but cannot resolve
   * these public IReadOnlyList properties on the game Player type. Read the
   * underlying .NET List backing field directly instead.
   */
  get Relics(): List<RelicModel> {
    return new List(this.object('_relics'), RelicModel)
  }
  /** PotionSlots is exposed as IReadOnlyList by the game; read its backing List. */
  get PotionSlots(): List<PotionModel> {
    return new List(this.object('_potionSlots'), PotionModel)
  }
}

export class MoveState extends ScryObject {
  get StateId(): string {
    return this.string('StateId') as string
  }
}

export class MonsterModel extends AbstractModel {
  get NextMove(): MoveState {
    try {
      return new MoveState(this.object('NextMove'))
    } catch {
      // NextMove is declared on MonsterModel; read its generated backing field if inherited lookup fails.
      return new MoveState(this.object('<NextMove>k__BackingField'))
    }
  }
}

export class Creature extends ScryObject {
  get PetOwner(): Player | null {
    const value = this.object('_petOwner', true)
    return value ? new Player(value) : null
  }
  get Monster(): MonsterModel | null {
    const value = this.object('Monster', true)
    return value ? new MonsterModel(value) : null
  }
  get _currentHp(): number {
    return this.number('_currentHp') as number
  }
  get _maxHp(): number {
    return this.number('_maxHp') as number
  }
  get _block(): number {
    return this.number('_block') as number
  }
  get _powers(): List<CombatPowerModel> {
    return new List(this.object('_powers'), CombatPowerModel)
  }
  get Name(): string {
    return this.string('Name') as string
  }
  get ModelId(): ModelId {
    return new ModelId(this.object('ModelId'))
  }
}

export class CombatState extends ScryObject {
  get RoundNumber(): number {
    return this.number('RoundNumber') as number
  }
  get CurrentSide(): number {
    return this.number('CurrentSide') as number
  }
  /** Ordered enemy creatures, matching the private CombatState._enemies backing member. */
  get _enemies(): List<Creature> {
    // Scry exposes .NET backing members through get(); its native wrapper does
    // not implement getFieldValue(), so use the same path as _size/_items.
    return new List(this.object('_enemies'), Creature)
  }
}

export class CombatRoom extends ScryObject {
  get CombatState(): CombatState {
    return new CombatState(this.object('CombatState'))
  }
}

export class NIntent extends ScryGodotObject {
  static ClassName = 'MegaCrit.Sts2.Core.Nodes.Combat.NIntent'
  get _valueLabel(): ScryGodotObject {
    return new ScryGodotObject(this.object('_valueLabel'))
  }
  get _intent(): ScryGodotObject {
    return new ScryGodotObject(this.object('_intent'))
  }
  getIntentLabelText(): string {
    return this._valueLabel.getRichLabelText()
  }
}

export class NCreature extends ScryGodotObject {
  static ClassName = 'MegaCrit.Sts2.Core.Nodes.Combat.NCreature'
  get IntentContainer(): ScryGodotObject {
    return new ScryGodotObject(this.object('IntentContainer'))
  }
  get Entity(): Creature {
    return new Creature(this.object('Entity'))
  }
  getIntents(): NIntent[] {
    const intents: NIntent[] = []
    const children = this.IntentContainer.getNode().getChildren()
    for (const child of children) {
      const obj = child.getDotNetCoreObject()
      if (obj?.getClassName() === NIntent.ClassName) intents.push(new NIntent(obj))
    }
    return intents
  }
}

export class NCombatCardPile extends ScryObject {
  get _pile(): CardPile | null {
    const value = this.object('_pile', true)
    return value ? new CardPile(value) : null
  }
}

export class NCombatPilesContainer extends ScryObject {
  get _drawPile(): NCombatCardPile {
    return new NCombatCardPile(this.object('_drawPile'))
  }
  get _exhaustPile(): NCombatCardPile {
    return new NCombatCardPile(this.object('_exhaustPile'))
  }
  get _discardPile(): NCombatCardPile {
    return new NCombatCardPile(this.object('_discardPile'))
  }
}

export class NCombatUi extends ScryObject {
  get _combatPilesContainer(): NCombatPilesContainer {
    return new NCombatPilesContainer(this.object('_combatPilesContainer'))
  }
}

export class NCombatRoom extends ScryObject {
  static ClassName = 'MegaCrit.Sts2.Core.Nodes.Rooms.NCombatRoom'
  get className(): string {
    return NCombatRoom.ClassName
  }
  get _enemyContainer(): ScryGodotObject {
    return new ScryGodotObject(this.object('_enemyContainer'))
  }
  get _visuals(): CombatRoom {
    return new CombatRoom(this.object('_visuals'))
  }
  get Ui(): NCombatUi {
    return new NCombatUi(this.object('Ui'))
  }
  getEnemyNCreatures(): NCreature[] {
    const enemies: NCreature[] = []
    const children = this._enemyContainer.getNode().getChildren()
    for (const child of children) {
      const obj = child.getDotNetCoreObject()
      if (obj?.getClassName() === NCreature.ClassName) enemies.push(new NCreature(obj))
    }
    return enemies
  }
}

// ── run / global UI ──────────────────────────────────────────────────────────

export const NMerchantRoomClassName = 'MegaCrit.Sts2.Core.Nodes.Rooms.NMerchantRoom'
/**
 * v0.113 turned NMerchantRoom into a base class: a shop's scene is now
 * NStandardMerchantRoom (or the new NBlitzMerchantRoom), so an exact match on
 * NMerchantRoom stopped seeing shops at all. Any `N…MerchantRoom` is a shop;
 * `Inventory` lives on the base class and is inherited.
 */
export function isMerchantRoomClass(name: string | null | undefined): boolean {
  return !!name && /^MegaCrit\.Sts2\.Core\.Nodes\.Rooms\.N[A-Za-z]*MerchantRoom$/.test(name)
}
export const NRestSiteRoomClassName = 'MegaCrit.Sts2.Core.Nodes.Rooms.NRestSiteRoom'
export const NTreasureRoomClassName = 'MegaCrit.Sts2.Core.Nodes.Rooms.NTreasureRoom'
export const NMapRoomClassName = 'MegaCrit.Sts2.Core.Nodes.Rooms.NMapRoom'
export const NEventRoomClassName = 'MegaCrit.Sts2.Core.Nodes.Rooms.NEventRoom'
// Moved under Screens.MainMenu by v0.113; the old path is kept for older builds.
export const NMainMenuClassName = 'MegaCrit.Sts2.Core.Nodes.Screens.MainMenu.NMainMenu'
const NMainMenuLegacyClassName = 'MegaCrit.Sts2.Core.Nodes.NMainMenu'
export const NGameOverScreenClassName =
  'MegaCrit.Sts2.Core.Nodes.Screens.GameOverScreen.NGameOverScreen'

export class MapPointRoomHistoryEntry extends ScryObject {
  get RoomType(): number {
    return this.number('RoomType') as number
  }
}

/** One map point (node) the run has entered, with the rooms it contained. */
export class MapPointHistoryEntry extends ScryObject {
  get Rooms(): List<MapPointRoomHistoryEntry> {
    return new List(this.object('Rooms'), MapPointRoomHistoryEntry)
  }
}

/** `_mapPointHistory` is a List of Lists — one inner list per act. */
export class MapPointHistoryList extends List<MapPointHistoryEntry> {
  constructor(obj: any) {
    super(obj, MapPointHistoryEntry)
  }
}

export class RunState extends ScryObject {
  get _currentActIndex(): number {
    return this.number('_currentActIndex') as number
  }
  get _players(): List<Player> {
    return new List(this.object('_players'), Player)
  }
  /** One inner list of entered map points per act. */
  get _mapPointHistory(): List<MapPointHistoryList> {
    return new List(this.object('_mapPointHistory'), MapPointHistoryList)
  }
  /**
   * Cumulative map points entered across all acts — the game's own floor
   * number. Mirrors the computed `RunState.TotalFloor` (a getter, so it cannot
   * be read directly) and the `floor_reached` metric: the sum of each act's
   * map-point count.
   *
   * This is a real progress clock, and a monotonic one: the journal plan
   * assumed none existed and derived room counts from `roomType`/`isTraveling`
   * edges instead, which silently undercount consecutive same-type rooms.
   */
  getTotalFloor(): number {
    const outer = this._mapPointHistory
    let total = 0
    for (let i = 0; i < outer.length; i++) total += outer.at(i)?.length ?? 0
    return total
  }
}

export class NMapScreen extends ScryObject {
  get IsOpen(): boolean {
    return this.boolean('IsOpen') as boolean
  }
  get IsTraveling(): boolean {
    return this.boolean('IsTraveling') as boolean
  }
}

export class NRunSubMenuStack extends ScryObject {
  get _submenus(): Stack {
    return new Stack(this.object('_submenus'))
  }
}

export class NCapstoneSubmenuStack extends ScryObject {
  get Stack(): NRunSubMenuStack {
    return new NRunSubMenuStack(this.object('Stack'))
  }
}

export class NCapstoneContainer extends ScryObject {
  get CurrentCapstoneScreen(): ScryGodotObject | null {
    const value = this.object('CurrentCapstoneScreen', true)
    return value ? new ScryGodotObject(value) : null
  }
}

/**
 * A grid-based card select used for ADDITIVE choices — event rewards, discovery
 * effects, "pick a card to gain". It carries a `_grid` like removal/transform
 * screens do, so shape alone cannot tell them apart and it has to be named.
 * Confirmed against a live 5-card add-a-card screen that was being reported as
 * a plain grid and therefore denied deck-conditioned advice.
 */
export const NSimpleCardSelectScreenClassName =
  'MegaCrit.Sts2.Core.Nodes.Screens.CardSelection.NSimpleCardSelectScreen'

export class IOverlayScreen extends ScryGodotObject {
  isNSimpleCardSelectScreen(): boolean {
    return this.className === NSimpleCardSelectScreenClassName
  }
  isNGameOverScreen(): boolean {
    return this.className === NGameOverScreenClassName
  }
  isNCardRewardSelectionScreen(): boolean {
    return this.className === NCardRewardSelectionScreen.ClassName
  }
  asNCardRewardSelectionScreen(): NCardRewardSelectionScreen {
    return this.cast(NCardRewardSelectionScreen)
  }
  isNChooseACardSelectionScreen(): boolean {
    return this.className === NChooseACardSelectionScreen.ClassName
  }
  asNChooseACardSelectionScreen(): NChooseACardSelectionScreen {
    return this.cast(NChooseACardSelectionScreen)
  }
  private _isGrid: boolean | null = null
  /**
   * Grid screens are identified by having a `_grid` field rather than by class,
   * because several screens share the grid implementation.
   *
   * The nullable read is load-bearing and was previously self-defeating: passing
   * `true` makes a missing field return null instead of throwing, so the catch
   * this relied on never fired and EVERY non-reward overlay was reported as a
   * grid. Grid is excluded from deck advice, so that silently suppressed
   * "For your deck" on screens that should have had it.
   */
  isNCardGridSelectionScreen(): boolean {
    if (this._isGrid === null) {
      try {
        this._isGrid = this.object('_grid', true) !== null
      } catch {
        this._isGrid = false
      }
    }
    return this._isGrid
  }
  asNCardGridSelectionScreen(): NCardGridSelectionScreen {
    return this.cast(NCardGridSelectionScreen)
  }
}

// ── card-selection overlays (card reward / choose-a-card / grid) ──────────────

export class NGridCardHolder extends ScryGodotObject {
  static ClassName = 'MegaCrit.Sts2.Core.Nodes.Cards.Holders.NGridCardHolder'
  get _isHovered(): boolean {
    return this.boolean('_isHovered') as boolean
  }
  get _baseCard(): CardModel {
    return new CardModel(this.object('_baseCard'))
  }
  get _hitbox(): ScryGodotObject {
    return new ScryGodotObject(this.object('_hitbox'))
  }
}

/** Walks a container node's children, keeping only NGridCardHolder instances. */
function collectCardHolders(container: ScryGodotObject): NGridCardHolder[] {
  const holders: NGridCardHolder[] = []
  for (const child of container.getNode().getChildren()) {
    const obj = child.getDotNetCoreObject()
    if (obj?.getClassName() === NGridCardHolder.ClassName) holders.push(new NGridCardHolder(obj))
  }
  return holders
}

export class CardRowControl extends ScryGodotObject {
  getCardHolders(): NGridCardHolder[] {
    return collectCardHolders(this)
  }
}

export class NCardGrid extends ScryGodotObject {
  get _scrollContainer(): ScryGodotObject {
    return new ScryGodotObject(this.object('_scrollContainer'))
  }
  getCardHolders(): NGridCardHolder[] {
    return collectCardHolders(this._scrollContainer)
  }
}

export class NCardRewardAlternativeButton extends ScryGodotObject {
  get _isHovered(): boolean {
    return this.boolean('_isHovered', true) ?? false
  }
}

export class NCardRewardSelectionScreen extends IOverlayScreen {
  static ClassName =
    'MegaCrit.Sts2.Core.Nodes.Screens.CardSelection.NCardRewardSelectionScreen'
  get _cardRow(): CardRowControl {
    return new CardRowControl(this.object('_cardRow'))
  }
  /** The first visible reward alternative is the Skip control. */
  getSkipButton(): NCardRewardAlternativeButton | null {
    try {
      const screen = this.getNode()
      const visit = (root: any, maxDepth: number): NCardRewardAlternativeButton | null => {
        const walk = (node: any, depth: number): NCardRewardAlternativeButton | null => {
          if (!node || depth > maxDepth) return null
          let children: any[]
          try {
            children = node.getChildren()
          } catch {
            // A freed or mid-transition subtree should not abort its siblings.
            return null
          }
          for (const child of children) {
            try {
              const obj = child.getDotNetCoreObject()
              const className = String(obj?.getClassName?.() ?? '')
              if (className.endsWith('NCardRewardAlternativeButton')) {
                const button = new NCardRewardAlternativeButton(obj)
                if (button.getControl().isVisible()) return button
              }
            } catch {
              // A child can be freed between enumeration and class inspection.
            }
            const nested = walk(child, depth + 1)
            if (nested) return nested
          }
          return null
        }
        return walk(root, 0)
      }

      // Prefer the known subtree for speed. Game updates have moved this node in
      // the past, so fall back to the full reward overlay rather than silently
      // omitting the Skip badge when the path changes.
      let row: any = null
      try {
        row = screen.getNodeOrNull('UI/RewardAlternatives')
      } catch {
        // The full-screen tree scan below is the compatibility fallback.
      }
      return (row ? visit(row, 16) : null) ?? visit(screen, 24)
    } catch {
      return null
    }
  }
}

export class NChooseACardSelectionScreen extends IOverlayScreen {
  static ClassName =
    'MegaCrit.Sts2.Core.Nodes.Screens.CardSelection.NChooseACardSelectionScreen'
  get _cardRow(): CardRowControl {
    return new CardRowControl(this.object('_cardRow'))
  }
}

export class NCardGridSelectionScreen extends IOverlayScreen {
  get _grid(): NCardGrid {
    return new NCardGrid(this.object('_grid'))
  }
}

export class NOverlayStack extends ScryObject {
  get _overlays(): List<IOverlayScreen> {
    return new List(this.object('_overlays'), IOverlayScreen)
  }
}

export class NGlobalUi extends ScryGodotObject {
  get Overlays(): NOverlayStack {
    return new NOverlayStack(this.object('Overlays'))
  }
  get MapScreen(): NMapScreen {
    return new NMapScreen(this.object('MapScreen'))
  }
  get SubmenuStack(): NCapstoneSubmenuStack {
    return new NCapstoneSubmenuStack(this.object('SubmenuStack'))
  }
  get CapstoneContainer(): NCapstoneContainer {
    return new NCapstoneContainer(this.object('CapstoneContainer'))
  }
}

export class NSceneContainer extends ScryObject {
  get _currentScene(): any {
    return this.object('_currentScene', true)
  }
}

// ── merchant room ────────────────────────────────────────────────────────────

export class CardCreationResult extends ScryObject {
  get originalCard(): AbstractModel {
    return new AbstractModel(this.object('originalCard'))
  }
}

export class NMerchantSlot extends ScryGodotObject {
  get _isHovered(): boolean {
    return this.boolean('_isHovered') as boolean
  }
  get _hitbox(): ScryGodotObject {
    return new ScryGodotObject(this.object('_hitbox'))
  }
  get _costLabel(): ScryGodotObject {
    return new ScryGodotObject(this.object('_costLabel'))
  }
  /** Final displayed price (after discounts), or undefined if the label isn't a number. */
  getCost(): number | undefined {
    const parsed = parseInt(this._costLabel.getLabelText(), 10)
    return Number.isNaN(parsed) ? undefined : parsed
  }
}

export class NMerchantCard extends NMerchantSlot {
  static ClassName = 'MegaCrit.Sts2.Core.Nodes.Screens.Shops.NMerchantCard'
  /** The offered card's id, or null if the slot is sold out / empty. */
  getCardId(): string | null {
    const entry = this.object('_cardEntry', true)
    if (!entry) return null
    const creation = new ScryObject(entry).object('CreationResult', true)
    if (!creation) return null
    return new CardCreationResult(creation).originalCard.Id.Entry
  }
}

export class NMerchantPotion extends NMerchantSlot {
  static ClassName = 'MegaCrit.Sts2.Core.Nodes.Screens.Shops.NMerchantPotion'
  getPotionId(): string | null {
    const entry = this.object('_potionEntry', true)
    if (!entry) return null
    const model = new ScryObject(entry).object('Model', true)
    if (!model) return null
    return new AbstractModel(model).Id.Entry
  }
}

export class NMerchantRelic extends NMerchantSlot {
  static ClassName = 'MegaCrit.Sts2.Core.Nodes.Screens.Shops.NMerchantRelic'
  getRelicId(): string | null {
    const entry = this.object('_relicEntry', true)
    if (!entry) return null
    const model = new ScryObject(entry).object('Model', true)
    if (!model) return null
    return new AbstractModel(model).Id.Entry
  }
}

/** Walks a merchant container's children, keeping only slots of the given class. */
function collectMerchantSlots<T extends NMerchantSlot>(
  container: ScryGodotObject,
  ctor: { new (obj: any): T; ClassName: string }
): T[] {
  const slots: T[] = []
  for (const child of container.getNode().getChildren()) {
    const obj = child.getDotNetCoreObject()
    if (obj?.getClassName() === ctor.ClassName) slots.push(new ctor(obj))
  }
  return slots
}

export class NMerchantInventory extends ScryGodotObject {
  get IsOpen(): boolean {
    return this.boolean('IsOpen') as boolean
  }
  getCharacterCardSlots(): NMerchantCard[] {
    return collectMerchantSlots(
      new ScryGodotObject(this.object('_characterCardContainer')),
      NMerchantCard
    )
  }
  getColorlessCardSlots(): NMerchantCard[] {
    return collectMerchantSlots(
      new ScryGodotObject(this.object('_colorlessCardContainer')),
      NMerchantCard
    )
  }
  getPotionSlots(): NMerchantPotion[] {
    return collectMerchantSlots(
      new ScryGodotObject(this.object('_potionContainer')),
      NMerchantPotion
    )
  }
  getRelicSlots(): NMerchantRelic[] {
    return collectMerchantSlots(
      new ScryGodotObject(this.object('_relicContainer')),
      NMerchantRelic
    )
  }
}

// Pinned game's OptionId members are virtual computed constants, not
// readable CLR fields. These exact class identities come from v0.115.0.
const REST_SITE_OPTION_IDS: Readonly<Record<string, string>> = {
  'MegaCrit.Sts2.Core.Entities.RestSite.HealRestSiteOption': 'HEAL',
  'MegaCrit.Sts2.Core.Entities.RestSite.SmithRestSiteOption': 'SMITH',
  'MegaCrit.Sts2.Core.Entities.RestSite.MendRestSiteOption': 'MEND',
  'MegaCrit.Sts2.Core.Entities.RestSite.DigRestSiteOption': 'DIG',
  'MegaCrit.Sts2.Core.Entities.RestSite.LiftRestSiteOption': 'LIFT',
  'MegaCrit.Sts2.Core.Entities.RestSite.CookRestSiteOption': 'COOK'
}

export class RestSiteOption extends ScryObject {
  get OptionId(): string {
    const id = REST_SITE_OPTION_IDS[this.className]
    if (!id) throw new ScryError('Unrecognized rest site option class')
    return id
  }
}

export class NRestSiteButton extends ScryGodotObject {
  static ClassName = 'MegaCrit.Sts2.Core.Nodes.RestSite.NRestSiteButton'
  get Option(): RestSiteOption {
    // Option is a custom getter around _option.
    return new RestSiteOption(this.object('_option'))
  }
  get available(): boolean {
    // The game assigns _isUnclickable from the computed Option.IsEnabled
    // and separately disables all buttons while executing an option.
    return this.boolean('_isEnabled') === true && this.boolean('_isUnclickable') === false &&
      this.boolean('_executingOption') === false
  }
  get _isHovered(): boolean {
    return this.boolean('_isHovered', true) ?? false
  }
}

export class NRestSiteRoom extends ScryObject {
  static ClassName = NRestSiteRoomClassName
  getOptionButtons(): NRestSiteButton[] {
    if (this.boolean('_roomExiting') !== false) return []
    // NRestSiteRoom.Options delegates to RestSiteRoom.Options, which delegates
    // to the synchronizer's GetLocalOptions(). None are stored instance fields.
    // The game's UpdateRestSiteOptions builds exactly the local player's live
    // NRestSiteButtons as direct children of _choicesContainer.
    const container = new ScryGodotObject(this.object('_choicesContainer'))
    if (!container.getControl().isVisible()) return []
    const choices = container.getNode().getChildren()
    const byId = new Map<string, NRestSiteButton[]>()
    for (const child of choices) {
      try {
        const obj = child.getDotNetCoreObject()
        if (obj?.getClassName?.() !== NRestSiteButton.ClassName) continue
        const button = new NRestSiteButton(obj)
        const id = button.Option.OptionId
        if (id === 'MEND') continue // no single-player metric for teammate targeting
        const candidates = byId.get(id) ?? []
        candidates.push(button)
        byId.set(id,candidates)
      } catch {
        // Unknown/removed or not yet initialized node; never invent an option.
      }
    }
    const buttons: NRestSiteButton[] = []
    for (const candidates of byId.values()) {
      // Old nodes may briefly coexist with replacements during QueueFree.
      if (candidates.length !== 1) continue
      try {
        const button = candidates[0]!
        if (button.available && button.getControl().isVisible()) buttons.push(button)
      } catch { /* a scene transition can invalidate the native node */ }
    }
    return buttons
  }
}

export class NMerchantRoom extends ScryObject {
  static ClassName = NMerchantRoomClassName
  get Inventory(): NMerchantInventory {
    return new NMerchantInventory(this.object('Inventory'))
  }
}

// ── event / ancient room ─────────────────────────────────────────────────────

export class EventOption extends ScryObject {
  get TextKey(): string {
    return this.string('TextKey') as string
  }
  get IsProceed(): boolean {
    return this.boolean('IsProceed') as boolean
  }
  /** Full TextKey is e.g. NEOW.pages.INITIAL.options.PRECISE_SCISSORS. */
  getChoiceId(): string {
    const key = this.TextKey
    const idx = key.lastIndexOf('.')
    return idx === -1 ? key : key.slice(idx + 1)
  }
  /** Event identifier from the first TextKey segment (e.g. NEOW). */
  getEventId(): string {
    return this.TextKey.split('.')[0] ?? ''
  }
}

export class NEventOptionButton extends ScryGodotObject {
  static ClassName = 'MegaCrit.Sts2.Core.Nodes.Events.NEventOptionButton'
  get Option(): EventOption {
    return new EventOption(this.object('Option'))
  }
  get _isHovered(): boolean {
    return this.boolean('_isHovered') as boolean
  }
}

export class NEventLayout extends ScryGodotObject {
  get _optionsContainer(): ScryGodotObject {
    return new ScryGodotObject(this.object('_optionsContainer'))
  }
  getOptionButtons(): NEventOptionButton[] {
    const buttons: NEventOptionButton[] = []
    for (const child of this._optionsContainer.getNode().getChildren()) {
      const obj = child.getDotNetCoreObject()
      if (obj?.getClassName() === NEventOptionButton.ClassName) {
        buttons.push(new NEventOptionButton(obj))
      }
    }
    return buttons
  }
}

export class NAncientEventLayout extends NEventLayout {
  static ClassName = 'MegaCrit.Sts2.Core.Nodes.Events.NAncientEventLayout'
}

export class NEventRoom extends ScryObject {
  static ClassName = NEventRoomClassName
  get _eventContainer(): NSceneContainer {
    return new NSceneContainer(this.object('_eventContainer'))
  }
  /** The ancient-choice layout when this event is an ancient event, else null. */
  getAncientLayout(): NAncientEventLayout | null {
    const scene = this._eventContainer._currentScene
    if (!scene) return null
    const sceneObj = new ScryObject(scene)
    if (sceneObj.className === NAncientEventLayout.ClassName) {
      return sceneObj.cast(NAncientEventLayout)
    }
    return null
  }
  /** A regular or Ancient event-choice layout, identified by its options container. */
  getEventLayout(): NEventLayout | null {
    try {
      const scene = this._eventContainer._currentScene
      if (!scene) return null
      const sceneObj = new ScryObject(scene)
      const options = sceneObj.object('_optionsContainer', true)
      return options ? sceneObj.cast(NEventLayout) : null
    } catch {
      return null
    }
  }
}

export class NRun extends ScryObject {
  static ClassName = 'MegaCrit.Sts2.Core.Nodes.NRun'
  get className(): string {
    return NRun.ClassName
  }
  /**
   * NRun's own children are read on every poll and are legitimately absent while
   * a run loads or tears down. The throwing accessor turned each of those
   * moments into a reported error — "_roomContainer is null" arrived from a real
   * install — when the honest reading is "not yet". Nullable, and callers treat
   * absence as no data for that tick.
   */
  get _state(): RunState | null {
    const value = this.object('_state', true)
    return value ? new RunState(value) : null
  }
  get _roomContainer(): NSceneContainer | null {
    const value = this.object('_roomContainer', true)
    return value ? new NSceneContainer(value) : null
  }
  /** Absent for the same reason, and reported the same way. */
  get GlobalUi(): NGlobalUi | null {
    const value = this.object('GlobalUi', true)
    return value ? new NGlobalUi(value) : null
  }
  /**
   * The room scene, wrapped by kind where a reader needs its fields. Any other
   * room (rest site, treasure, map, a future one) comes back as a plain
   * ScryObject rather than null: null used to mean both "no room" and "a room
   * we have no wrapper for", which made every rest site read as no room at all.
   */
  getCurrentRoom(): NCombatRoom | ScryObject | null {
    const currentScene = this._roomContainer?._currentScene
    if (currentScene === null || currentScene === undefined) return null
    const sceneName = currentScene.getClassName()
    if (sceneName === NCombatRoom.ClassName) return new NCombatRoom(currentScene)
    if (isMerchantRoomClass(sceneName)) return new NMerchantRoom(currentScene)
    if (sceneName === NEventRoomClassName) return new NEventRoom(currentScene)
    return new ScryObject(currentScene)
  }
  /** Topmost overlay screen (card reward/selection/game-over), or null. */
  getCurrentOverlay(): IOverlayScreen | null {
    const overlays = this.GlobalUi?.Overlays._overlays
    if (!overlays) return null
    return overlays.length > 0 ? (overlays.last() ?? null) : null
  }
}

export class NInspectScreen extends ScryGodotObject {}

export class NGame extends ScryGodotObject {
  static getInstance(context: GodotContext): NGame {
    return new NGame(getValid(context.getClass('MegaCrit.Sts2.Core.Nodes.NGame'), 'Instance'))
  }
  get RootSceneContainer(): NSceneContainer {
    return new NSceneContainer(this.object('RootSceneContainer'))
  }
  get InspectCardScreen(): NInspectScreen | null {
    const value = this.object('InspectCardScreen', true)
    return value ? new NInspectScreen(value) : null
  }
  get InspectRelicScreen(): NInspectScreen | null {
    const value = this.object('InspectRelicScreen', true)
    return value ? new NInspectScreen(value) : null
  }
  getCurrentScene(): NRun | ScryObject | null {
    const currentScene = this.RootSceneContainer._currentScene
    if (currentScene === null || currentScene === undefined) return null
    const sceneName = currentScene.getClassName()
    if (sceneName === NRun.ClassName) return new NRun(currentScene)
    if (sceneName === NMainMenuClassName || sceneName === NMainMenuLegacyClassName) {
      return new ScryObject(currentScene)
    }
    return null
  }
}

// ── the game's own hover tips ────────────────────────────────────────────────

/**
 * The game's tip stack: a `VFlowContainer` whose children are the individual
 * keyword/relic/"what does this do" tips, laid out top to bottom.
 *
 * The children are plain Godot controls, not .NET nodes, so they are taken as
 * raw controls (position + size) rather than wrapped — there is nothing else on
 * them worth reading.
 */
/**
 * The tip stack itself. Its children are the individual tips, walked as raw
 * nodes via `getChildNodes()` and cast to Controls one at a time by the reader
 * — deliberately not the original's `children.map(castControl)`, which throws
 * the entire list away the moment one child is not a Control, and a Godot
 * container routinely carries non-visual children.
 */
export class VFlowContainer extends ScryGodotObject {}

/** The big card preview the game draws beside a hovered card. */
export class NHoverTipCardContainer extends ScryGodotObject {}

/**
 * One live hover-tip set — the popups the GAME itself puts on screen when the
 * player hovers a card, relic, potion or keyword.
 *
 * This is the piece that lets our own stat tip get out of the way instead of
 * landing on top of the game's explanation of the same item. The sets are
 * registered in a static dictionary keyed by their owner, so they are reachable
 * without knowing which screen or room raised them — which matters, because
 * every surface we anchor panels to (card reward, merchant, grid, ancient
 * event) raises them from a different parent.
 *
 * Verified present in the shipping build this was written against (StS2
 * v0.107.1): `NHoverTipSet`, `_activeHoverTips`, `_textHoverTipContainer` and
 * `_cardHoverTipContainer` all appear in `sts2.dll`'s metadata, alongside
 * `res://src/Core/Nodes/HoverTips/NHoverTipSet.cs`.
 */
export class NHoverTipSet extends ScryGodotObject {
  static ClassName = 'MegaCrit.Sts2.Core.Nodes.HoverTips.NHoverTipSet'
  /**
   * The static registry of live tip sets, or null when it cannot be reached —
   * never a throw, because "the game is not showing tips" and "we cannot see
   * the tips" must both degrade to the same harmless thing: our panel placing
   * itself the way it always did.
   *
   * `note` is how the two are told apart from outside. Each step reports what
   * it actually saw rather than just failing, because the three candidate
   * breaks here — the class not resolving, the static field not reading, and
   * the dictionary's field layout differing — are indistinguishable from a null
   * return, and only one of them is worth acting on.
   */
  static getActive(
    context: GodotContext,
    note?: (step: string, detail: string) => void
  ): Dictionary<NHoverTipSet> | null {
    let classObj: any
    try {
      classObj = context.getClass(NHoverTipSet.ClassName)
    } catch (err) {
      note?.('getClass', reason(err))
      return null
    }
    if (!classObj) {
      note?.('getClass', 'returned null — class not loaded under this name')
      return null
    }

    const dict = getValidOrNull(classObj, '_activeHoverTips')
    if (!dict) {
      // getValidOrNull swallows the reason by design; re-read once, loudly, so
      // "the field is genuinely null" and "the field is not there" separate.
      note?.(
        '_activeHoverTips',
        probeFields(classObj, ['_activeHoverTips', 'ActiveHoverTips', '_hoverTips'])
      )
      return null
    }

    try {
      return new Dictionary(dict, NHoverTipSet)
    } catch (err) {
      note?.(
        'Dictionary',
        `${reason(err)} · ${probeFields(dict, [
          '_count',
          'count',
          '_size',
          'Count',
          '_entries',
          'entries',
          '_buckets',
          '_version'
        ])}`
      )
      return null
    }
  }
  get _cardHoverTipContainer(): NHoverTipCardContainer | null {
    const value = this.object('_cardHoverTipContainer', true)
    return value ? new NHoverTipCardContainer(value) : null
  }
  get _textHoverTipContainer(): VFlowContainer | null {
    const value = this.object('_textHoverTipContainer', true)
    return value ? new VFlowContainer(value) : null
  }
}

// ── managers ─────────────────────────────────────────────────────────────────

export class CombatTurnState extends ScryObject {
  get IsInProgress(): boolean {
    return this.boolean('IsInProgress') as boolean
  }
}

export class CombatManager extends ScryObject {
  static getInstance(context: GodotContext): CombatManager | null {
    const instance = getValidOrNull(
      context.getClass('MegaCrit.Sts2.Core.Combat.CombatManager'),
      'Instance'
    )
    return instance ? new CombatManager(instance) : null
  }
  isInProgress(): boolean | null {
    try {
      const turnState = this._turnState
      if (turnState) return turnState.IsInProgress
    } catch {
      // Fall through to the manager's stored property.
    }
    try {
      const value = this.boolean('IsInProgress')
      return typeof value === 'boolean' ? value : null
    } catch {
      return null
    }
  }
  get _turnState(): CombatTurnState | null {
    const value = this.object('_turnState', true)
    return value ? new CombatTurnState(value) : null
  }
}

export class LocalContext {
  static NetId(context: GodotContext): NetId {
    return readLocalNetId(() => {
      const cls = context.getClass('MegaCrit.Sts2.Core.Context.LocalContext')
      let value: unknown
      try { value=cls.get('NetId') } catch { /* exact static auto-property backing field */ }
      if (value === undefined) return cls.get('<NetId>k__BackingField')
      return value
    })
  }
}

/**
 * The run manager singleton. Only `_startTime` is ported, and it is worth more
 * than its size suggests: it is the single value in memory that identifies
 * *which* run this is.
 *
 * StS2 exposes no run seed and no save-slot id to a memory reader (verified
 * against the full scry decomp: `RunState` carries `_currentActIndex`,
 * `_players` and `_mapPointHistory`, and nothing else). `_startTime` is the
 * substitute the original companion used for exactly this purpose — it keyed
 * its per-run combat history and its "already uploaded" bookkeeping by it, and
 * it equals the `start_time` field the game writes into
 * `saves/current_run.save` and into the completed-run `history/*.run` log. That
 * it lives in the save file is what makes it survive a quit-and-resume, which
 * is the property session matching actually needs.
 *
 * Unverified at runtime (WP3): whether a resumed run reports the *original*
 * start time rather than the time of the resume. Treat it as a strong identity
 * hint that corroborates a deck match, not yet as proof on its own.
 *
 * A real seed does exist, just not here. The game writes it, alongside
 * `start_time`, `ascension`, `build_id`, `game_mode`, `win`, `run_time`, the
 * per-player `{id, character}` list and the full `map_point_history`, into
 * plain JSON under its own user data:
 *
 *     …/SlayTheSpire2/steam/<steamUserId>[/modded]/profile<N>/saves/
 *         current_run.save      ← the live singleplayer run (carries start_time)
 *         current_run_mp.save   ← the live multiplayer run
 *         history/*.run         ← one file per completed run (carries seed, win)
 *
 * Reading those files would make run identity exact and the outcome (win vs
 * loss) unambiguous, which memory alone cannot give us. It is a different
 * mechanism from this reader — a file watcher, plus resolving the Steam user id
 * and active profile — so it is deliberately not attempted here; the note lives
 * where the identity question is asked. Two facts from that layout are worth
 * carrying into the session design regardless: the live save is a *single*
 * file per mode (so the game keeps at most one resumable singleplayer run and
 * one multiplayer run — not one per character), and a run's identity survives
 * quit-and-resume precisely because `start_time` is written into it.
 */
/**
 * The game's own in-memory combat replay. It is the authoritative action
 * journal for the current combat, unlike the UI polling-derived RunJournal
 * play counts. Access to the writer's private _replay field is explicit and
 * isolated here.
 */
export class CombatReplayEventModel extends ScryObject {
  get EventType(): number | null {
    return replayInteger(this.field('eventType', true))
  }
  get PlayerId(): string | null {
    const value = replayScalar(this.field('playerId', true))
    // CLR ulong can exceed the JS safe integer range; never stringify an
    // unreadable wrapper or an already rounded 64-bit Number as an owner ID.
    if (typeof value === 'number' && !Number.isSafeInteger(value)) return null
    if (typeof value === 'string' && !/^\d+$/.test(value)) return null
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') return null
    try {
      const id = BigInt(value)
      return id >= 0n && id <= 0xffffffffffffffffn ? id.toString() : null
    } catch { return null }
  }
  get Action(): ScryObject | null {
    const value = this.field('action', true)
    return value ? new ScryObject(value) : null
  }
  get HookId(): number | null {
    return replayUInt32(this.field('hookId', true))
  }
  get ActionId(): number | null {
    return replayUInt32(this.field('actionId', true))
  }
  get GameActionType(): number | null {
    // v0.115 GameActionType is a five-member enum (None through Any).
    const type = replayInteger(this.field('gameActionType', true))
    return type !== null && type >= 0 && type <= 4 ? type : null
  }
  get ChoiceId(): number | null {
    return replayUInt32(this.field('choiceId', true))
  }

  readChoiceResult(): { choice: ReplayChoice | null; diagnostic: string | null } {
    const failure = (diagnostic: string) => ({ choice: null, diagnostic })
    // Only fixed labels may leave the reader. The native binding distinguishes
    // missing members from failures materialising a struct field.
    const readStruct = (owner: ScryObject, key: 'playerChoiceResult' | 'value') => {
      const path = key === 'value' ? 'playerChoiceResult.value' : key
      const fail = (reason: string) => failure(`${path}[${reason}]`)
      try {
        const raw: unknown = owner.unsafe(key)
        if (raw === null) return fail('null')
        if (raw === undefined) return fail('undefined')
        if (typeof raw !== 'object') return fail('scalar')
        if (typeof (raw as { get?: unknown }).get !== 'function') return fail('no-get')
        return { choice: new ReplayChoice(raw), diagnostic: null }
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        if (/no such (property|field)\b/i.test(message)) return fail('missing-field')
        if (message.includes('Internal failure while fetching struct field value')) return fail('struct-read-error')
        return fail('read-error')
      }
    }
    const outer = readStruct(this, 'playerChoiceResult')
    if (!outer.choice) return outer
    const direct = outer.choice
    // NetPlayerChoiceResult? may be exposed as the struct or as Nullable<T>.
    // An explicit hasValue=false must win over any stale backing value.
    const hasValue = replayMember(direct, 'hasValue')
    if (hasValue === false) return failure('playerChoiceResult.hasValue=false')
    if (hasValue !== true && hasValue !== null) return failure('playerChoiceResult.hasValue')
    let choice = direct
    if (hasValue === true) {
      const inner = readStruct(direct, 'value')
      if (!inner.choice) return inner
      choice = inner.choice
    }
    if (choice.ChoiceType === null) return failure(hasValue === true
      ? 'playerChoiceResult.type[nullable-value]' : 'playerChoiceResult.type[direct-or-unreadable-envelope]')
    return { choice, diagnostic: null }
  }
}

/** Read the known CLR members via Scry's get()-backed access only. */
function replayMember(owner: ScryObject, key: string): unknown {
  try { return owner.field(key, true) }
  catch { return null }
}

/**
 * The v0.115 CombatReplayEvent contains nullable uint/ulong and enum
 * fields. A native value may already be unboxed, may expose the CLR
 * Nullable<T> hasValue/value members, or may expose enum value__.
 * Unwrap only these recognized forms, bounded and without defaulting
 * null to zero. A Nullable<T> with false never exposes its backing value.
 */
function replayScalar(value: unknown, depth = 0): number | bigint | string | null {
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'string') return value
  if (depth >= 4 || !value || typeof value !== 'object') return null
  const boxed = new ScryObject(value)
  const hasValue = replayMember(boxed, 'hasValue')
  if (hasValue === false) return null
  if (hasValue === true) return replayScalar(replayMember(boxed, 'value'), depth + 1)
  if (hasValue !== null) return null
  return replayScalar(replayMember(boxed, 'value__'), depth + 1)
}

function replayInteger(value: unknown): number | null {
  const scalar = replayScalar(value)
  const n = typeof scalar === 'bigint' ? Number(scalar) : scalar
  return typeof n === 'number' && Number.isSafeInteger(n) ? n : null
}

function replayUInt32(value: unknown): number | null {
  const n = replayInteger(value)
  return n !== null && n >= 0 && n <= 0xffffffff ? n : null
}

/** NetCombatCard and NetDeckCard use uint auto-properties and serialize 16 bits.
 * Their exact CLR backing members are useful if the native getter cannot
 * resolve the auto-property. Neither a missing index nor an invalid value is
 * interchangeable with zero. Used by both play actions and choice payloads.
 */
export function readReplayNetCardIndex(
  card: ScryObject, name: 'CombatCardIndex' | 'DeckIndex'
): number | null {
  const raw = replayMember(card, name)
  const value = raw === null ? replayMember(card, `<${name}>k__BackingField`) : raw
  const index = replayUInt32(value)
  return index !== null && index <= 0xffff ? index : null
}

// A torn/malformed active union arm must prevent this replay event from
// advancing. Capture size and version before and after the same array walk;
// do not silently coerce invalid or truncated lists into an empty selection.
const MAX_REPLAY_CHOICE_ITEMS = 4096
function readReplayChoiceList<T>(
  owner: ScryObject, name: string, decode: (raw: unknown) => T | null
): T[] | null {
  try {
    const raw = owner.object(name, true)
    if (!raw) return null
    const list = new ScryObject(raw)
    const version = list.number('_version')
    const size = list.number('_size')
    if (version === null || !Number.isSafeInteger(version) ||
        size === null || !Number.isSafeInteger(size) || size < 0 || size > MAX_REPLAY_CHOICE_ITEMS) return null
    const items = list.array<unknown>('_items')
    if (!items || !Number.isSafeInteger(items.length) || items.length < size) return null
    const result: T[] = []
    for (let i = 0; i < size; i++) {
      const value = decode(items.at(i))
      if (value === null) return null
      result.push(value)
    }
    return version === list.number('_version') && size === list.number('_size') ? result : null
  } catch {
    return null
  }
}

class ReplayChoice extends ScryObject {
  private type?: number | null
  get ChoiceType(): number | null {
    if (this.type !== undefined) return this.type
    return this.type = replayInteger(replayMember(this, 'type'))
  }
  get ChoiceIndexes(): number[] | null {
    return readReplayChoiceList(this, 'indexes', raw => {
      const index = replayInteger(raw)
      return index !== null && index >= -1 && index <= 0x7fffffff ? index : null
    })
  }
  get ChoiceCombatCardIndexes(): number[] | null {
    return readReplayChoiceList(this, 'combatCards', raw => raw && typeof raw === 'object'
      ? readReplayNetCardIndex(new ScryObject(raw), 'CombatCardIndex') : null)
  }
  get ChoiceDeckCardIndexes(): number[] | null {
    return readReplayChoiceList(this, 'deckCards', raw => raw && typeof raw === 'object'
      ? readReplayNetCardIndex(new ScryObject(raw), 'DeckIndex') : null)
  }
  get ChoiceCanonicalCardIds(): string[] | null {
    return readReplayChoiceList(this, 'canonicalCards', raw => {
      if (!raw || typeof raw !== 'object') return null
      const id = new ScryObject(raw).object('Id', true)
      return id ? new ScryObject(id).string('Entry', true) || null : null
    })
  }
}

export class CombatReplayModel extends ScryObject {
  get Version(): string {
    return this.field('version') as string
  }
  get GitCommit(): string {
    return this.field('gitCommit') as string
  }
  get ModelIdHash(): number {
    return this.field('modelIdHash') as number
  }
  get ChoiceIds(): number[] {
    const list = new List<number>(this.field('choiceIds'))
    const out: number[] = []
    for (const value of list) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        throw new ScryError('replay choiceIds contains an invalid value')
      }
      out.push(value)
    }
    return out
  }
  get NextActionId(): number {
    return this.field('nextActionId') as number
  }
  get NextChecksumId(): number {
    return this.field('nextChecksumId') as number
  }
  get NextHookId(): number {
    return this.field('nextHookId') as number
  }
  get RewardIds(): number[] {
    const list = new List<number>(this.field('rewardIds'))
    const out: number[] = []
    for (const value of list) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
        throw new ScryError('replay rewardIds contains an invalid value')
      }
      out.push(value)
    }
    return out
  }
  get CheckpointStartTime(): number | null {
    try {
      const checkpoint = this.Checkpoint
      return checkpoint ? checkpoint.number('StartTime', true) : null
    } catch {
      return null
    }
  }
  get CheckpointActIndex(): number | null {
    try {
      const checkpoint = this.Checkpoint
      return checkpoint ? checkpoint.number('CurrentActIndex', true) : null
    } catch {
      return null
    }
  }
  get CheckpointPlayerCount(): number | null {
    try {
      const checkpoint = this.Checkpoint
      if (!checkpoint) return null
      const players = new List(checkpoint.object('Players'))
      return players.length
    } catch {
      return null
    }
  }
  get Checkpoint(): ScryObject | null {
    const value = this.field('serializableRun', true)
    return value ? new ScryObject(value) : null
  }
  get Events(): List<CombatReplayEventModel> {
    return new List(this.field('events'), CombatReplayEventModel)
  }
  get ChecksumCount(): number {
    return new List(this.field('checksumData')).length
  }
}

export class CombatReplayWriterModel extends ScryObject {
  /** Null outside a recorded map-point / combat interval. */
  get Replay(): CombatReplayModel | null {
    const value = this.field('_replay', true)
    return value ? new CombatReplayModel(value) : null
  }
}

export class RunManager extends ScryObject {
  static getInstance(context: GodotContext): RunManager | null {
    const instance = getValidOrNull(
      context.getClass('MegaCrit.Sts2.Core.Runs.RunManager'),
      'Instance'
    )
    return instance ? new RunManager(instance) : null
  }
  /** Run start timestamp in unix SECONDS (not ms). Equals RunHistory.start_time. */
  get _startTime(): number {
    return this.number('_startTime') as number
  }
  /** The active run's state — the same object `NRun._state` exposes. */
  get State(): RunState | null {
    const value = this.object('State', true)
    return value ? new RunState(value) : null
  }

  /** The game's own combat action recorder, active in normal non-TestMode runs. */
  get CombatReplayWriter(): CombatReplayWriterModel | null {
    const value = this.object('CombatReplayWriter', true)
    return value ? new CombatReplayWriterModel(value) : null
  }
}

export class ReleaseInfo extends ScryObject {
  get Version(): string {
    return this.string('Version') as string
  }
}

export class ReleaseInfoManager extends ScryObject {
  static getInstance(context: GodotContext): ReleaseInfoManager | null {
    const instance = getValidOrNull(
      context.getClass('MegaCrit.Sts2.Core.Debug.ReleaseInfoManager'),
      '_instance'
    )
    return instance ? new ReleaseInfoManager(instance) : null
  }
  get ReleaseInfo(): ReleaseInfo {
    return new ReleaseInfo(this.object('ReleaseInfo'))
  }
}

export function findLocalPlayer(context: GodotContext, run: NRun): Player | null {
  return resolvePlayerRoster(context, run)?.local ?? null
}

/** Everything one walk of `RunState._players` can answer. */
export interface RunPlayers {
  /**
   * The list's own `_size` — how many players this run has. 1 in singleplayer.
   * Authoritative even when an individual slot fails to read, which is why it
   * is taken from the list rather than from the ids collected below.
   */
  count: number
  /** The player whose `NetId` matches `LocalContext`, or null if unidentifiable. */
  local: Player | null
  /** Character ids of the non-local players, in list order. Empty in singleplayer. */
  otherCharacterIds: string[]
}

/** The game's NTopBar.Initialize assigns _player = LocalContext.GetMe(runState).
 * This is an independently game-selected object, not a guessed seat or
 * character. It also exists between combats and after loading a saved run. */
function localTopBarPlayer(run: NRun): ScryObject | null {
  try {
    const global = run.GlobalUi
    if (!global) return null
    let topBar: unknown
    try { topBar = global.unsafe('TopBar') } catch { /* exact auto-property fallback */ }
    if (topBar === undefined || topBar === null) topBar = global.unsafe('<TopBar>k__BackingField')
    if (!topBar || typeof topBar !== 'object') return null
    const top = new ScryObject(topBar)
    if (top.className !== 'MegaCrit.Sts2.Core.Nodes.CommonUi.NTopBar') return null
    const player = top.object('_player', true)
    return player ? new ScryObject(player) : null
  } catch { return null }
}

function rosterAddress(object: ScryObject | null): string | null {
  if (!object) return null
  try {
    const value = object.baseAddress
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) return null
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') return null
    if (typeof value === 'bigint' && value <= 0n) return null
    const address = String(value)
    return address && address !== '0' && !/^0x0+$/i.test(address) ? address : null
  } catch { return null }
}

function resolvePlayerRoster(context: GodotContext, run: NRun) {
  const state = run._state
  if (!state) return null
  const list = state._players
  const count = list.length
  const result = { count, local: null as Player | null, players: [] as Player[] }
  const localId = LocalContext.NetId(context)
  if (!Number.isSafeInteger(count) || count < 1 || count > 16) return result

  const version = list.version
  const ids = new Set<string>()
  let match: Player | null = null
  let allIdsExact = true
  const topBarAddress = count >= 2 && count <= 4 ? rosterAddress(localTopBarPlayer(run)) : null
  const rosterAddresses: (string | null)[] = []
  const rosterIds: NetId[] = []
  let uiMatch: Player | null = null
  for (const player of list) {
    if (!player) return result
    result.players.push(player)
    if (count === 1 && localId === null) {
      match = player
      continue
    }
    const id = player.NetId
    rosterIds.push(id)
    if (typeof id !== 'string') allIdsExact = false
    else {
      if (ids.has(id)) return result
      ids.add(id)
      if (id === localId) match = player
    }
    if (topBarAddress !== null) {
      const currentAddress = rosterAddress(player)
      if (currentAddress === null || rosterAddresses.includes(currentAddress)) return result
      rosterAddresses.push(currentAddress)
      if (currentAddress === topBarAddress) uiMatch = player
    }
  }
  if (localId !== LocalContext.NetId(context) || !Number.isInteger(version) ||
      version !== list.version || count !== list.field('_size')) return result

  if (topBarAddress !== null) {
    // When the native bridge cannot represent UInt64 exactly, the actual
    // top-bar Player reference still proves which deck belongs to this user.
    // Re-check all object identities; a readable conflicting exact ID or
    // missing/duplicated/torn roster must never be overridden.
    if (!uiMatch || (match !== null && uiMatch !== match) ||
        (typeof localId === 'string' && (allIdsExact && !match ||
          typeof uiMatch.NetId === 'string' && uiMatch.NetId !== localId))) return result
    const stateAgain = run._state
    if (!stateAgain || rosterAddress(stateAgain) !== rosterAddress(state) ||
        rosterAddress(state) === null) return result
    const listAgain = stateAgain._players
    if (rosterAddress(listAgain) !== rosterAddress(list) || rosterAddress(list) === null ||
        listAgain.length !== count || listAgain.version !== version) return result
    for (let i=0;i<count;i++) {
      const again=listAgain.at(i)
      if (!again || rosterAddress(again) !== rosterAddresses[i] ||
          again.NetId !== rosterIds[i]) return result
    }
    if (rosterAddress(localTopBarPlayer(run)) !== topBarAddress ||
        LocalContext.NetId(context) !== localId || listAgain.version !== version ||
        listAgain.field('_size') !== count) return result
    result.local=uiMatch
  } else if (localId !== undefined && allIdsExact) result.local=match
  return result
}

/** The roster count is observed even when local ownership cannot be established.
 * A live count of one is not independent proof of solo mode. */
export function readPlayers(context: GodotContext, run: NRun): RunPlayers | null {
  const roster = resolvePlayerRoster(context, run)
  if (!roster) return null
  const { count, local, players } = roster
  const otherCharacterIds = local ? players.flatMap(player => {
    if (player === local) return []
    const id = safeRead(() => player.getCharacterId(), null)
    return id ? [id] : []
  }) : []
  return { count, local, otherCharacterIds }
}

/** A throw reduced to one readable line for a diagnostic note. */
function reason(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function safeRead<T>(fn: () => T, fallback: T): T {
  try {
    return fn()
  } catch {
    return fallback
  }
}
