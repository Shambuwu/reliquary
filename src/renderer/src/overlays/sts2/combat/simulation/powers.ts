import type { CombatEnemy, CombatPower, CombatState } from "../model";
import {
  knownCheck,
  unsupportedCheck,
  uncertainCheck,
  type SimulationCheck
} from "./types";

export const SUPPORTED_POWER_IDS = new Set([
  "STRENGTH_POWER",
  "WEAK_POWER",
  "VULNERABLE_POWER"
]);

export function powerAmount(
  powers: readonly CombatPower[],
  id: string
): number {
  return powers.find((power) => power.id === id)?.amount ?? 0;
}

function checkPowerList(
  value: CombatState["player"]["powers"] | CombatEnemy["powers"],
  ownerLabel: string
): SimulationCheck<readonly CombatPower[]> {
  if (value.kind === "unknown") {
    return uncertainCheck("power-list-unknown", `${ownerLabel} power list is not completely observed.`);
  }

  const unsupported = value.value.filter((power) => !SUPPORTED_POWER_IDS.has(power.id));
  if (unsupported.length > 0) {
    return unsupportedCheck(
      "unsupported-power",
      `${ownerLabel} has unsupported power(s): ${unsupported.map((power) => power.id).join(", ")}.`
    );
  }
  return knownCheck(value.value);
}

/**
 * Evaluates a player-powered attack using the verified base-game order:
 * additive modifiers first, then multiplicative modifiers, then integer
 * conversion. Unknown or additional powers are rejected rather than ignored.
 */
export function playerAttackDamage(
  state: CombatState,
  target: CombatEnemy,
  baseDamage: number
): SimulationCheck<number> {
  const playerPowers = checkPowerList(state.player.powers, "Player");
  if (playerPowers.kind !== "known") return playerPowers;

  const enemyPowers = checkPowerList(target.powers, "Target enemy");
  if (enemyPowers.kind !== "known") return enemyPowers;

  if (state.enemies.kind === "unknown") {
    return uncertainCheck("enemy-list-unknown", "Combat participants are not completely observed.");
  }
  for (const enemy of state.enemies.value) {
    const hookPowers = checkPowerList(enemy.powers, `Enemy ${enemy.id}`);
    if (hookPowers.kind !== "known") return hookPowers;
  }

  if (state.player.relics.kind === "unknown") {
    return uncertainCheck("relic-list-unknown", "Player relic list is not completely observed.");
  }
  if (state.player.relics.value.length > 0) {
    return unsupportedCheck(
      "unsupported-relic",
      "Damage-hook interactions from equipped relics are outside the simulator vertical slice."
    );
  }

  const strength = powerAmount(playerPowers.value, "STRENGTH_POWER");
  const weak = powerAmount(playerPowers.value, "WEAK_POWER") > 0;
  const vulnerable = powerAmount(enemyPowers.value, "VULNERABLE_POWER") > 0;
  let amount = baseDamage + strength;
  if (weak) amount *= 0.75;
  if (vulnerable) amount *= 1.5;

  return knownCheck(Math.max(0, Math.trunc(amount)));
}
