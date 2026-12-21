import assert from "node:assert/strict";
import { adaptCombatSnapshot } from "../stateAdapter";
import { createCombatSnapshotFixture } from "./fixtures";

export function runStateAdapterTests(): void {
  const fixture = createCombatSnapshotFixture();
  const state = adaptCombatSnapshot(fixture);

  // The draw-pile count is observed separately from its hidden composition.
  assert.deepEqual(state.piles.draw.count, { kind: "known", value: 2 });
  assert.deepEqual(state.piles.draw.composition, {
    kind: "unknown",
    reason: "not-visible-to-player"
  });
  assert.equal(JSON.stringify(state).includes("HIDDEN_DRAW_CARD_A"), false);
  assert.equal(JSON.stringify(state).includes("HIDDEN_DRAW_CARD_B"), false);

  // Readable empty piles are known-empty, not confused with missing data.
  assert.deepEqual(state.piles.discard.composition, { kind: "known", value: [] });
  assert.deepEqual(state.piles.discard.count, { kind: "known", value: 0 });

  // An unavailable pile is unknown even if the transport has an empty array.
  assert.deepEqual(state.piles.exhaust.composition, {
    kind: "unknown",
    reason: "pile-unavailable"
  });
  assert.deepEqual(state.piles.exhaust.count, { kind: "known", value: 2 });

  // Hand composition is known only because the provider explicitly marked it readable.
  assert.equal(state.piles.hand.composition.kind, "known");
  if (state.piles.hand.composition.kind === "known") {
    assert.equal(state.piles.hand.composition.value[0].cardId, "STRIKE");
  }

  // A filtered powers list is retained for legacy UI consumers but marked unknown
  // to the new engine when the reader reports an incomplete collection.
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

  // No current Scry fields exist for Stars or potions. They remain unknown.
  assert.deepEqual(state.player.stars, {
    kind: "unknown",
    reason: "field-not-observed"
  });
  assert.deepEqual(state.player.potions, {
    kind: "unknown",
    reason: "field-not-observed"
  });

  // Missing availability metadata fails closed instead of treating arrays as verified.
  const legacyState = adaptCombatSnapshot({
    piles: { draw: [], hand: [], discard: [] },
    enemies: fixture.enemies,
    cardData: fixture.cardData
  });
  assert.deepEqual(legacyState.piles.hand.composition, {
    kind: "unknown",
    reason: "availability-not-reported"
  });
  assert.deepEqual(legacyState.piles.draw.count, {
    kind: "unknown",
    reason: "availability-not-reported"
  });

  // A missing snapshot is different from a known-empty set of piles.
  const missingState = adaptCombatSnapshot({
    piles: null,
    enemies: null
  });
  assert.deepEqual(missingState.piles.hand.composition, {
    kind: "unknown",
    reason: "snapshot-unavailable"
  });
  assert.deepEqual(missingState.enemies, {
    kind: "unknown",
    reason: "snapshot-unavailable"
  });

  // Count may be unavailable even while the pile itself is readable.
  const availability = fixture.piles.availability;
  if (!availability) throw new Error("Fixture must include pile availability.");
  const countUnavailable = adaptCombatSnapshot({
    piles: {
      ...fixture.piles,
      drawCount: null,
      availability: {
        ...availability,
        counts: {
          ...availability.counts,
          draw: true
        }
      }
    },
    enemies: fixture.enemies
  });
  assert.deepEqual(countUnavailable.piles.draw.count, {
    kind: "unknown",
    reason: "count-not-reported"
  });
}
