/**
 * Search-engine domain model.
 *
 * This module deliberately has no dependency on React, Scry, IPC, or the
 * existing Combat Advisor planner. Internal observations are plain data;
 * missing and partial reads remain explicit and are never inferred.
 */

export type UnknownReason =
  | "snapshot-unavailable"
  | "availability-not-reported"
  | "not-visible-to-player"
  | "count-not-reported"
  | "field-not-observed"
  | "metadata-unavailable"
  | "pile-unavailable"
  | "incomplete-data"
  | "inconsistent-data"
  | "exact-state-unavailable";

export type Knowledge<T> =
  | { kind: "known"; value: T }
  | { kind: "unknown"; reason: UnknownReason };

export type Observation<T> =
  | Knowledge<T>
  | { kind: "incomplete"; known: T; reason: UnknownReason };

export function knownValue<T>(value: T): Knowledge<T> {
  return { kind: "known", value };
}

export function unknownValue<T>(reason: UnknownReason): Knowledge<T> {
  return { kind: "unknown", reason };
}

export interface CombatPower {
  id: string;
  amount: number;
  /** Only source-verified duration powers may map duration from Amount. */
  duration: Knowledge<number>;
  /** Public PowerModel lifecycle flag; unknown if the live getter was unreadable. */
  skipNextDurationTick: Knowledge<boolean>;
  /** False unless ModifyPowerAmountReceived hooks for a decrement are modeled. */
  durationDecrementHooksVerified?: boolean;
}

export interface CombatPotionSlot {
  slotIndex: number;
  potionId: Knowledge<string | null>;
}

export interface CombatRelic {
  id: string;
  status: Knowledge<number>;
  stackCount: Knowledge<number>;
  isWax: Knowledge<boolean>;
  isMelted: Knowledge<boolean>;
}

export interface CombatCardInstance {
  /**
   * Stringified game model address. Stable while the instance remains alive;
   * never a Scry wrapper or dereferenceable game object.
   */
  instanceId: Knowledge<string>;
  cardId: string;
  upgradeLevel: number;
  currentCost: Knowledge<number>;
  /** Local cost observation excluding global combat cost hooks. */
  localCost: Knowledge<number>;
  defaultCost: Knowledge<number>;
  costsX: Knowledge<boolean>;
  enchantment: Knowledge<string | null>;
  affliction: Knowledge<string | null>;
  isPermanent: boolean;
  hasBeenCycled: boolean;
  cardType: Knowledge<string>;
}

export interface CombatPile {
  /**
   * Identities that were successfully materialized. This can be a strict
   * subset of the native pile when the reader could not materialize every slot.
   */
  knownCards: CombatCardInstance[];
  /** Number of cards whose identities are not known to the engine. */
  unidentifiedCount: Knowledge<number>;
  /** Native total size, independent of successful card materialization. */
  count: Knowledge<number>;
  /** True only when the reader confirms every card slot was materialized. */
  compositionComplete: boolean;
}

export interface PileInvariantIssue {
  code: string;
  message: string;
}

/**
 * Validates the pile accounting invariant:
 * total count = known identities + unidentified slots.
 *
 * An incomplete pile with an unknown total may also have an unknown number of
 * unidentified slots. A complete pile must have no unidentified slots.
 */
