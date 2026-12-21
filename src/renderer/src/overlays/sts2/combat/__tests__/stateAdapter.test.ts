import assert from "node:assert/strict";
import { adaptCombatSnapshot } from "../stateAdapter";
import { validateCombatPile } from "../model";
import { createCombatSnapshotFixture } from "./fixtures";

export function runStateAdapterTests(): void {
  const fixture = createCombatSnapshotFixture();
  const state = adaptCombatSnapshot(fixture);

  // Hidden draw identities and their exact CardPile order are retained.
  assert.deepEqual(state.piles.draw.count, { kind: "known", value: 2 });
  assert.deepEqual(state.piles.draw.knownCards.map((card) => card.cardId), [
    "HIDDEN_DRAW_CARD_A", "HIDDEN_DRAW_CARD_B"
  ]);
  assert.deepEqual(state.piles.draw.unidentifiedCount, { kind: "known", value: 0 });
  assert.equal(state.piles.draw.compositionComplete, true);
  assert.equal(JSON.stringify(state).includes("HIDDEN_DRAW_CARD_A"), true);
  assert.equal(JSON.stringify(state).includes("HIDDEN_DRAW_CARD_B"), true);
  assert.deepEqual(state.piles.play.count, { kind: "known", value: 0 });
  assert.equal(state.piles.play.compositionComplete, true);
  assert.deepEqual(state.roundNumber, { kind: "known", value: 1 });
  assert.deepEqual(state.player.maxEnergy, { kind: "known", value: 3 });
  assert.deepEqual(state.player.stars, { kind: "known", value: 0 });
  assert.deepEqual(state.rng, { kind: "unknown", reason: "exact-state-unavailable" });
  const unavailablePhase = adaptCombatSnapshot({
    piles: fixture.piles,
    enemies: { ...fixture.enemies, isCombatInProgress: null, currentSide: null }
  });
  assert.deepEqual(unavailablePhase.combatActive, { kind: "unknown", reason: "field-not-observed" });
  assert.deepEqual(unavailablePhase.turnPhase, { kind: "unknown", reason: "field-not-observed" });

  if (state.enemies.kind === "known") assert.deepEqual(state.enemies.value[0].nextMoveId, { kind: "known", value: "ATTACK" });

  // Readable empty piles are known-empty, not confused with missing data.
  assert.deepEqual(state.piles.discard.knownCards, []);
  assert.deepEqual(state.piles.discard.unidentifiedCount, { kind: "known", value: 0 });
  assert.deepEqual(state.piles.discard.count, { kind: "known", value: 0 });
  assert.equal(state.piles.discard.compositionComplete, true);

  // A non-materialized pile preserves the total as unidentified slots.
  assert.deepEqual(state.piles.exhaust.knownCards, []);
  assert.deepEqual(state.piles.exhaust.unidentifiedCount, { kind: "known", value: 2 });
  assert.deepEqual(state.piles.exhaust.count, { kind: "known", value: 2 });
  assert.equal(state.piles.exhaust.compositionComplete, false);

  // Hand identities remain available even if a future read materializes only
  // some entries. The unknown slot count is derived from the native total.
  assert.equal(state.piles.hand.knownCards.length, 1);
  assert.equal(state.piles.hand.knownCards[0].cardId, "STRIKE");
  assert.deepEqual(state.piles.hand.unidentifiedCount, { kind: "known", value: 0 });
  assert.equal(state.piles.hand.compositionComplete, true);
  assert.deepEqual(validateCombatPile(state.piles.hand), []);

  const partialFixture = createCombatSnapshotFixture();
  partialFixture.piles.hand = [
    partialFixture.piles.hand[0]
  ];
  partialFixture.piles.handCount = 3;
  partialFixture.piles.availability!.compositions.hand = false;
  const partial = adaptCombatSnapshot(partialFixture);
  assert.equal(partial.piles.hand.knownCards.length, 1);
  assert.deepEqual(partial.piles.hand.count, { kind: "known", value: 3 });
  assert.deepEqual(partial.piles.hand.unidentifiedCount, { kind: "known", value: 2 });
  assert.equal(partial.piles.hand.compositionComplete, false);
  assert.deepEqual(validateCombatPile(partial.piles.hand), []);

  // A complete list establishes its total even if the native count is absent.
  const inferredCountFixture = createCombatSnapshotFixture();
  inferredCountFixture.piles.handCount = null;
  const inferredCount = adaptCombatSnapshot(inferredCountFixture);
  assert.deepEqual(inferredCount.piles.hand.count, { kind: "known", value: 1 });
  assert.deepEqual(inferredCount.piles.hand.unidentifiedCount, { kind: "known", value: 0 });

  // Contradictory native counts remain visible as an invariant violation.
  const inconsistentFixture = createCombatSnapshotFixture();
  inconsistentFixture.piles.handCount = 0;
  const inconsistent = adaptCombatSnapshot(inconsistentFixture);
  assert.deepEqual(inconsistent.piles.hand.count, { kind: "known", value: 0 });
  assert.deepEqual(inconsistent.piles.hand.unidentifiedCount, { kind: "unknown", reason: "inconsistent-data" });
  assert.deepEqual(validateCombatPile(inconsistent.piles.hand).map((issue) => issue.code), [
    "known-cards-exceed-total", "unidentified-count-required"
  ]);

  // Weak/Vulnerable Amount is the countdown decremented by TickDownDuration.
  // SkipNextDurationTick is captured separately from the game's public property.
  const powerFixture = createCombatSnapshotFixture();
  powerFixture.enemies.player!.powers = [{ id: "WEAK_POWER", amount: 2, skipNextDurationTick: true }];
  const powerState = adaptCombatSnapshot(powerFixture);
  assert.equal(powerState.player.powers.kind, "known");
  if (powerState.player.powers.kind === "known") {
    assert.deepEqual(powerState.player.powers.value[0].duration, { kind: "known", value: 2 });
    assert.deepEqual(powerState.player.powers.value[0].skipNextDurationTick, {
      kind: "known", value: true
    });
    assert.equal(powerState.player.powers.value[0].durationDecrementHooksVerified, false);
  }

  // Raw attack intents are not promoted to known per-hit damage from labels.
  assert.equal(state.enemies.kind, "known");
  if (state.enemies.kind === "known") {
    const intents = state.enemies.value[0].currentIntents;
    assert.equal(intents.kind, "known");
    if (intents.kind === "known") {
      assert.equal(intents.value[0].type, "SingleAttackIntent");
      assert.equal(intents.value[0].valueLabel, "6");
      assert.deepEqual(intents.value[0].attack, {
        kind: "known",
        value: {
          damagePerHit: { kind: "unknown", reason: "field-not-observed" },
          hitCount: { kind: "known", value: 1 },
          damageAlreadyModified: { kind: "known", value: true },
          complete: false,
          moveExecutionVerified: false,
          postDamageHooksVerified: false
        }
      });
    }
  }

  // Filtered powers remain unknown to the isolated engine.
  const partialPowers = adaptCombatSnapshot({
    piles: fixture.piles,
    enemies: {
      ...fixture.enemies,
      player: {
        ...fixture.enemies.player!,
        powers: [{ id: "KNOWN_PREFIX_ONLY", amount: 1 }],
        powersComplete: false
      },
      enemies: fixture.enemies.enemies.map((enemy) => ({
        ...enemy,
        powers: [{ id: "KNOWN_PREFIX_ONLY", amount: 1 }],
        powersComplete: false
      }))
    }
  });
  assert.equal(partialPowers.player.powers.kind, "incomplete");
  if (partialPowers.player.powers.kind === "incomplete") {
    assert.equal(partialPowers.player.powers.known[0].id, "KNOWN_PREFIX_ONLY");
  }
  assert.equal(partialPowers.enemies.kind, "known");
  if (partialPowers.enemies.kind === "known") {
    assert.equal(partialPowers.enemies.value[0].powers.kind, "incomplete");
    if (partialPowers.enemies.value[0].powers.kind === "incomplete") {
      assert.equal(partialPowers.enemies.value[0].powers.known[0].id, "KNOWN_PREFIX_ONLY");
    }
  }


  assert.deepEqual(state.player.potions, { kind: "unknown", reason: "field-not-observed" });
  assert.equal(state.piles.draw.knownCards[0].instanceId.kind, "known");
  assert.equal("baseAddress" in state.piles.draw.knownCards[0], false);

  const localOnlyCostFixture = createCombatSnapshotFixture();
  localOnlyCostFixture.piles.hand[0].costIsHookComplete = false;
  const localOnlyCostState = adaptCombatSnapshot(localOnlyCostFixture);
  assert.deepEqual(localOnlyCostState.piles.hand.knownCards[0].currentCost, {
    kind: "unknown", reason: "field-not-observed"
  });
  assert.deepEqual(localOnlyCostState.piles.hand.knownCards[0].localCost, {
    kind: "known", value: 1
  });

  const missingCardIdentityFixture = createCombatSnapshotFixture();
  delete missingCardIdentityFixture.piles.draw[0].instanceId;
  const missingCardIdentity = adaptCombatSnapshot(missingCardIdentityFixture);
  assert.deepEqual(missingCardIdentity.piles.draw.knownCards[0].instanceId, {
    kind: "unknown", reason: "field-not-observed"
  });

  const duplicateEnemyIdentityFixture = createCombatSnapshotFixture();
  duplicateEnemyIdentityFixture.enemies.enemies.push({
    ...duplicateEnemyIdentityFixture.enemies.enemies[0]
  });
  const duplicateEnemyIdentity = adaptCombatSnapshot(duplicateEnemyIdentityFixture);
  assert.deepEqual(duplicateEnemyIdentity.enemies, { kind: "unknown", reason: "incomplete-data" });

  const missingEnemyIdentityFixture = createCombatSnapshotFixture();
  missingEnemyIdentityFixture.enemies.enemies[0].id = null;
  const missingEnemyIdentity = adaptCombatSnapshot(missingEnemyIdentityFixture);
  assert.deepEqual(missingEnemyIdentity.enemies, { kind: "unknown", reason: "incomplete-data" });

  const unknownCostFixture = createCombatSnapshotFixture();
  unknownCostFixture.piles.hand[0].costsX = null;
  const unknownCostState = adaptCombatSnapshot(unknownCostFixture);
  assert.deepEqual(unknownCostState.piles.hand.knownCards[0].costsX, {
    kind: "unknown", reason: "field-not-observed"
  });

  const emptyPotionSlots = adaptCombatSnapshot({
    piles: { ...fixture.piles, potionSlots: [], potionSlotsComplete: true },
    enemies: fixture.enemies
  });
  assert.deepEqual(emptyPotionSlots.player.potions, { kind: "known", value: [] });

  const partialEnemyList = adaptCombatSnapshot({
    piles: fixture.piles,
    enemies: { ...fixture.enemies, enemiesComplete: false }
  });
  assert.deepEqual(partialEnemyList.enemies, { kind: "unknown", reason: "incomplete-data" });

  const orderedEnemiesFixture = createCombatSnapshotFixture();
  orderedEnemiesFixture.enemies.enemies.push({
    ...orderedEnemiesFixture.enemies.enemies[0],
    id: "enemy-second",
    modelId: "SECOND_ENEMY"
  });
  const orderedEnemies = adaptCombatSnapshot(orderedEnemiesFixture);
  if (orderedEnemies.enemies.kind !== "known") throw new Error("Expected complete enemy list.");
  assert.deepEqual(orderedEnemies.enemies.value.map((enemy) => enemy.id), [
    "enemy-1", "enemy-second"
  ]);

  // Relic identity may be known while mutable instance fields remain unknown.
  assert.equal(state.player.relics.kind, "known");
  if (state.player.relics.kind === "known") {
    assert.equal(state.player.relics.value[0].id, "BURNING_BLOOD");
    assert.deepEqual(state.player.relics.value[0].status, { kind: "unknown", reason: "field-not-observed" });
  }

  const potionPartial = adaptCombatSnapshot({
    piles: {
      ...fixture.piles,
      potionSlots: [{ id: "FIRE_POTION", readable: true }, { id: null, readable: false }],
      potionSlotsComplete: false
    },
    enemies: fixture.enemies
  });
  assert.equal(potionPartial.player.potions.kind, "incomplete");
  if (potionPartial.player.potions.kind === "incomplete") {
    assert.deepEqual(potionPartial.player.potions.known[0].potionId, { kind: "known", value: "FIRE_POTION" });
    assert.deepEqual(potionPartial.player.potions.known[1].potionId, { kind: "unknown", reason: "field-not-observed" });
  }

  // Intent absence, successful empty, and incomplete materialization are distinct.
  const unknownIntentState = adaptCombatSnapshot({
    piles: fixture.piles,
    enemies: {
      ...fixture.enemies,
      enemies: [{ ...fixture.enemies.enemies[0], intents: null, intentsComplete: false }]
    }
  });
  if (unknownIntentState.enemies.kind !== "known") throw new Error("Expected enemy list.");
  assert.deepEqual(unknownIntentState.enemies.value[0].currentIntents, {
    kind: "unknown", reason: "field-not-observed"
  });

  const partialIntentState = adaptCombatSnapshot({
    piles: fixture.piles,
    enemies: {
      ...fixture.enemies,
      enemies: [{ ...fixture.enemies.enemies[0], intentsComplete: false }]
    }
  });
  if (partialIntentState.enemies.kind !== "known") throw new Error("Expected enemy list.");
  assert.equal(partialIntentState.enemies.value[0].currentIntents.kind, "incomplete");
  if (partialIntentState.enemies.value[0].currentIntents.kind === "incomplete") {
    assert.equal(partialIntentState.enemies.value[0].currentIntents.known.length, 1);
  }

  const unattestedEmptyEnemy = { ...fixture.enemies.enemies[0], intents: [] };
  delete unattestedEmptyEnemy.intentsComplete;
  const legacyUnattestedEmptyIntent = adaptCombatSnapshot({
    piles: fixture.piles,
    enemies: { ...fixture.enemies, enemies: [unattestedEmptyEnemy] }
  });
  if (legacyUnattestedEmptyIntent.enemies.kind !== "known") throw new Error("Expected enemy list.");
  assert.equal(legacyUnattestedEmptyIntent.enemies.value[0].currentIntents.kind, "incomplete");

  const emptyIntentState = adaptCombatSnapshot({
    piles: fixture.piles,
    enemies: {
      ...fixture.enemies,
      enemies: [{ ...fixture.enemies.enemies[0], intents: [], intentsComplete: true }]
    }
  });
  if (emptyIntentState.enemies.kind !== "known") throw new Error("Expected enemy list.");
  assert.deepEqual(emptyIntentState.enemies.value[0].currentIntents, { kind: "known", value: [] });

  // Instance identity is independent of pile/index and survives a modeled move.
  const movedFixture = createCombatSnapshotFixture();
  const moving = movedFixture.piles.draw[0];
  movedFixture.piles.draw = [movedFixture.piles.draw[1]];
  movedFixture.piles.drawCount = 1;
  movedFixture.piles.hand = [...movedFixture.piles.hand, moving];
  movedFixture.piles.handCount = 2;
  const movedState = adaptCombatSnapshot(movedFixture);
  if (movedState.piles.draw.knownCards.length !== 1) throw new Error("Expected one draw card.");
  assert.deepEqual(movedState.piles.hand.knownCards[1].instanceId, { kind: "known", value: moving.instanceId });

  // Draw identities are retained even if the materialized list is incomplete.
  const partialDrawFixture = createCombatSnapshotFixture();
  partialDrawFixture.piles.draw = [partialDrawFixture.piles.draw[0]];
  partialDrawFixture.piles.availability!.compositions.draw = false;
  const partialDrawState = adaptCombatSnapshot(partialDrawFixture);
  assert.equal(partialDrawState.piles.draw.knownCards.length, 1);
  assert.equal(partialDrawState.piles.draw.compositionComplete, false);
  assert.deepEqual(partialDrawState.piles.draw.unidentifiedCount, { kind: "known", value: 1 });


  const legacyState = adaptCombatSnapshot({
    piles: { draw: [], hand: [], discard: [] },
    enemies: fixture.enemies,
    cardData: fixture.cardData
  });
  assert.equal(legacyState.piles.hand.count.kind, "unknown");
  assert.equal(legacyState.piles.hand.compositionComplete, false);
  assert.deepEqual(legacyState.piles.hand.unidentifiedCount, {
    kind: "unknown",
    reason: "count-not-reported"
  });

  const missingState = adaptCombatSnapshot({ piles: null, enemies: null });
  assert.deepEqual(missingState.piles.hand.knownCards, []);
  assert.deepEqual(missingState.enemies, { kind: "unknown", reason: "snapshot-unavailable" });

  const availability = fixture.piles.availability;
  if (!availability) throw new Error("Fixture must include pile availability.");
  const countUnavailable = adaptCombatSnapshot({
    piles: {
      ...fixture.piles,
      drawCount: null,
      availability: { ...availability, counts: { ...availability.counts, draw: true }, compositions: { ...availability.compositions, draw: false } }
    },
    enemies: fixture.enemies
  });
  assert.deepEqual(countUnavailable.piles.draw.count, {
    kind: "unknown",
    reason: "count-not-reported"
  });
  assert.deepEqual(countUnavailable.piles.draw.unidentifiedCount, {
    kind: "unknown",
    reason: "count-not-reported"
  });
  assert.deepEqual(validateCombatPile(countUnavailable.piles.draw), []);
}
