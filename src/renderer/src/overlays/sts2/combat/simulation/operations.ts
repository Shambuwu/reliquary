import { cloneCombatState } from "../clone";
import {
  knownValue,
  validateCombatPile,
  type CombatPower,
  type CombatState,
  type Knowledge,
  type Observation
} from "../model";
import {
  knownCheck,
  uncertainCheck,
  unsupportedCheck,
  type SimulationCheck
} from "./types";

export type CombatSideTarget =
  | { side: "player" }
  | { side: "enemy"; enemyId: string };

export function validatePileAccounting(state: CombatState): SimulationCheck<null> {
  const piles = Object.entries(state.piles);
  const errors = piles.flatMap(([name, pile]) =>
    validateCombatPile(pile).map((issue) => ({
      code: `${name}-${issue.code}`,
      message: `${name} pile: ${issue.message}`
    }))
  );
  const seenInstances = new Set<string>();
  for (const [pileName, pile] of piles) {
    for (const card of pile.knownCards) {
      if (card.instanceId.kind !== "known") continue;
      if (seenInstances.has(card.instanceId.value)) {
        errors.push({
          code: "duplicate-card-instance-id",
          message: `Card instance ${card.instanceId.value} appears more than once across observed piles.`
        });
      } else {
        seenInstances.add(card.instanceId.value);
      }
    }
  }
  return errors.length > 0
    ? unsupportedCheck("invalid-pile-accounting", errors.map((issue) => issue.message).join(" "))
    : knownCheck(null);
}

export function spendEnergy(state: CombatState, cost: number): SimulationCheck<CombatState> {
  if (!Number.isInteger(cost) || cost < 0) {
    return unsupportedCheck("invalid-energy-cost", "Energy cost must be a non-negative integer.");
  }
  if (state.player.energy.kind === "unknown") {
    return uncertainCheck("energy-unknown", "Player energy is not known.");
  }
  if (state.player.energy.value < cost) {
    return unsupportedCheck("insufficient-energy", "The action costs more energy than is available.");
  }
  const next = cloneCombatState(state);
  next.player.energy = knownValue(state.player.energy.value - cost);
  return knownCheck(next);
}

function validatePlayerHooks(state: CombatState): SimulationCheck<null> {
  if (state.player.powers.kind !== "known") {
    return uncertainCheck("power-list-unknown", "Player power list is not completely observed.");
  }
  const unsupportedPowers = state.player.powers.value.filter((power) =>
    !["STRENGTH_POWER", "WEAK_POWER", "VULNERABLE_POWER"].includes(power.id)
  );
  if (unsupportedPowers.length > 0) {
    return unsupportedCheck(
      "unsupported-power",
      "Player has unsupported power(s): " + unsupportedPowers.map((power) => power.id).join(", ")
    );
  }
  if (state.player.relics.kind === "unknown") {
    return uncertainCheck("relic-list-unknown", "Player relic list is not completely observed.");
  }
  if (state.player.relics.value.length > 0) {
    return unsupportedCheck(
      "unsupported-relic",
      "Power-application and Block-gain hooks from equipped relics are outside the simulator vertical slice."
    );
  }
  if (state.enemies.kind === "unknown") {
    return uncertainCheck("enemy-list-unknown", "Combat participants are not completely observed.");
  }
  for (const enemy of state.enemies.value) {
    if (enemy.powers.kind !== "known") {
      return uncertainCheck("enemy-power-list-unknown", "Enemy " + enemy.id + " power hooks are not completely observed.");
    }
    const unsupportedEnemyPowers = enemy.powers.value.filter((power) =>
      !["STRENGTH_POWER", "WEAK_POWER", "VULNERABLE_POWER"].includes(power.id)
    );
    if (unsupportedEnemyPowers.length > 0) {
      return unsupportedCheck(
        "unsupported-enemy-power",
        "Enemy " + enemy.id + " has unsupported power hook(s): " +
          unsupportedEnemyPowers.map((power) => power.id).join(", ")
      );
    }
  }
  return knownCheck(null);
}

