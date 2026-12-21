import assert from "node:assert/strict";
import { adaptCombatSnapshot } from "../stateAdapter";
import { createCombatSnapshotFixture } from "./fixtures";
import { simulateCombatAction } from "../simulation/simulator";
import { parseDisplayedAttackIntent, resolveCurrentEnemyTurn } from "../simulation/enemyTurn";

export function runSimulatorTests(): void {
  const fixture = createCombatSnapshotFixture();
  fixture.piles.relics = [];
  const state = adaptCombatSnapshot(fixture);
  const card = state.piles.hand.knownCards[0];

  const played = simulateCombatAction(state, {
    kind: "play-card", cardInstanceId: card.instanceId, cardId: card.cardId, targetId: "enemy-1"
  });
  assert.equal(played.kind, "deterministic");
  if (played.kind === "deterministic") {
    assert.deepEqual(played.state.player.energy, { kind: "known", value: 2 });
    assert.deepEqual(played.state.piles.hand.count, { kind: "known", value: 0 });
    assert.deepEqual(played.state.piles.discard.count, { kind: "known", value: 1 });
    assert.equal(played.state.enemies.kind, "known");
    if (played.state.enemies.kind === "known") assert.deepEqual(played.state.enemies.value[0].hp, { kind: "known", value: 14 });
    assert.deepEqual(played.events.map((event) => event.type), ["card-played", "damage-dealt"]);
  }

  const partialState = {
    ...state,
    piles: {
      ...state.piles,
      hand: { ...state.piles.hand, compositionComplete: false, unidentifiedCount: { kind: "known" as const, value: 1 }, count: { kind: "known" as const, value: 2 } }
    }
  };
  const unknownCardPlay = simulateCombatAction(partialState, {
    kind: "play-card", cardInstanceId: card.instanceId, cardId: card.cardId, targetId: "enemy-1"
  });
  assert.equal(unknownCardPlay.kind, "uncertain");
  assert.equal("state" in unknownCardPlay, false);

  const enemyPhase = { ...state, turnPhase: { kind: "known" as const, value: "enemy" as const } };
  const enemyTurn = resolveCurrentEnemyTurn(enemyPhase);
  assert.equal(enemyTurn.kind, "deterministic");
  if (enemyTurn.kind === "deterministic") {
    assert.deepEqual(enemyTurn.state.player.hp, { kind: "known", value: 36 });
    assert.deepEqual(enemyTurn.state.player.block, { kind: "known", value: 0 });
    assert.deepEqual(enemyTurn.state.turnPhase, { kind: "known", value: "awaiting-observation" });
  }

  const endTurn = simulateCombatAction(state, { kind: "end-turn" });
  assert.equal(endTurn.kind, "deterministic");
  if (endTurn.kind === "deterministic") {
    assert.deepEqual(endTurn.state.player.hp, { kind: "known", value: 36 });
    assert.deepEqual(endTurn.state.player.block, { kind: "known", value: 0 });
    assert.deepEqual(endTurn.state.player.energy, { kind: "known", value: 3 });
    assert.deepEqual(endTurn.state.turnPhase, { kind: "known", value: "awaiting-observation" });
    assert.deepEqual(endTurn.state.piles.hand.count, { kind: "known", value: 0 });
    assert.deepEqual(endTurn.state.piles.discard.count, { kind: "known", value: 1 });
    assert.ok(endTurn.state.enemies.kind === "known" && endTurn.state.enemies.value[0].currentIntents.kind === "unknown");
    assert.deepEqual(endTurn.events.map((event) => event.type), ["turn-ended", "damage-dealt", "turn-ended"]);
  }

  const multi = parseDisplayedAttackIntent({
    type: "MultiAttackIntent", valueLabel: "[gold]4[/gold] x 3",
    attack: { kind: "unknown", reason: "field-not-observed" }
  });
  assert.deepEqual(multi, { damagePerHit: 4, hitCount: 3 });
  const single = parseDisplayedAttackIntent({
    type: "SingleAttackIntent", valueLabel: "6",
    attack: { kind: "unknown", reason: "field-not-observed" }
  });
  assert.deepEqual(single, { damagePerHit: 6, hitCount: 1 });
  const deathBlow = parseDisplayedAttackIntent({
    type: "DeathBlowIntent", valueLabel: "30",
    attack: { kind: "unknown", reason: "field-not-observed" }
  });
  assert.equal("kind" in deathBlow && deathBlow.kind, "unsupported");
  const unknownIntent = parseDisplayedAttackIntent({
    type: "BuffIntent", valueLabel: "6",
    attack: { kind: "unknown", reason: "field-not-observed" }
  });
  assert.equal("kind" in unknownIntent && unknownIntent.kind, "unsupported");

  // Player-side debuff lifecycle remains uncertain when duration metadata is absent.
  const weakFixture = createCombatSnapshotFixture();
  weakFixture.piles.relics = [];
  weakFixture.enemies.player!.powers = [{ id: "WEAK_POWER", amount: 1 }];
  const weakState = adaptCombatSnapshot(weakFixture);
  const weakEndTurn = simulateCombatAction(weakState, { kind: "end-turn" });
  assert.equal(weakEndTurn.kind, "uncertain");
  assert.equal("state" in weakEndTurn, false);
}