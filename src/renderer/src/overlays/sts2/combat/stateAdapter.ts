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
  type CombatIntent,
  type CombatRelic,
  type CombatPotionSlot,
  type CombatPile,
  type CombatPower,
  type CombatState,
  type Knowledge,
  type Observation,
  type UnknownReason
} from "./model";

export interface CombatSnapshotInput {
  piles: Sts2PileState | null;
  enemies: Sts2EnemiesState | null;
  cardData?: Sts2CardData | null;
}

type CountedPile = "draw" | "hand" | "discard" | "exhaust" | "play";
type VisiblePile = CountedPile;

function numberKnowledge(value: number | null | undefined): Knowledge<number> {
  return typeof value === "number" && Number.isFinite(value)
    ? knownValue(value)
    : unknownValue("field-not-observed");
}

function booleanKnowledge(value: boolean | null | undefined): Knowledge<boolean> {
  return typeof value === "boolean" ? knownValue(value) : unknownValue("field-not-observed");
}

function powerKnowledge(
  powers: Array<{ id: string; amount: number; skipNextDurationTick?: boolean | null }> | null | undefined,
  complete: boolean | undefined
): Observation<CombatPower[]> {
  if (powers == null) return unknownValue("field-not-observed");
  const mapped = powers
      .filter((power) => !!power.id && Number.isFinite(power.amount))
      .map((power) => ({
        id: power.id,
        amount: power.amount,
        // Weak and Vulnerable are Counter powers whose AfterTurnEnd hook
        // decrements Amount through PowerCmd.TickDownDuration.
        duration: power.id === "WEAK_POWER" || power.id === "VULNERABLE_POWER"
          ? knownValue(power.amount)
          : unknownValue<number>("field-not-observed"),
        // This is read directly from the game's public PowerModel property.
        skipNextDurationTick: booleanKnowledge(power.skipNextDurationTick),
        durationDecrementHooksVerified: false
      }));
  return complete === true ? knownValue(mapped) : { kind: "incomplete", known: mapped, reason: "incomplete-data" };
}

function availabilityReason(piles: Sts2PileState | null): UnknownReason {
  if (!piles) return "snapshot-unavailable";
  if (!piles.availability) return "availability-not-reported";
  return "pile-unavailable";
}

function countFor(piles: Sts2PileState | null, pile: CountedPile): number | null | undefined {
  switch (pile) {
    case "draw":
      return piles?.drawCount;
    case "hand":
      return piles?.handCount;
    case "discard":
      return piles?.discardCount;
    case "exhaust":
      return piles?.exhaustCount;
    case "play":
      return piles?.playCount;
  }
}

function countAvailability(piles: Sts2PileState | null, pile: CountedPile): boolean {
  return piles?.availability?.counts[pile] === true;
}

function compositionAvailability(piles: Sts2PileState | null, pile: VisiblePile): boolean {
  return piles?.availability?.compositions[pile] === true;
}

function pileCount(piles: Sts2PileState | null, pile: CountedPile): Knowledge<number> {
  if (!countAvailability(piles, pile)) {
    return unknownValue(availabilityReason(piles));
  }

  const count = countFor(piles, pile);
  return typeof count === "number" && Number.isInteger(count) && count >= 0
    ? knownValue(count)
    : unknownValue("count-not-reported");
}

