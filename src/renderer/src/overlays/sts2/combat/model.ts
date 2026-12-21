/**
 * Search-engine domain model.
 *
 * This module deliberately has no dependency on React, Scry, IPC, or the
 * existing Combat Advisor planner. Information that is not observable by the
 * player is represented explicitly as unknown rather than inferred.
 */

export type UnknownReason =
  | "snapshot-unavailable"
  | "availability-not-reported"
  | "not-visible-to-player"
  | "count-not-reported"
  | "field-not-observed"
  | "metadata-unavailable"
  | "pile-unavailable"
  | "incomplete-data";

export type Knowledge<T> =
  | { kind: "known"; value: T }
  | { kind: "unknown"; reason: UnknownReason };

export function knownValue<T>(value: T): Knowledge<T> {
  return { kind: "known", value };
}

export function unknownValue<T>(reason: UnknownReason): Knowledge<T> {
  return { kind: "unknown", reason };
}

export interface CombatPower {
  id: string;
  amount: number;
}

export interface CombatPotion {
  id: string;
  name?: string;
}

export interface CombatCardInstance {
  /**
   * Snapshot-local identity. It is stable within a single adapted state, not
   * across game polls. A future adapter can use a game instance identity if one
   * becomes available and is safe to expose.
   */
  instanceId: string;
  cardId: string;
  upgradeLevel: number;
  currentCost: Knowledge<number>;
  defaultCost: Knowledge<number>;
  costsX: boolean;
  enchantment: Knowledge<string | null>;
  affliction: Knowledge<string | null>;
  isPermanent: boolean;
  hasBeenCycled: boolean;
  cardType: Knowledge<string>;
}

export interface CombatPile {
  /**
   * Card identities are available only for piles the player can inspect.
   * Draw-pile composition is always unknown to the combat engine.
   */
  composition: Knowledge<CombatCardInstance[]>;
  /** Count can be known even when composition is hidden or unavailable. */
  count: Knowledge<number>;
}

export interface CombatIntent {
  type: string;
  valueLabel: string;
}

export interface CombatPlayer {
  hp: Knowledge<number>;
  maxHp: Knowledge<number>;
  block: Knowledge<number>;
  energy: Knowledge<number>;
  /** Stars are not part of the current Scry combat snapshot. */
  stars: Knowledge<number>;
  powers: Knowledge<CombatPower[]>;
  relics: Knowledge<string[]>;
  /** Potion slots/actions are not part of the current Scry combat snapshot. */
  potions: Knowledge<CombatPotion[]>;
}

export interface CombatEnemy {
  id: string;
  modelId: Knowledge<string>;
  name: Knowledge<string>;
  hp: Knowledge<number>;
  maxHp: Knowledge<number>;
  block: Knowledge<number>;
  powers: Knowledge<CombatPower[]>;
  /** Current displayed intent only, not a prediction of future enemy moves. */
  currentIntents: Knowledge<CombatIntent[]>;
}

export type CombatTurnPhase = "player" | "enemy";

export interface CombatState {
  schemaVersion: 1;
  combatActive: Knowledge<boolean>;
  turnPhase: Knowledge<CombatTurnPhase>;
  player: CombatPlayer;
  enemies: Knowledge<CombatEnemy[]>;
  piles: {
    draw: CombatPile;
    hand: CombatPile;
    discard: CombatPile;
    exhaust: CombatPile;
  };
}