export function gainBlock(state: CombatState, amount: number): SimulationCheck<CombatState> {
  if (!Number.isInteger(amount) || amount < 0) {
    return unsupportedCheck("invalid-block-amount", "Block gain must be a non-negative integer.");
  }
  const hooks = validatePlayerHooks(state);
  if (hooks.kind !== "known") return hooks;
  if (state.player.block.kind === "unknown") {
    return uncertainCheck("player-block-unknown", "Player Block is not known.");
  }
  if (!Number.isInteger(state.player.block.value) || state.player.block.value < 0) {
    return unsupportedCheck("invalid-player-block", "Observed player Block is not a non-negative integer.");
  }
  const next = cloneCombatState(state);
  next.player.block = knownValue(state.player.block.value + amount);
  return knownCheck(next);
}

/** Applies one or more ordinary hits, consuming target Block before HP. */
export function damageEnemy(
  state: CombatState,
  enemyId: string,
  damagePerHit: number,
  hitCount = 1
): SimulationCheck<CombatState> {
  if (!Number.isInteger(damagePerHit) || damagePerHit < 0 ||
      !Number.isInteger(hitCount) || hitCount < 1) {
    return unsupportedCheck("invalid-damage", "Damage and hit count must be non-negative integers.");
  }
  if (state.enemies.kind === "unknown") {
    return uncertainCheck("enemy-list-unknown", "Enemy identities and states are not completely observed.");
  }

  const index = state.enemies.value.findIndex((enemy) => enemy.id === enemyId);
  if (index < 0) return unsupportedCheck("unknown-target", `Enemy ${enemyId} is not in the observed combat state.`);
  const target = state.enemies.value[index];
  if (target.hp.kind === "unknown" || target.block.kind === "unknown") {
    return uncertainCheck("enemy-defence-unknown", `Enemy ${enemyId} HP or Block is unknown.`);
  }

  const next = cloneCombatState(state);
  if (next.enemies.kind !== "known") {
    return uncertainCheck("enemy-list-unknown", "Enemy list became unavailable while cloning.");
  }
  const updated = next.enemies.value[index];
  // Re-check the cloned knowledge values. Narrowing the source object does
  // not narrow a separately cloned object in TypeScript.
  if (updated.hp.kind === "unknown" || updated.block.kind === "unknown") {
    return uncertainCheck("enemy-defence-unknown", `Enemy ${enemyId} HP or Block became unknown while cloning.`);
  }
  if (!Number.isSafeInteger(updated.hp.value) || updated.hp.value < 0 ||
      !Number.isSafeInteger(updated.block.value) || updated.block.value < 0) {
    return unsupportedCheck("invalid-enemy-defence", `Enemy ${enemyId} HP or Block is invalid.`);
  }
  if (updated.hp.value === 0) {
    return unsupportedCheck("dead-target", `Enemy ${enemyId} is already defeated.`);
  }
  let hp = updated.hp.value;
  let block = updated.block.value;
  for (let hit = 0; hit < hitCount; hit++) {
    if (hp <= 0) break;
    const absorbed = Math.min(block, damagePerHit);
    block -= absorbed;
    hp = Math.max(0, hp - (damagePerHit - absorbed));
    if (hp === 0) {
      return unsupportedCheck(
        "enemy-death-cleanup-unsupported",
        "Enemy death removal and death-trigger ordering are not modeled."
      );
    }
  }
  updated.hp = knownValue(hp);
  updated.block = knownValue(block);
  return knownCheck(next);
}

/**
 * Stacking is modeled only for the three source-verified counter powers.
 * Hook modifiers must be screened by the caller before invoking this operation.
 */
