import assert from "node:assert/strict";
import { adaptCombatSnapshot } from "../stateAdapter";
import { createCombatSnapshotFixture } from "./fixtures";
import { generateCombatActions } from "../actions/generate";

export function runActionTests(): void {
  const fixture = createCombatSnapshotFixture();
  const completeState = adaptCombatSnapshot(fixture);
  const actions = generateCombatActions(completeState);
  assert.equal(actions.kind, "complete");
  assert.deepEqual(actions.actions, [
    {
      kind: "play-card",
      cardInstanceId: "game-card:STRIKE",
      cardId: "STRIKE",
      targetId: "enemy-1"
    },
    { kind: "end-turn" }
  ]);

  // Known identities remain playable, but unidentified slots never become
  // guessed cards or PlayCard actions.
  const partialFixture = createCombatSnapshotFixture();
  partialFixture.piles.handCount = 3;
  partialFixture.piles.availability!.compositions.hand = false;
  const partial = generateCombatActions(adaptCombatSnapshot(partialFixture));
  assert.equal(partial.kind, "uncertain");
  assert.equal(partial.actions.filter((action) => action.kind === "play-card").length, 1);
  assert.equal(partial.actions.some((action) =>
    action.kind === "play-card" && action.cardId !== "STRIKE"
  ), false);
  assert.ok(partial.issues.some((issue) => issue.code === "unknown-hand-cards"));

  const missingIdentityFixture = createCombatSnapshotFixture();
  missingIdentityFixture.piles.hand[0].instanceId = undefined;
  const missingIdentity = generateCombatActions(adaptCombatSnapshot(missingIdentityFixture));
  assert.equal(missingIdentity.kind, "uncertain");
  assert.equal(missingIdentity.actions.some((action) => action.kind === "play-card"), false);
  assert.ok(missingIdentity.issues.some((issue) => issue.code === "card-instance-identity-unknown"));

  // Unsupported cards are excluded rather than turned into no-op actions.
  const unsupportedFixture = createCombatSnapshotFixture();
  unsupportedFixture.piles.hand[0].id = "UNSUPPORTED_CARD";
  const unsupported = generateCombatActions(adaptCombatSnapshot(unsupportedFixture));
  assert.equal(unsupported.kind, "unsupported");
  assert.equal(unsupported.actions.some((action) => action.kind === "play-card"), false);
  assert.ok(unsupported.issues.some((issue) => issue.code === "unsupported-card"));

  // A known but unavailable cost cannot become a playable action.
  const unknownCostFixture = createCombatSnapshotFixture();
  unknownCostFixture.piles.hand[0].cost = null;
  unknownCostFixture.piles.hand[0].defaultCost = null;
  const unknownCost = generateCombatActions(adaptCombatSnapshot(unknownCostFixture));
  assert.equal(unknownCost.kind, "uncertain");
  assert.equal(unknownCost.actions.some((action) => action.kind === "play-card"), false);
}