function cardInstance(
  card: Sts2Card,
  cardData: Sts2CardData | null | undefined
): CombatCardInstance {
  const metadata = cardData?.[card.id];
  return {
    instanceId: card.instanceId ? knownValue(card.instanceId) : unknownValue("field-not-observed"),
    cardId: card.id,
    upgradeLevel: card.upgradeLevel,
    currentCost: card.costIsHookComplete === true
      ? numberKnowledge(card.cost)
      : unknownValue("field-not-observed"),
    localCost: numberKnowledge(card.cost),
    defaultCost: numberKnowledge(card.defaultCost),
    costsX: booleanKnowledge(card.costsX),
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

function makePile(
  observedCount: Knowledge<number>,
  knownCards: CombatCardInstance[],
  compositionComplete: boolean
): CombatPile {
  let count = observedCount;
  let complete = compositionComplete;

  // Preserve contradictory observations instead of hiding the inconsistency.
  // The validator reports known identities exceeding the native total and
  // the unavailable unidentified-slot count; downstream simulation must stop.
  const countContradictsKnownCards =
    count.kind === "known" && count.value < knownCards.length;
  if (countContradictsKnownCards) complete = false;

  // A complete materialized list itself establishes the total when the native
  // count was unavailable.
  if (complete && count.kind === "unknown") {
    count = knownValue(knownCards.length);
  }

  const unidentifiedCount: Knowledge<number> = countContradictsKnownCards
    ? unknownValue<number>("inconsistent-data")
    : count.kind === "known"
      ? knownValue(count.value - knownCards.length)
      : complete
        ? knownValue(0)
        : unknownValue("count-not-reported");

  return {
    knownCards,
    unidentifiedCount,
    count,
    compositionComplete: complete && unidentifiedCount.kind === "known" && unidentifiedCount.value === 0
  };
}

function visiblePile(
  piles: Sts2PileState | null,
  pileName: VisiblePile,
  cards: Sts2Card[] | undefined,
  cardData: Sts2CardData | null | undefined
): CombatPile {
  const count = pileCount(piles, pileName);
  const knownCards = (cards ?? []).map((card) => cardInstance(card, cardData));
  // A verified zero count plus complete composition availability is enough
  // to establish an empty pile even when the reader omits its empty array.
  // Missing materialization of a non-empty pile remains incomplete.
  const complete =
    compositionAvailability(piles, pileName) &&
    (cards != null || (count.kind === "known" && count.value === 0));
  return makePile(count, knownCards, complete);
}

function drawPile(
  piles: Sts2PileState | null,
  cardData: Sts2CardData | null | undefined
): CombatPile {
  return visiblePile(piles, "draw", piles?.draw, cardData);
}

function playerRelics(piles: Sts2PileState | null): Knowledge<CombatRelic[]> {
  const relicIds = piles?.relics;
  if (!piles?.availability || piles.availability.relics !== true || relicIds == null) {
    return unknownValue(availabilityReason(piles));
  }
  return knownValue(relicIds.map((id, index) => {
    const observed = piles.relicInstances?.[index];
    return {
      id,
      status: numberKnowledge(observed?.status),
      stackCount: numberKnowledge(observed?.stackCount),
      isWax: booleanKnowledge(observed?.isWax),
      isMelted: booleanKnowledge(observed?.isMelted)
    };
  }));
}

function playerPotions(piles: Sts2PileState | null): Observation<CombatPotionSlot[]> {
  if (piles?.potionSlots == null) return unknownValue("field-not-observed");
  const slots = piles.potionSlots.map((slot, slotIndex) => ({
    slotIndex,
    potionId: slot.readable ? knownValue(slot.id) : unknownValue<string | null>("field-not-observed")
  }));
  return piles.potionSlotsComplete === true && piles.potionSlots.every((slot) => slot.readable)
    ? knownValue(slots)
    : { kind: "incomplete", known: slots, reason: "incomplete-data" };
}

function enemyState(enemies: Sts2EnemiesState["enemies"]): CombatEnemy[] | null {
  if (enemies.some((enemy) => !enemy.id)) return null;
  const enemyIds = enemies.map((enemy) => enemy.id as string);
  if (new Set(enemyIds).size !== enemyIds.length) return null;
  return enemies.map((enemy) => {
    const intents = enemy.intents;
    const currentIntents: Observation<CombatIntent[]> =
      intents == null
        ? unknownValue("field-not-observed")
        : enemy.intentsComplete !== true
          ? { kind: "incomplete", known: intents.map((intent) => ({
              type: intent.type,
              valueLabel: intent.valueLabel,
              attack: intent.type.endsWith("SingleAttackIntent") || intent.type.endsWith("MultiAttackIntent")
                ? knownValue({
                    damagePerHit: numberKnowledge(intent.damagePerHit),
                    hitCount: numberKnowledge(intent.hitCount),
                    damageAlreadyModified: booleanKnowledge(intent.damageAlreadyModified),
                    complete: intent.attackDataComplete === true,
                    moveExecutionVerified: false,
                    postDamageHooksVerified: false
                  })
                : unknownValue("field-not-observed")
            })), reason: "incomplete-data" }
          : knownValue(intents.map((intent) => ({
              type: intent.type,
              valueLabel: intent.valueLabel,
              attack: intent.type.endsWith("SingleAttackIntent") || intent.type.endsWith("MultiAttackIntent")
                ? knownValue({
                    damagePerHit: numberKnowledge(intent.damagePerHit),
                    hitCount: numberKnowledge(intent.hitCount),
                    damageAlreadyModified: booleanKnowledge(intent.damageAlreadyModified),
                    complete: intent.attackDataComplete === true,
                    // Intent preview is not the MoveState action body.
                    moveExecutionVerified: false,
                    postDamageHooksVerified: false
                  })
                : unknownValue("field-not-observed")
            })));
    return {
      id: enemy.id!,
      modelId: enemy.modelId
        ? knownValue(enemy.modelId)
        : unknownValue("field-not-observed"),
      nextMoveId: enemy.nextMoveId
        ? knownValue(enemy.nextMoveId)
        : unknownValue("field-not-observed"),
      name: enemy.name
        ? knownValue(enemy.name)
        : unknownValue("field-not-observed"),
      hp: numberKnowledge(enemy.currentHp),
      maxHp: numberKnowledge(enemy.maxHp),
      block: numberKnowledge(enemy.block),
      powers: powerKnowledge(enemy.powers, enemy.powersComplete),
      currentIntents
    };
  });
}

/**
 * Converts a renderer-facing snapshot into the independent combat model.
 *
 * Ordered internal pile identities are copied as plain data. Partially
 * materialized identities remain alongside an explicit unknown-slot count.
 */
export function adaptCombatSnapshot(input: CombatSnapshotInput): CombatState {
  const piles = input.piles;
  const enemiesState = input.enemies;
  const playerState = enemiesState?.player ?? null;

  const adaptedEnemies = enemiesState && enemiesState.enemiesComplete === true
    ? enemyState(enemiesState.enemies)
    : null;

  const turnPhase =
    enemiesState?.currentSide === 1
      ? knownValue("player" as const)
      : enemiesState?.currentSide === 2
        ? knownValue("enemy" as const)
        : unknownValue<"player" | "enemy" | "awaiting-observation">("field-not-observed");

  return {
    schemaVersion: 2,
    combatActive: enemiesState
      ? booleanKnowledge(enemiesState.isCombatInProgress)
      : unknownValue("snapshot-unavailable"),
    turnPhase,
    player: {
      hp: numberKnowledge(playerState?.currentHp),
      maxHp: numberKnowledge(playerState?.maxHp),
      block: numberKnowledge(playerState?.block),
      energy: numberKnowledge(playerState?.energy),
      maxEnergy: numberKnowledge(playerState?.maxEnergy),
      stars: numberKnowledge(playerState?.stars),
      powers: powerKnowledge(playerState?.powers, playerState?.powersComplete),
      relics: playerRelics(piles),
      potions: playerPotions(piles)
    },
    enemies: !enemiesState
      ? unknownValue("snapshot-unavailable")
      : enemiesState.enemiesComplete !== true || adaptedEnemies === null
        ? unknownValue("incomplete-data")
        : knownValue(adaptedEnemies),
    roundNumber: numberKnowledge(enemiesState?.roundNumber),
    // Run/player/monster RNG seed+counter snapshots do not establish exact PRNG state.
    rng: unknownValue("exact-state-unavailable"),
    piles: {
      draw: drawPile(piles, input.cardData),
      hand: visiblePile(piles, "hand", piles?.hand, input.cardData),
      discard: visiblePile(piles, "discard", piles?.discard, input.cardData),
      exhaust: visiblePile(piles, "exhaust", piles?.exhaust, input.cardData),
      play: visiblePile(piles, "play", piles?.play, input.cardData)
    }
  };
}
