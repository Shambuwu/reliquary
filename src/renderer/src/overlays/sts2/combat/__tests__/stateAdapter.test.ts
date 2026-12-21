import assert from "node:assert/strict";
import { adaptCombatSnapshot } from "../stateAdapter";
import { validateCombatPile } from "../model";
import { createCombatSnapshotFixture } from "./fixtures";

export function runStateAdapterTests(): void {
  const fixture = createCombatSnapshotFixture();
  const state = adaptCombatSnapshot(fixture);

  // The draw-pile count is observed separately from hidden composition.
  assert.deepEqual(state.piles.draw.count, { kind: "known", value: 2 });
  assert.deepEqual(state.piles.draw.knownCards, []);
  assert.deepEqual(state.piles.draw.unidentifiedCount, { kind: "known", value: 2 });
  assert.equal(state.piles.draw.compositionComplete, false);
  assert.equal(JSON.stringify(state).includes("HIDDEN_DRAW_CARD_A"), false);
  assert.equal(JSON.stringify(state).includes("HIDDEN_DRAW_CARD_B"), false);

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
  // The reader can separately observe SkipNextDurationTick.
  const powerFixture = createCombatSnapshotFixture();
  powerFixture.enemies.player!.powers = [{
    id: "WEAK_POWER", amount: 2, skipNextDurationTick: true
  }];
  const powerState = adaptCombatSnapshot(powerFixture);
  assert.equal(powerState.player.powers.kind, "known");
  if (powerState.player.powers.kind === "known") {
    assert.deepEqual(powerState.player.powers.value[0].duration, { kind: "known", value: 2 });
    assert.deepEqual(powerState.player.powers.value[0].skipNextDurationTick, { kind: "known", value: true });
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
          hitCount: { kind: "unknown", reason: "field-not-observed" },
          damageAlreadyModified: { kind: "unknown", reason: "field-not-observed" },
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
  assert.deepEqual(partialPowers.player.powers, {
    kind: "unknown",
    reason: "incomplete-data"
  });
  assert.equal(partialPowers.enemies.kind, "known");
  if (partialPowers.enemies.kind === "known") {
    assert.deepEqual(partialPowers.enemies.value[0].powers, {
      kind: "unknown",
      reason: "incomplete-data"
    });
  }

  assert.deepEqual(state.player.stars, { kind: "unknown", reason: "field-not-observed" });
  assert.deepEqual(state.player.potions, { kind: "unknown", reason: "field-not-observed" });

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
      availability: { ...availability, counts: { ...availability.counts, draw: true } }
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
