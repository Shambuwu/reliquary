import assert from "node:assert/strict";
import { adaptCombatSnapshot } from "../stateAdapter";
import { createCombatSnapshotFixture } from "./fixtures";
import { spendEnergy, gainBlock, damageEnemy, applyPower, drawUnknownCards, moveHandCardToDiscard } from "../simulation/operations";
import { generateCombatActions } from "../actions/generate";
import { resolveCardEffects } from "../simulation/effects";
import { knownValue, unknownValue, type CombatEnemy, type CombatPower, type CombatState } from "../model";

export function runSimulationTests(): void {
  const fixture = createCombatSnapshotFixture();
  fixture.piles.relics = [];
  const state = adaptCombatSnapshot(fixture);

  const spent = spendEnergy(state, 1);
  assert.equal(spent.kind, "known");
  if (spent.kind === "known") {
    assert.deepEqual(spent.value.player.energy, { kind: "known", value: 2 });
    assert.deepEqual(state.player.energy, { kind: "known", value: 3 });
  }
  assert.equal(spendEnergy(state, 4).kind, "unsupported");
  const unknownEnergy = {
    ...state,
    player: { ...state.player, energy: { kind: "unknown" as const, reason: "field-not-observed" as const } }
  };
  assert.equal(spendEnergy(unknownEnergy, 1).kind, "uncertain");

  const blocked = gainBlock(state, 3);
  assert.equal(blocked.kind, "known");
  if (blocked.kind === "known") assert.deepEqual(blocked.value.player.block, { kind: "known", value: 5 });


  // Hooks on any combat participant may change damage or Block, not just
  // powers on the selected target. Incomplete/unsupported listeners stop the
  // transition instead of being silently ignored.
  if (state.enemies.kind === "known") {
    const otherEnemyUnknownHooks: CombatState = {
      ...state,
      enemies: knownValue<CombatEnemy[]>([
        ...state.enemies.value,
        {
          ...state.enemies.value[0],
          id: "enemy-2",
          powers: unknownValue<CombatPower[]>("incomplete-data")
        }
      ])
    };
    const unknownHookDamage = resolveCardEffects(
      otherEnemyUnknownHooks,
      [{ kind: "damage", amount: 6, hits: 1, target: "selected-enemy" }],
      "enemy-1"
    );
    assert.equal(unknownHookDamage.kind, "uncertain", "unknown powers on a non-target enemy must make damage uncertain");

    const otherEnemyUnsupportedHooks: CombatState = {
      ...state,
      enemies: knownValue<CombatEnemy[]>([
        ...state.enemies.value,
        {
          ...state.enemies.value[0],
          id: "enemy-2",
          powers: knownValue<CombatPower[]>([{
            id: "UNSUPPORTED_HOOK_POWER",
            amount: 1,
            duration: unknownValue<number>("field-not-observed"),
            skipNextDurationTick: unknownValue<boolean>("field-not-observed")
          }])
        }
      ])
    };
    const unsupportedHookDamage = resolveCardEffects(
      otherEnemyUnsupportedHooks,
      [{ kind: "damage", amount: 6, hits: 1, target: "selected-enemy" }],
      "enemy-1"
    );
    assert.equal(unsupportedHookDamage.kind, "unsupported");
    assert.equal(gainBlock(otherEnemyUnknownHooks, 3).kind, "uncertain", "unknown powers on any enemy must make Block gain uncertain");
  }

  const unsupportedBlock = gainBlock(adaptCombatSnapshot(createCombatSnapshotFixture()), 3);
  assert.equal(unsupportedBlock.kind, "unsupported");
  if (unsupportedBlock.kind === "unsupported") {
    assert.ok(unsupportedBlock.issues.some((issue) => issue.code === "unsupported-relic"));
  }

  const damaged = damageEnemy(state, "enemy-1", 6, 2);
  assert.equal(damaged.kind, "known");
  if (damaged.kind === "known" && damaged.value.enemies.kind === "known") {
    assert.deepEqual(damaged.value.enemies.value[0].hp, { kind: "known", value: 8 });
    assert.deepEqual(damaged.value.enemies.value[0].block, { kind: "known", value: 0 });
  }


  if (state.enemies.kind === "known") {
    const lowHpState = {
      ...state,
      enemies: knownValue(state.enemies.value.map((enemy) =>
        enemy.id === "enemy-1" ? { ...enemy, hp: knownValue(6) } : enemy
      ))
    };
    const lethalOperation = damageEnemy(lowHpState, "enemy-1", 6);
    assert.equal(lethalOperation.kind, "unsupported");
    if (lethalOperation.kind === "unsupported") {
      assert.ok(lethalOperation.issues.some((issue) => issue.code === "enemy-death-cleanup-unsupported"));
    }
  }

  const powerWithKnownLifecycle = {
    ...state,
    player: {
      ...state.player,
      powers: { kind: "known" as const, value: [{
        id: "WEAK_POWER", amount: 1,
        duration: { kind: "known" as const, value: 2 },
        skipNextDurationTick: { kind: "known" as const, value: false }
      }] }
    }
  };
  const reapplied = applyPower(powerWithKnownLifecycle, { side: "player" }, "WEAK_POWER", 1);
  assert.equal(reapplied.kind, "known");
  if (reapplied.kind === "known" && reapplied.value.player.powers.kind === "known") {
    assert.deepEqual(reapplied.value.player.powers.value[0].duration, {
      kind: "unknown", reason: "field-not-observed"
    });
    assert.deepEqual(reapplied.value.player.powers.value[0].skipNextDurationTick, {
      kind: "unknown", reason: "field-not-observed"
    });
  }

  const relicPowerApplication = applyPower(
    adaptCombatSnapshot(createCombatSnapshotFixture()),
    { side: "player" },
    "WEAK_POWER",
    1
  );
  assert.equal(relicPowerApplication.kind, "unsupported");
  if (relicPowerApplication.kind === "unsupported") {
    assert.ok(relicPowerApplication.issues.some((issue) => issue.code === "unsupported-relic"));
  }

  const applied = applyPower(state, { side: "player" }, "WEAK_POWER", 1);
  assert.equal(applied.kind, "known");
  if (applied.kind === "known" && applied.value.player.powers.kind === "known") {
    assert.deepEqual(applied.value.player.powers.value[0].duration, {
      kind: "unknown", reason: "field-not-observed"
    });
    assert.deepEqual(applied.value.player.powers.value[0].skipNextDurationTick, {
      kind: "unknown", reason: "field-not-observed"
    });
  }

  const drawn = drawUnknownCards(state, 1);
  assert.equal(drawn.kind, "known");
  if (drawn.kind === "known") {
    assert.deepEqual(drawn.value.piles.draw.count, { kind: "known", value: 1 });
    assert.deepEqual(drawn.value.piles.hand.count, { kind: "known", value: 2 });
    // The draw pile is fully materialized and ordered in this fixture, so the
    // drawn card's identity is known. It must move into the hand as a second
    // concrete instance, not be replaced by an unidentified slot.
    assert.equal(drawn.value.piles.hand.knownCards.length, 2);
    assert.deepEqual(
      drawn.value.piles.hand.knownCards.map((card) => card.cardId),
      ["STRIKE", "HIDDEN_DRAW_CARD_A"]
    );
    assert.deepEqual(drawn.value.piles.hand.unidentifiedCount, { kind: "known", value: 0 });
    const generated = generateCombatActions(drawn.value);
    assert.equal(generated.kind, "unsupported", "known cards without verified definitions must not be simulated");
    assert.ok(generated.issues.some((issue) => issue.code === "unsupported-card"));
    assert.equal(generated.actions.filter((action) => action.kind === "play-card").length, 1);
  }

  // Partial hand composition is uncertainty, not unsupported card semantics.
  const partialHandState: CombatState = {
    ...state,
    piles: {
      ...state.piles,
      hand: {
        ...state.piles.hand,
        count: knownValue(2),
        unidentifiedCount: knownValue(1),
        compositionComplete: false
      }
    }
  };
  const partialHandActions = generateCombatActions(partialHandState);
  assert.equal(partialHandActions.kind, "uncertain", "unidentified hand slots keep the legal action set incomplete");
  assert.ok(partialHandActions.issues.some((issue) => issue.code === "unknown-hand-cards"));
  }

  const handIdentity = state.piles.hand.knownCards[0].instanceId;
  if (handIdentity.kind !== "known") throw new Error("Expected fixture instance identity.");
  const moved = moveHandCardToDiscard(state, handIdentity.value);
  assert.equal(moved.kind, "known");
  if (moved.kind === "known") {
    assert.equal(moved.value.piles.hand.knownCards.length, 0);
    assert.equal(moved.value.piles.discard.knownCards.length, 1);
    assert.deepEqual(moved.value.piles.hand.count, { kind: "known", value: 0 });
    assert.deepEqual(moved.value.piles.discard.count, { kind: "known", value: 1 });
  }

  // Relics are not silently ignored during card damage calculation.
  const relicState = adaptCombatSnapshot(createCombatSnapshotFixture());
  const cardDamage = resolveCardEffects(relicState, [
    { kind: "damage", amount: 6, hits: 1, target: "selected-enemy" }
  ], "enemy-1");
  assert.equal(cardDamage.kind, "unsupported");
  if (cardDamage.kind === "unsupported") {
    assert.ok(cardDamage.issues.some((issue) => issue.code === "unsupported-relic"));
  }
}
