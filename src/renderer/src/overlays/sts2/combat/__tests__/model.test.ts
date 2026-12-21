import assert from "node:assert/strict";
import { cloneCombatState } from "../clone";
import { adaptCombatSnapshot } from "../stateAdapter";
import { validateCombatPile } from "../model";
import { createCombatSnapshotFixture } from "./fixtures";
import { canEnumerateActions, isSearchableTransition, asSearchTransition, type StateTransition, type SearchProblem } from "../search/contracts";

export function runModelTests(): void {
  const fixture = createCombatSnapshotFixture();
  const source = adaptCombatSnapshot(fixture);
  const copy = cloneCombatState(source);

  assert.notStrictEqual(copy, source);
  assert.notStrictEqual(copy.player, source.player);
  assert.notStrictEqual(copy.piles, source.piles);
  assert.notStrictEqual(copy.piles.hand, source.piles.hand);
  assert.notStrictEqual(copy.piles.draw.knownCards, source.piles.draw.knownCards);
  assert.notStrictEqual(copy.piles.play.knownCards, source.piles.play.knownCards);
  assert.deepEqual(copy.rng, { kind: "unknown", reason: "exact-state-unavailable" });
  assert.deepEqual(copy.player.maxEnergy, source.player.maxEnergy);
  assert.equal(copy.enemies.kind, "known", "clone preserves complete enemy lists");
  const intentMutation = cloneCombatState(source);
  if (intentMutation.enemies.kind === "known" && source.enemies.kind === "known") {
    const incompleteIntent = {
      kind: "incomplete" as const,
      known: [{ type: "SingleAttackIntent", valueLabel: "6", attack: { kind: "unknown" as const, reason: "field-not-observed" as const } }],
      reason: "incomplete-data" as const
    };
    intentMutation.enemies.value[0].currentIntents = incompleteIntent;
    assert.equal(intentMutation.enemies.value[0].currentIntents.kind, "incomplete");
    assert.equal(source.enemies.value[0].currentIntents.kind, "known", "source intent list is complete");
    assert.equal(copy.enemies.kind, "known", "cloned enemy list remains complete");
    if (copy.enemies.kind === "known") {
      assert.equal(copy.enemies.value[0].currentIntents.kind, "known", "clone preserves complete intent observations");
    }
  }


  const enemyFixture = createCombatSnapshotFixture();
  enemyFixture.enemies.enemies[0].powers = [{ id: "WEAK_POWER", amount: 1 }];
  const enemySource = adaptCombatSnapshot(enemyFixture);
  const enemyCopy = cloneCombatState(enemySource);
  assert.equal(enemySource.enemies.kind, "known", "adapter returns complete enemy list for power clone fixture");
  assert.equal(enemyCopy.enemies.kind, "known", "clone preserves complete enemy list for power clone fixture");
  if (enemySource.enemies.kind === "known" && enemyCopy.enemies.kind === "known") {
    const sourcePowers = enemySource.enemies.value[0].powers;
    const copiedPowers = enemyCopy.enemies.value[0].powers;
    assert.equal(sourcePowers.kind, "known", "adapter preserves complete enemy powers");
    assert.equal(copiedPowers.kind, "known", "clone preserves complete enemy powers");
    if (sourcePowers.kind === "known" && copiedPowers.kind === "known") {
      assert.notStrictEqual(sourcePowers.value[0], copiedPowers.value[0]);
      copiedPowers.value[0].duration = { kind: "known", value: 2 };
      assert.deepEqual(sourcePowers.value[0].duration, {
        kind: "known", value: 1
      });
    }
  }

  assert.equal(copy.player.powers.kind, "known", "clone preserves complete player powers");
  assert.equal(source.player.powers.kind, "known", "adapter preserves complete player powers");
  if (copy.player.powers.kind === "known" && source.player.powers.kind === "known") {
    assert.notStrictEqual(copy.player.powers.value, source.player.powers.value);
    copy.player.powers.value.push({
      id: "TEST_POWER", amount: 1,
      duration: { kind: "unknown", reason: "field-not-observed" },
      skipNextDurationTick: { kind: "unknown", reason: "field-not-observed" }
    });
    assert.equal(source.player.powers.value.length, 0);
  }

  assert.equal(copy.piles.hand.knownCards.length, 1);
  assert.notStrictEqual(copy.piles.draw.knownCards[0], source.piles.draw.knownCards[0]);
  copy.piles.draw.knownCards[0].upgradeLevel = 3;
  assert.equal(source.piles.draw.knownCards[0].upgradeLevel, 0);
  copy.piles.play.knownCards.push({ ...copy.piles.draw.knownCards[0], instanceId: { kind: "known", value: "branch-only" } });
  assert.equal(source.piles.play.knownCards.length, 0);
  assert.notStrictEqual(copy.piles.hand.knownCards, source.piles.hand.knownCards);
  copy.piles.hand.knownCards[0].upgradeLevel = 2;
  assert.equal(source.piles.hand.knownCards[0].upgradeLevel, 0);

  assert.equal(copy.enemies.kind, "known");
  assert.equal(source.enemies.kind, "known", "source enemy list is complete");
  if (copy.enemies.kind === "known" && source.enemies.kind === "known") {
    assert.notStrictEqual(copy.enemies.value, source.enemies.value);
    assert.notStrictEqual(copy.enemies.value[0], source.enemies.value[0]);
    assert.notStrictEqual(copy.enemies.value[0].currentIntents, source.enemies.value[0].currentIntents);
    assert.equal(copy.enemies.value[0].currentIntents.kind, "known");
    assert.equal(source.enemies.value[0].currentIntents.kind, "known", "source intent observation is complete");
    if (
      copy.enemies.value[0].currentIntents.kind === "known" &&
      source.enemies.value[0].currentIntents.kind === "known"
    ) {
      copy.enemies.value[0].currentIntents.value[0].valueLabel = "1";
      const copiedAttack = copy.enemies.value[0].currentIntents.value[0].attack;
      const sourceAttack = source.enemies.value[0].currentIntents.value[0].attack;
      assert.equal(copiedAttack.kind, "known");
      assert.equal(sourceAttack.kind, "known");
      if (copiedAttack.kind === "known" && sourceAttack.kind === "known") {
        assert.notStrictEqual(copiedAttack.value, sourceAttack.value);
        assert.notStrictEqual(copiedAttack.value.damagePerHit, sourceAttack.value.damagePerHit);
        copiedAttack.value.damagePerHit = { kind: "known", value: 4 };
        assert.deepEqual(sourceAttack.value.damagePerHit, {
          kind: "unknown", reason: "field-not-observed"
        });
      }
      assert.equal(source.enemies.value[0].currentIntents.value[0].valueLabel, "6");
    }
  }

  // The pile equation is enforced for fully known and partially known piles.
  assert.deepEqual(validateCombatPile(source.piles.hand), []);
  const inconsistent = {
    ...source.piles.hand,
    count: { kind: "known" as const, value: 3 },
    unidentifiedCount: { kind: "known" as const, value: 0 }
  };
  assert.equal(validateCombatPile(inconsistent)[0]?.code, "pile-count-mismatch");

  const deterministic: StateTransition<number> = {
    kind: "deterministic",
    state: 4
  };
  const stochastic: StateTransition<number> = {
    kind: "stochastic",
    outcomes: [
      { state: 2, probability: 0.25 },
      { state: 5, probability: 0.75 }
    ]
  };
  const uncertainTransition: StateTransition<number> = {
    kind: "uncertain", issues: [{ code: "hidden-draw", message: "Draw identity is unknown." }]
  };
  const unsupportedTransition: StateTransition<number> = {
    kind: "unsupported", issues: [{ code: "unmodeled-rule", message: "No verified rule exists." }]
  };
  assert.equal("state" in uncertainTransition, false);
  assert.equal("state" in unsupportedTransition, false);

  const problem: SearchProblem<number, string> = {
    actions: () => ({ kind: "complete", actions: ["advance"], issues: [] }),
    transition: (_state, _action) => deterministic,
    evaluate: (state) => state
  };

  assert.equal(deterministic.kind, "deterministic");
  assert.equal(stochastic.kind, "stochastic");
  assert.equal(stochastic.outcomes.reduce((sum, outcome) => sum + outcome.probability, 0), 1);
  const actionSet = problem.actions(0);
  assert.equal(canEnumerateActions(actionSet), true);
  if (canEnumerateActions(actionSet)) assert.deepEqual(actionSet.actions, ["advance"]);
  const failedForSearch = asSearchTransition(uncertainTransition);
  assert.equal(isSearchableTransition(failedForSearch), false);
  assert.equal("state" in failedForSearch, false);
  assert.equal(problem.evaluate(3), 3);
}