export function applyPower(
  state: CombatState,
  target: CombatSideTarget,
  powerId: string,
  amount: number
): SimulationCheck<CombatState> {
  if (!["STRENGTH_POWER", "WEAK_POWER", "VULNERABLE_POWER"].includes(powerId)) {
    return unsupportedCheck("unsupported-power", `Power ${powerId} has no verified stacking rule.`);
  }
  if (!Number.isInteger(amount) || amount <= 0) {
    return unsupportedCheck("invalid-power-amount", "Power application must be a positive integer.");
  }
  if (target.side === "enemy" && state.enemies.kind === "known" &&
      !state.enemies.value.some((enemy) => enemy.id === target.enemyId)) {
    return unsupportedCheck("unknown-target", `Enemy ${target.enemyId} is not present.`);
  }

  // PowerCmd.Apply runs applier/recipient amount hooks. The current model
  // cannot inspect relic hooks or external applier modifiers, so do not claim
  // an exact amount update when player-side hook sources are present or unknown.
  const playerHooks = validatePlayerHooks(state);
  if (playerHooks.kind !== "known") return playerHooks;

  const next = cloneCombatState(state);
  const powersKnowledge: Observation<CombatPower[]> =
    target.side === "player"
      ? next.player.powers
      : next.enemies.kind === "known"
        ? next.enemies.value.find((enemy) => enemy.id === target.enemyId)?.powers
          ?? { kind: "unknown", reason: "field-not-observed" }
        : { kind: "unknown", reason: "field-not-observed" };

  if (powersKnowledge.kind !== "known") {
    return uncertainCheck("power-list-unknown", "Target power list is not completely observed.");
  }

  const unsupportedExisting = powersKnowledge.value.filter((power) =>
    !["STRENGTH_POWER", "WEAK_POWER", "VULNERABLE_POWER"].includes(power.id)
  );
  if (unsupportedExisting.length > 0) {
    return unsupportedCheck(
      "unsupported-power",
      "Target has unsupported power(s): " + unsupportedExisting.map((power) => power.id).join(", ")
    );
  }

  const powers = powersKnowledge.value.map((power) => ({
    ...power,
    duration: power.duration.kind === "known"
      ? { kind: "known" as const, value: power.duration.value }
      : { kind: "unknown" as const, reason: power.duration.reason },
    skipNextDurationTick: power.skipNextDurationTick.kind === "known"
      ? { kind: "known" as const, value: power.skipNextDurationTick.value }
      : { kind: "unknown" as const, reason: power.skipNextDurationTick.reason }
  }));
  const existing = powers.find((power) => power.id === powerId);
  if (existing) {
    existing.amount += amount;
    // Reapplication can update duration and is affected by power amount hooks.
    // The current snapshot cannot resolve either, so preserve that uncertainty.
    existing.duration = { kind: "unknown", reason: "field-not-observed" };
    existing.skipNextDurationTick = { kind: "unknown", reason: "field-not-observed" };
  }
  else powers.push({
    id: powerId,
    amount,
    duration: { kind: "unknown", reason: "field-not-observed" },
    skipNextDurationTick: { kind: "unknown", reason: "field-not-observed" }
  });

  if (target.side === "player") {
    next.player.powers = knownValue(powers);
  } else {
    if (next.enemies.kind !== "known") {
      return uncertainCheck("enemy-list-unknown", "Enemy list is not completely observed.");
    }
    const enemy = next.enemies.value.find((candidate) => candidate.id === target.enemyId);
    if (!enemy) return unsupportedCheck("unknown-target", `Enemy ${target.enemyId} is not present.`);
    enemy.powers = knownValue(powers);
  }
  return knownCheck(next);
}

function adjustUnknownCount(value: Knowledge<number>, delta: number): Knowledge<number> {
  if (value.kind === "unknown") return value;
  const updated = value.value + delta;
  return updated < 0 ? { kind: "unknown", reason: "inconsistent-data" } : knownValue(updated);
}

function adjustTotalCount(value: Knowledge<number>, delta: number): Knowledge<number> {
  if (value.kind === "unknown") return value;
  const updated = value.value + delta;
  return updated < 0 ? { kind: "unknown", reason: "inconsistent-data" } : knownValue(updated);
}

