import assert from "node:assert/strict";
import { adaptCombatSnapshot } from "../stateAdapter";
import { createCombatSnapshotFixture } from "./fixtures";
import { simulateCombatAction } from "../simulation/simulator";
import { drawUnknownCards, validatePileAccounting } from "../simulation/operations";
import { parseDisplayedAttackIntent, resolveCurrentEnemyTurn } from "../simulation/enemyTurn";
import { knownValue, unknownValue, type CombatPower, type CombatState } from "../model";

function withVerifiedEnemyAttacks(
  state: CombatState,
  attacks: Array<{ damage: number; hits: number }>
): CombatState {
  if (state.enemies.kind !== "known") return state;
  return {
    ...state,
    enemies: knownValue(state.enemies.value.map((enemy, index) => {
      const attack = attacks[index];
      if (!attack) return enemy;
      return {
        ...enemy,
        currentIntents: knownValue([{
          type: attack.hits === 1 ? "SingleAttackIntent" : "MultiAttackIntent",
          valueLabel: "diagnostic-only",
          attack: knownValue({
            damagePerHit: knownValue(attack.damage),
            hitCount: knownValue(attack.hits),
            damageAlreadyModified: knownValue(true),
            complete: true,
            moveExecutionVerified: true,
            postDamageHooksVerified: true
          })
        }])
      };
    }))
  };
}

