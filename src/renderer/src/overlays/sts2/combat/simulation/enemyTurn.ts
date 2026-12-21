import type { CombatState } from "../model";
import { uncertainResult, unsupportedResult, type SimulationResult } from "./types";

/**
 * Resolve the currently observed enemy turn. It intentionally does not choose
 * future intents or tick power durations. Current adapters leave hit numbers
 * unknown, so live snapshots terminate with an uncertainty diagnostic.
 */
export function resolveCurrentEnemyTurn(state: CombatState): SimulationResult {
  if (state.turnPhase.kind === "unknown") {
    return uncertainResult([{ code: "turn-phase-unknown", message: "Current turn phase is unknown." }]);
  }
  if (state.turnPhase.value !== "enemy") {
    return unsupportedResult([{ code: "not-enemy-phase", message: "Enemy turn resolution requires the enemy phase." }]);
  }
  if (state.combatActive.kind === "unknown") {
    return uncertainResult([{ code: "combat-state-unknown", message: "Combat state is unknown." }]);
  }
  if (!state.combatActive.value) {
    return unsupportedResult([{ code: "combat-inactive", message: "Combat is no longer active." }]);
  }
  if (state.enemies.kind === "unknown") {
    return uncertainResult([{ code: "enemy-list-unknown", message: "Enemy order and states are unknown." }]);
  }
  if (state.player.hp.kind === "unknown" || state.player.block.kind === "unknown") {
    return uncertainResult([{ code: "player-defence-unknown", message: "Player HP or Block is unknown." }]);
  }

  for (const enemy of state.enemies.value) {
    if (enemy.hp.kind === "unknown") {
      return uncertainResult([{ code: "enemy-hp-unknown", message: "Cannot determine whether each enemy is alive before its action." }]);
    }
    if (enemy.hp.value <= 0) continue;
    if (enemy.currentIntents.kind === "unknown" || enemy.currentIntents.value.length === 0) {
      return uncertainResult([{ code: "enemy-intent-unknown", message: `Enemy ${enemy.id} has no verified current intent.` }]);
    }
    const intent = enemy.currentIntents.value[0];
    const attack = intent.attack;
    if (attack.kind === "unknown") {
      return uncertainResult([{
        code: "enemy-intent-damage-unavailable",
        message: `Enemy ${enemy.id} intent '${intent.type}' has no verified per-hit damage and repeat count.`
      }]);
    }
    if (!Number.isInteger(attack.value.damagePerHit) || attack.value.damagePerHit < 0 ||
        !Number.isInteger(attack.value.hitCount) || attack.value.hitCount < 1) {
      return unsupportedResult([{
        code: "invalid-enemy-attack",
        message: `Enemy ${enemy.id} has invalid structured attack data.`
      }]);
    }
    return unsupportedResult([{
      code: "enemy-turn-partial-implementation",
      message: "Structured incoming attack data is available, but this phase does not yet execute game-specific enemy action effects."
    }]);
  }

  return uncertainResult([{
    code: "enemy-turn-no-actions-observed",
    message: "No living enemy actions were available to resolve from the current snapshot."
  }]);
}
