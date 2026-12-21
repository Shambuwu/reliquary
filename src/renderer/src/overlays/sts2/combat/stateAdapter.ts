import type {
  Sts2Card,
  Sts2CardData,
  Sts2EnemiesState,
  Sts2PileState
} from "@shared/types";
import {
  knownValue,
  unknownValue,
  type CombatCardInstance,
  type CombatEnemy,
  type CombatPile,
  type CombatPower,
  type CombatState,
  type Knowledge,
  type UnknownReason
} from "./model";

export interface CombatSnapshotInput {
  piles: Sts2PileState | null;
  enemies: Sts2EnemiesState | null;
  cardData?: Sts2CardData | null;
}

function numberKnowledge(value: number | null | undefined): Knowledge<number> {
  return typeof value === "number" && Number.isFinite(value)
    ? knownValue(value)
    : unknownValue("field-not-observed");
}

function powerKnowledge(
  powers: Array<{ id: string; amount: number }> | null | undefined
): Knowledge<CombatPower[]> {
  if (powers == null) return unknownValue("field-not-observed");
  return knownValue(
    powers
      .filter((power) => !!power.id && Number.isFinite(power.amount))
      .map((power) => ({ id: power.id, amount: power.amount }))
  );
}

function availabilityReason(piles: Sts2PileState | null): UnknownReason {
  if (!piles) return "snapshot-unavailable";
  if (!piles.availability) return "availability-not-reported";
  return "pile-unavailable";
}

function isAvailable(
  piles: Sts2PileState | null,
  pile: "draw" | "hand" | "discard" | "exhaust" | "relics"
): boolean {
  return piles?.availability?.[pile] === true;
}

function cardInstance(
  card: Sts2Card,
  pileName: "hand" | "discard" | "exhaust",
  index: number,
  cardData: Sts2CardData | null | undefined
): CombatCardInstance {
  const metadata = cardData?.[card.id];
  return {
    instanceId: pileName + ":" + String(index) + ":" + card.id,
    cardId: card.id,
    upgradeLevel: card.upgradeLevel,
    currentCost: numberKnowledge(card.cost),
    defaultCost: numberKnowledge(card.defaultCost),
    costsX: card.costsX,
    enchantment: knownValue(card.enchantment),
    affliction:
      card.affliction === undefined
        ? unknownValue("field-not-observed")
        : knownValue(card.affliction),
    isPermanent: card.isPermanent,
    hasBeenCycled: card.hasBeenCycled,
    cardType: metadata?.type
      ? knownValue(metadata.type.toLowerCase())
      : unknownValue("metadata-unavailable")
  };
}

function visiblePile(
  piles: Sts2PileState | null,
  pileName: "hand" | "discard" | "exhaust",
  cards: Sts2Card[] | undefined,
  cardData: Sts2CardData | null | undefined
): CombatPile {
  if (!isAvailable(piles, pileName) || !cards) {
    const reason = availabilityReason(piles);
    return {
      composition: unknownValue(reason),
      count: unknownValue(reason)
    };
  }

  return {
    composition: knownValue(cards.map((card, index) => cardInstance(card, pileName, index, cardData))),
    count: knownValue(cards.length)
  };
}

function drawPile(piles: Sts2PileState | null): CombatPile {
  if (!isAvailable(piles, "draw")) {
    const reason = availabilityReason(piles);
    return {
      composition: unknownValue("not-visible-to-player"),
      count: unknownValue(reason)
    };
  }

  const count = piles?.drawCount;
  return {
    // Deliberately do not read or copy piles.draw. Scry can observe card
    // identities here, but draw-pile composition and ordering are not player
    // information and must not enter the search engine's state.
    composition: unknownValue("not-visible-to-player"),
    count:
      typeof count === "number" && Number.isInteger(count) && count >= 0
        ? knownValue(count)
        : unknownValue("count-not-reported")
  };
}

function playerRelics(piles: Sts2PileState | null): Knowledge<string[]> {
  if (!isAvailable(piles, "relics") || !piles?.relics) {
    return unknownValue(availabilityReason(piles));
  }
  return knownValue([...piles.relics]);
}

function enemyState(enemies: Sts2EnemiesState["enemies"]): CombatEnemy[] {
  return enemies.map((enemy, index) => ({
    id: enemy.id ?? "enemy-" + String(index + 1),
    modelId: enemy.modelId
      ? knownValue(enemy.modelId)
      : unknownValue("field-not-observed"),
    name: enemy.name
      ? knownValue(enemy.name)
      : unknownValue("field-not-observed"),
    hp: numberKnowledge(enemy.currentHp),
    maxHp: numberKnowledge(enemy.maxHp),
    block: numberKnowledge(enemy.block),
    powers: powerKnowledge(enemy.powers),
    currentIntents: knownValue(
      (enemy.intents ?? []).map((intent) => ({
        type: intent.type,
        valueLabel: intent.valueLabel
      }))
    )
  }));
}

/**
 * Converts a renderer-facing snapshot into the independent combat model.
 *
 * The adapter is fail-closed: pile composition is trusted only when the Scry
 * provider explicitly marks that pile as available. Draw-pile identities are
 * never copied, even when present in the input snapshot.
 */
export function adaptCombatSnapshot(input: CombatSnapshotInput): CombatState {
  const piles = input.piles;
  const enemiesState = input.enemies;
  const playerState = enemiesState?.player ?? null;

  const turnPhase =
    enemiesState?.currentSide === 1
      ? knownValue("player" as const)
      : enemiesState?.currentSide === 2
        ? knownValue("enemy" as const)
        : unknownValue<"player" | "enemy">("field-not-observed");

  return {
    schemaVersion: 1,
    combatActive: enemiesState
      ? knownValue(enemiesState.isCombatInProgress)
      : unknownValue("snapshot-unavailable"),
    turnPhase,
    player: {
      hp: numberKnowledge(playerState?.currentHp),
      maxHp: numberKnowledge(playerState?.maxHp),
      block: numberKnowledge(playerState?.block),
      energy: numberKnowledge(playerState?.energy),
      stars: unknownValue("field-not-observed"),
      powers: powerKnowledge(playerState?.powers),
      relics: playerRelics(piles),
      potions: unknownValue("field-not-observed")
    },
    enemies: enemiesState
      ? knownValue(enemyState(enemiesState.enemies))
      : unknownValue("snapshot-unavailable"),
    piles: {
      draw: drawPile(piles),
      hand: visiblePile(piles, "hand", piles?.hand, input.cardData),
      discard: visiblePile(piles, "discard", piles?.discard, input.cardData),
      exhaust: visiblePile(piles, "exhaust", piles?.exhaust, input.cardData)
    }
  };
}