export function validateCombatPile(pile: CombatPile): PileInvariantIssue[] {
  const issues: PileInvariantIssue[] = [];
  const knownCount = pile.knownCards.length;

  if (pile.count.kind === "known") {
    const total = pile.count.value;
    if (!Number.isInteger(total) || total < 0) {
      issues.push({ code: "invalid-total-count", message: "Pile total must be a non-negative integer." });
    } else if (knownCount > total) {
      issues.push({ code: "known-cards-exceed-total", message: "Known card identities exceed the observed total." });
    }

    if (pile.unidentifiedCount.kind !== "known") {
      issues.push({ code: "unidentified-count-required", message: "A known total requires a known unidentified-slot count." });
    } else if (
      !Number.isInteger(pile.unidentifiedCount.value) ||
      pile.unidentifiedCount.value < 0 ||
      knownCount + pile.unidentifiedCount.value !== total
    ) {
      issues.push({ code: "pile-count-mismatch", message: "Known identities plus unidentified slots must equal the total." });
    }
  }

  if (pile.unidentifiedCount.kind === "known" &&
      (!Number.isInteger(pile.unidentifiedCount.value) || pile.unidentifiedCount.value < 0)) {
    issues.push({ code: "invalid-unidentified-count", message: "Unidentified slots must be a non-negative integer." });
  }

  if (!pile.compositionComplete && pile.count.kind === "unknown" && pile.unidentifiedCount.kind === "known" && pile.unidentifiedCount.value === 0) {
    issues.push({ code: "partial-pile-claims-no-unknown-slots", message: "An incomplete pile cannot assert zero unidentified slots when its total is unknown." });
  }

  if (pile.compositionComplete) {
    if (pile.unidentifiedCount.kind !== "known" || pile.unidentifiedCount.value !== 0) {
      issues.push({ code: "complete-pile-has-unknown-slots", message: "A complete pile cannot contain unidentified slots." });
    }
    if (pile.count.kind === "known" && pile.count.value !== knownCount) {
      issues.push({ code: "complete-pile-count-mismatch", message: "A complete pile's total must equal its known identity count." });
    }
  }

  return issues;
}

export interface CombatAttackIntent {
  damagePerHit: Knowledge<number>;
  hitCount: Knowledge<number>;
  /** True means the supplied damage already includes the game's damage hooks. */
  damageAlreadyModified: Knowledge<boolean>;
  /** True only when all structured fields are complete and trustworthy. */
  complete: boolean;
  /** False until the enemy's MoveState action has also been source-verified. */
  moveExecutionVerified: boolean;
  /** False until post-ModifyDamage hooks in CreatureCmd.Damage are accounted for. */
  postDamageHooksVerified: boolean;
}

export interface CombatIntent {
  /** Fully qualified runtime intent model class. */
  type: string;
  /** Rendered value label retained for diagnostics. */
  valueLabel: string;
  /** Unknown until the reader can supply verified per-hit values. */
  attack: Knowledge<CombatAttackIntent>;
}

export interface CombatPlayer {
  hp: Knowledge<number>;
  maxHp: Knowledge<number>;
  block: Knowledge<number>;
  energy: Knowledge<number>;
  maxEnergy: Knowledge<number>;
  stars: Knowledge<number>;
  powers: Observation<CombatPower[]>;
  relics: Knowledge<CombatRelic[]>;
  potions: Observation<CombatPotionSlot[]>;
}

export interface CombatEnemy {
  id: string;
  modelId: Knowledge<string>;
  nextMoveId: Knowledge<string>;
  name: Knowledge<string>;
  hp: Knowledge<number>;
  maxHp: Knowledge<number>;
  block: Knowledge<number>;
  powers: Observation<CombatPower[]>;
  /** Current displayed intent only, not a prediction of future enemy moves. */
  currentIntents: Observation<CombatIntent[]>;
}

export type CombatTurnPhase = "player" | "enemy" | "awaiting-observation";

export interface CombatRngState {
  /** Exact, branch-reproducible stream snapshots only. Seeds/counters alone do not qualify. */
  streams: Array<{ id: string; state: string }>;
  exact: true;
}

export interface CombatState {
  schemaVersion: 2;
  combatActive: Knowledge<boolean>;
  turnPhase: Knowledge<CombatTurnPhase>;
  player: CombatPlayer;
  enemies: Knowledge<CombatEnemy[]>;
  roundNumber: Knowledge<number>;
  /** Unknown until every RNG consumer and generator state can be cloned exactly. */
  rng: Knowledge<CombatRngState>;
  piles: {
    draw: CombatPile;
    hand: CombatPile;
    discard: CombatPile;
    exhaust: CombatPile;
    play: CombatPile;
  };
}