/** Moves a known hand card to discard without pretending unknown slots are known. */
export function moveHandCardToDiscard(
  state: CombatState,
  instanceId: string
): SimulationCheck<CombatState> {
  const integrity = validatePileAccounting(state);
  if (integrity.kind !== "known") return integrity;

  const index = state.piles.hand.knownCards.findIndex((card) => card.instanceId.kind === "known" && card.instanceId.value === instanceId);
  if (index < 0) {
    return unsupportedCheck("card-not-in-known-hand", "The selected card is not a known identity in the hand.");
  }

  const next = cloneCombatState(state);
  const [card] = next.piles.hand.knownCards.splice(index, 1);
  next.piles.hand.count = adjustTotalCount(next.piles.hand.count, -1);
  if (next.piles.hand.compositionComplete) {
    next.piles.hand.count = knownValue(next.piles.hand.knownCards.length);
    next.piles.hand.unidentifiedCount = knownValue(0);
  }

  next.piles.discard.knownCards.push(card);
  next.piles.discard.count = adjustTotalCount(next.piles.discard.count, 1);
  if (next.piles.discard.compositionComplete) {
    next.piles.discard.count = knownValue(next.piles.discard.knownCards.length);
    next.piles.discard.unidentifiedCount = knownValue(0);
  }

  const nextIntegrity = validatePileAccounting(next);
  return nextIntegrity.kind === "known"
    ? knownCheck(next)
    : unsupportedCheck("invalid-pile-accounting", "Card movement violated pile count invariants.");
}

/**
 * Draws from the observed ordered draw pile. The game consumes Cards.FirstOrDefault(),
 * so index zero is the next card. A partial composition cannot safely identify the
 * next card because failed slots are omitted from the transported array.
 */
export function drawUnknownCards(
  state: CombatState,
  amount: number
): SimulationCheck<CombatState> {
  if (!Number.isInteger(amount) || amount < 0) {
    return unsupportedCheck("invalid-draw-count", "Draw amount must be a non-negative integer.");
  }
  const integrity = validatePileAccounting(state);
  if (integrity.kind !== "known") return integrity;

  const draw = state.piles.draw;
  if (draw.count.kind === "unknown" || draw.unidentifiedCount.kind === "unknown") {
    return uncertainCheck("draw-pile-count-unknown", "Cannot establish how many cards can be drawn.");
  }
  if (amount > draw.count.value) {
    return unsupportedCheck("draw-would-reshuffle", "Drawing beyond the known draw-pile count would require an unmodeled reshuffle.");
  }
  if (amount === 0) return knownCheck(cloneCombatState(state));
  if (!draw.compositionComplete) {
    return uncertainCheck("draw-order-incomplete", "The next card identity is not proven because draw-pile composition is incomplete.");
  }
  if (draw.knownCards.length !== draw.count.value) {
    return unsupportedCheck("draw-pile-invariant", "Complete draw-pile composition does not match its observed count.");
  }

  const next = cloneCombatState(state);
  const drawn = next.piles.draw.knownCards.splice(0, amount);
  next.piles.draw.count = knownValue(next.piles.draw.count.kind === "known" ? next.piles.draw.count.value - amount : 0);
  next.piles.draw.unidentifiedCount = knownValue(0);
  next.piles.draw.compositionComplete = true;

  next.piles.hand.knownCards.push(...drawn);
  next.piles.hand.count = adjustTotalCount(next.piles.hand.count, amount);
  next.piles.hand.unidentifiedCount = adjustUnknownCount(next.piles.hand.unidentifiedCount, 0);
  if (next.piles.hand.compositionComplete) {
    next.piles.hand.count = knownValue(next.piles.hand.knownCards.length);
    next.piles.hand.unidentifiedCount = knownValue(0);
  }

  const nextIntegrity = validatePileAccounting(next);
  return nextIntegrity.kind === "known"
    ? knownCheck(next)
    : unsupportedCheck("invalid-pile-accounting", "Ordered draw violated pile count invariants.");
}
