import assert from "node:assert/strict";
import { adaptCombatSnapshot } from "../stateAdapter";
import { createCombatSnapshotFixture } from "./fixtures";
import { simulateCombatAction } from "../simulation/simulator";
import { resolveCurrentEnemyTurn } from "../simulation/enemyTurn";

export function runSimulatorTests(): void {
  const fixture = createCombatSnapshotFixture();
  fixture.piles.relics = [];
  const state = adaptCombatSnapshot(fixture);
  const card = state.piles.hand.knownCards[0];

  const played = simulateCombatAction(state, {
    kind: "play-card",
    cardInstanceId: card.instanceId,
    cardId: card.cardId,
    targetId: "enemy-1"
  });
  assert.equal(played.kind, "deterministic");
  if (played.kind === "deterministic") {
    assert.deepEqual(played.state.player.energy, { kind: "known", value: 2 });
    assert.deepEqual(played.state.piles.hand.count, { kind: "known", value: 0 });
    assert.deepEqual(played.state.piles.discard.count, { kind: "known", value: 1 });
    assert.equal(played.state.enemies.kind, "known");
    if (played.state.enemies.kind === "known") {
      assert.deepEqual(played.state.enemies.value[0].hp, { kind: "known", value: 14 });
    }
  }

  const unknownCardPlay = simulateCombatAction({
    ...state,
    piles: {
      ...state.piles,
      hand: { ...state.piles.hand, compositionComplete: false, unidentifiedCount: { kind: "known", value: 1 }, count: { kind: "known", value: 2 } }
    }
  }, {
    kind: "play-card",
    cardInstanceId: card.instanceId,
    cardId: card.cardId,
    targetId: "enemy-1"
  });
  // Even an otherwise-playable known card cannot produce a search successor
  // when the action list is incomplete due to unidentified hand slots.
  assert.equal(unknownCardPlay.kind, "uncertain");
  assert.equal("state" in unknownCardPlay, false);

  const enemyPhase = { ...state, turnPhase: { kind: "known" as const, value: "enemy" as const } };
  const enemyTurn = resolveCurrentEnemyTurn(enemyPhase);
  assert.equal(enemyTurn.kind, "uncertain");
  assert.equal("state" in enemyTurn, false);

  const endTurn = simulateCombatAction(state, { kind: "end-turn" });
  assert.equal(endTurn.kind, "uncertain");
  assert.equal("state" in endTurn, false);
}