export function runSimulatorTests(): void {
  const fixture = createCombatSnapshotFixture();
  fixture.piles.relics = [];
  const state = adaptCombatSnapshot(fixture);
  const card = state.piles.hand.knownCards[0];
  const duplicateIdentityState = {
    ...state,
    piles: {
      ...state.piles,
      draw: {
        ...state.piles.draw,
        knownCards: [...state.piles.draw.knownCards, state.piles.hand.knownCards[0]]
      }
    }
  };
  const duplicateIdentityCheck = validatePileAccounting(duplicateIdentityState);
  assert.equal(duplicateIdentityCheck.kind, "unsupported");

  if (card.instanceId.kind !== "known") throw new Error("Expected fixture card instance identity.");
  const cardInstanceId = card.instanceId.value;
  // A complete hidden draw pile is simulated in observed top-to-bottom order.
  const drawnBranch = drawUnknownCards(state, 1);
  assert.equal(drawnBranch.kind, "known");
  if (drawnBranch.kind === "known") {
    assert.equal(drawnBranch.value.piles.draw.knownCards.length, 1);
    assert.equal(drawnBranch.value.piles.draw.knownCards[0].cardId, "HIDDEN_DRAW_CARD_B");
    assert.equal(drawnBranch.value.piles.hand.knownCards.at(-1)?.cardId, "HIDDEN_DRAW_CARD_A");
    assert.deepEqual(state.piles.draw.knownCards.map((item) => item.cardId), [
      "HIDDEN_DRAW_CARD_A", "HIDDEN_DRAW_CARD_B"
    ]);
    const secondBranch = drawUnknownCards(state, 2);
    assert.equal(secondBranch.kind, "known");
    if (secondBranch.kind === "known") {
      assert.deepEqual(secondBranch.value.piles.hand.knownCards.slice(-2).map((item) => item.cardId), [
        "HIDDEN_DRAW_CARD_A", "HIDDEN_DRAW_CARD_B"
      ]);
    }
  }

  const partialDraw = drawUnknownCards({
    ...state,
    piles: {
      ...state.piles,
      draw: { ...state.piles.draw, knownCards: state.piles.draw.knownCards.slice(0, 1), compositionComplete: false, unidentifiedCount: knownValue(1) }
    }
  }, 1);
  assert.equal(partialDraw.kind, "uncertain");
  assert.equal("value" in partialDraw, false);


  const played = simulateCombatAction(state, {
    kind: "play-card", cardInstanceId, cardId: card.cardId, targetId: "enemy-1"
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


  // A lethal card hit cannot produce a successor before enemy removal and
  // death-trigger cleanup semantics have been modeled.
  if (state.enemies.kind === "known") {
    const lethalTargetState: CombatState = {
      ...state,
      enemies: knownValue(state.enemies.value.map((enemy) =>
        enemy.id === "enemy-1" ? { ...enemy, hp: knownValue(6) } : enemy
      ))
    };
    const kill = simulateCombatAction(lethalTargetState, {
      kind: "play-card",
      cardInstanceId,
      cardId: card.cardId,
      targetId: "enemy-1"
    });
    assert.equal(kill.kind, "unsupported");
    assert.equal("state" in kill, false);
    if (kill.kind === "unsupported") {
      assert.ok(kill.issues.some((issue) => issue.code === "enemy-death-cleanup-unsupported"));
    }
  }

  const partialState = {
    ...state,
    piles: {
      ...state.piles,
      hand: { ...state.piles.hand, compositionComplete: false, unidentifiedCount: { kind: "known" as const, value: 1 }, count: { kind: "known" as const, value: 2 } }
    }
  };
  const unknownCardPlay = simulateCombatAction(partialState, {
    kind: "play-card", cardInstanceId, cardId: card.cardId, targetId: "enemy-1"
  });
  assert.equal(unknownCardPlay.kind, "uncertain");
  assert.equal("state" in unknownCardPlay, false);

  const enemyPhase: CombatState = { ...state, turnPhase: { kind: "known", value: "enemy" } };
  const unverifiedEnemyTurn = resolveCurrentEnemyTurn(enemyPhase);
  assert.equal(unverifiedEnemyTurn.kind, "uncertain");
  assert.equal("state" in unverifiedEnemyTurn, false);
  if (unverifiedEnemyTurn.kind === "uncertain") {
    assert.ok(unverifiedEnemyTurn.issues.some((issue) => issue.code === "enemy-move-execution-unverified"));
  }

  // Pure transition arithmetic is tested only with a fixture explicitly marked
  // as having complete hook-modified damage and a verified MoveState action.
  const verifiedSingle = withVerifiedEnemyAttacks(enemyPhase, [{ damage: 6, hits: 1 }]);
  const singleHit = resolveCurrentEnemyTurn(verifiedSingle);
  assert.equal(singleHit.kind, "deterministic");
  if (singleHit.kind === "deterministic") {
    assert.deepEqual(singleHit.state.player.hp, { kind: "known", value: 36 });
    assert.deepEqual(singleHit.state.player.block, { kind: "known", value: 0 });
  }

  const verifiedMulti = withVerifiedEnemyAttacks(enemyPhase, [{ damage: 6, hits: 3 }]);
  const multiHit = resolveCurrentEnemyTurn(verifiedMulti);
  assert.equal(multiHit.kind, "deterministic");
  if (multiHit.kind === "deterministic") {
    assert.deepEqual(multiHit.state.player.hp, { kind: "known", value: 24 });
    assert.deepEqual(multiHit.state.player.block, { kind: "known", value: 0 });
  }

  const modifiedDamageState = withVerifiedEnemyAttacks({
    ...enemyPhase,
    player: {
      ...enemyPhase.player,
      block: knownValue(2),
      powers: knownValue([{
        id: "VULNERABLE_POWER", amount: 2,
        duration: knownValue(2),
        skipNextDurationTick: knownValue(true)
      }])
    }
  }, [{ damage: 9, hits: 1 }]);
  const noDoubleApply = resolveCurrentEnemyTurn(modifiedDamageState);
  assert.equal(noDoubleApply.kind, "deterministic");
  if (noDoubleApply.kind === "deterministic") {
    // 9 is already hook-modified. The simulator consumes 2 Block and loses 7 HP,
    // rather than applying Vulnerable a second time.
    assert.deepEqual(noDoubleApply.state.player.hp, knownValue(33));
    assert.deepEqual(noDoubleApply.state.player.block, knownValue(0));
  }
  assert.deepEqual(enemyPhase.player.hp, knownValue(40));
  assert.deepEqual(verifiedSingle.player.hp, knownValue(40));
  assert.deepEqual(verifiedMulti.player.hp, knownValue(40));

  const endTurn = simulateCombatAction(state, { kind: "end-turn" });
  assert.equal(endTurn.kind, "uncertain");
  assert.equal("state" in endTurn, false);

  // Labels remain diagnostic text. Even numeric labels cannot create attack data.
  const labelOnly = parseDisplayedAttackIntent({
    type: "MultiAttackIntent", valueLabel: "[gold]4[/gold] x 3",
    attack: unknownValue("field-not-observed")
  });
  assert.equal("kind" in labelOnly && labelOnly.kind, "uncertain");

  const incompleteStructured = parseDisplayedAttackIntent({
    type: "MultiAttackIntent", valueLabel: "4x3",
    attack: knownValue({
      damagePerHit: unknownValue("field-not-observed"),
      hitCount: knownValue(3),
      damageAlreadyModified: knownValue(true),
      complete: false,
      moveExecutionVerified: false,
      postDamageHooksVerified: false
    })
  });
  assert.equal("kind" in incompleteStructured && incompleteStructured.kind, "uncertain");

  const unknownHitCount = parseDisplayedAttackIntent({
    type: "MultiAttackIntent", valueLabel: "4x3",
    attack: knownValue({
      damagePerHit: knownValue(4),
      hitCount: unknownValue("field-not-observed"),
      damageAlreadyModified: knownValue(true),
      complete: false,
      moveExecutionVerified: false,
          postDamageHooksVerified: false
    })
  });
  assert.equal("kind" in unknownHitCount && unknownHitCount.kind, "uncertain");

  const structuredSingle = parseDisplayedAttackIntent({
    type: "SingleAttackIntent", valueLabel: "6",
    attack: knownValue({
      damagePerHit: knownValue(6),
      hitCount: knownValue(1),
      damageAlreadyModified: knownValue(true),
      complete: true,
      moveExecutionVerified: true,
      postDamageHooksVerified: true
    })
  });
  assert.deepEqual(structuredSingle, { damagePerHit: 6, hitCount: 1 });

  const deathBlow = parseDisplayedAttackIntent({
    type: "DeathBlowIntent", valueLabel: "30",
    attack: unknownValue("field-not-observed")
  });
  assert.equal("kind" in deathBlow && deathBlow.kind, "unsupported");
  const unknownIntent = parseDisplayedAttackIntent({
    type: "BuffIntent", valueLabel: "6",
    attack: unknownValue("field-not-observed")
  });
  assert.equal("kind" in unknownIntent && unknownIntent.kind, "unsupported");

  // Multi-enemy order follows CombatState.Enemies, the list used by CombatManager.
  if (state.enemies.kind === "known") {
    const twoEnemyState: CombatState = withVerifiedEnemyAttacks({
      ...enemyPhase,
      enemies: knownValue([state.enemies.value[0], { ...state.enemies.value[0], id: "enemy-2" }])
    }, [{ damage: 3, hits: 1 }, { damage: 5, hits: 1 }]);
    const ordered = resolveCurrentEnemyTurn(twoEnemyState);
    assert.equal(ordered.kind, "deterministic");
    if (ordered.kind === "deterministic") {
      assert.deepEqual(
        ordered.events.filter((event) => event.type === "damage-dealt").map((event) => "amount" in event ? event.amount : null),
        [3, 5]
      );
    }

    if (twoEnemyState.enemies.kind !== "known") throw new Error("Expected known test enemy list.");
    const orderedEnemies = twoEnemyState.enemies.value;
    const enemyKilledBeforeAction: CombatState = {
      ...twoEnemyState,
      enemies: knownValue([
        { ...orderedEnemies[0], hp: knownValue(0) },
        orderedEnemies[1]
      ])
    };
    const afterKill = resolveCurrentEnemyTurn(enemyKilledBeforeAction);
    assert.equal(afterKill.kind, "deterministic");
    if (afterKill.kind === "deterministic") {
      assert.deepEqual(
        afterKill.events.filter((event) => event.type === "damage-dealt").map((event) => "amount" in event ? event.amount : null),
        [5]
      );
    }

    const endsBetweenEnemies: CombatState = {
      ...twoEnemyState,
      player: { ...twoEnemyState.player, hp: knownValue(3), block: knownValue(0) }
    };
    const ended = resolveCurrentEnemyTurn(endsBetweenEnemies);
    assert.equal(ended.kind, "unsupported");
    assert.equal("state" in ended, false);
  }

  // Observed or history-derived duration and skip state may be advanced.
  const weak: CombatPower = {
    id: "WEAK_POWER", amount: 2,
    duration: { kind: "known", value: 2 },
    skipNextDurationTick: { kind: "known", value: true }
  };
  const knownWeakState: CombatState = withVerifiedEnemyAttacks({
    ...enemyPhase,
    player: { ...enemyPhase.player, powers: knownValue([weak]) }
  }, [{ damage: 6, hits: 1 }]);
  const skipped = resolveCurrentEnemyTurn(knownWeakState);
  assert.equal(skipped.kind, "deterministic");
  if (skipped.kind === "deterministic" && skipped.state.player.powers.kind === "known") {
    assert.deepEqual(skipped.state.player.powers.value[0].duration, { kind: "known", value: 2 });
    assert.deepEqual(skipped.state.player.powers.value[0].skipNextDurationTick, { kind: "known", value: false });
  }

  const permanentStrength: CombatPower = {
    id: "STRENGTH_POWER", amount: 3,
    duration: unknownValue("field-not-observed"),
    skipNextDurationTick: unknownValue("field-not-observed")
  };
  const strengthState = withVerifiedEnemyAttacks({
    ...enemyPhase,
    player: { ...enemyPhase.player, powers: knownValue([permanentStrength]) }
  }, [{ damage: 6, hits: 1 }]);
  const strengthTurn = resolveCurrentEnemyTurn(strengthState);
  assert.equal(strengthTurn.kind, "deterministic");
  if (strengthTurn.kind === "deterministic" && strengthTurn.state.player.powers.kind === "known") {
    assert.deepEqual(strengthTurn.state.player.powers.value[0].amount, 3);
    assert.deepEqual(strengthTurn.state.player.powers.value[0].duration, unknownValue("field-not-observed"));
  }

  const expiringWeakState: CombatState = withVerifiedEnemyAttacks({
    ...enemyPhase,
    player: { ...enemyPhase.player, powers: knownValue([{
      id: "WEAK_POWER", amount: 1,
      duration: knownValue(1),
      skipNextDurationTick: knownValue(false),
      durationDecrementHooksVerified: true
    }]) }
  }, [{ damage: 6, hits: 1 }]);
  const expired = resolveCurrentEnemyTurn(expiringWeakState);
  assert.equal(expired.kind, "deterministic");
  if (expired.kind === "deterministic" && expired.state.player.powers.kind === "known") {
    assert.deepEqual(expired.state.player.powers.value, []);
  }

  // Scry does not expose duration/skip state, so live Weak cannot be ticked.
  const weakFixture = createCombatSnapshotFixture();
  weakFixture.piles.relics = [];
  weakFixture.enemies.player!.powers = [{ id: "WEAK_POWER", amount: 1 }];
  const weakState = adaptCombatSnapshot(weakFixture);
  const weakEndTurn = resolveCurrentEnemyTurn(withVerifiedEnemyAttacks({
    ...weakState,
    turnPhase: knownValue("enemy")
  }, [{ damage: 6, hits: 1 }]));
  assert.equal(weakEndTurn.kind, "uncertain");
  assert.equal("state" in weakEndTurn, false);
  if (weakEndTurn.kind === "uncertain") {
    assert.ok(weakEndTurn.issues.some((issue) => issue.code === "power-lifecycle-unknown"));
  }

  // Player death and unmodeled cleanup is unsupported, never a successor state.
  const nearDeath: CombatState = withVerifiedEnemyAttacks({
    ...enemyPhase,
    player: { ...enemyPhase.player, hp: knownValue(2), block: knownValue(0) }
  }, [{ damage: 6, hits: 1 }]);
  const lethal = resolveCurrentEnemyTurn(nearDeath);
  assert.equal(lethal.kind, "unsupported");
  assert.equal("state" in lethal, false);
}