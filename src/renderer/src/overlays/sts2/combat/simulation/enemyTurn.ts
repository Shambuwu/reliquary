import { cloneCombatState } from "../clone";
import { knownValue, unknownValue, type CombatEnemy, type CombatPower, type CombatState } from "../model";
import { SUPPORTED_POWER_IDS } from "./powers";
import { knownCheck, unsupportedCheck, uncertainCheck, type SimulationCheck } from "./types";
import type { CombatEvent } from "./events";

export interface ParsedEnemyAttack { damagePerHit: number; hitCount: number }
export interface EnemyTurnResolution { state: CombatState; events: readonly CombatEvent[] }

export function parseDisplayedAttackIntent(intent: { type: string; valueLabel: string }): SimulationCheck<ParsedEnemyAttack> {
  const type = intent.type;
  if (type.endsWith("DeathBlowIntent")) return unsupportedCheck("deathblow-move-unsupported", "DeathBlow displays modified single-hit damage, but its execution semantics are unsupported.");
  const single = type.endsWith("SingleAttackIntent");
  const multi = type.endsWith("MultiAttackIntent");
  if (!single && !multi) return unsupportedCheck("unsupported-enemy-intent", "Only ordinary SingleAttackIntent and MultiAttackIntent are supported.");
  const clean = intent.valueLabel.replace(/\[[^\]]*]/g, "").replace(/<[^>]*>/g, "").replace(/\s/g, "");
  if (single) {
    if (!/^\d+$/.test(clean)) return unsupportedCheck("unparsed-enemy-damage", "Single-attack label must contain one non-negative integer.");
    return knownCheck({ damagePerHit: Number(clean), hitCount: 1 });
  }
  const match = /^(\d+)[x×](\d+)$/.exec(clean);
  if (!match) return unsupportedCheck("unparsed-multi-attack", "Multi-attack label must contain per-hit damage and hit count.");
  const damagePerHit = Number(match[1]);
  const hitCount = Number(match[2]);
  if (!Number.isSafeInteger(damagePerHit) || !Number.isSafeInteger(hitCount) || hitCount < 1 || hitCount > 50) {
    return unsupportedCheck("invalid-hit-count", "Multi-attack values are outside the supported bound.");
  }
  return knownCheck({ damagePerHit, hitCount });
}

function checkPowerList(powers: CombatEnemy["powers"], owner: string): SimulationCheck<readonly CombatPower[]> {
  if (powers.kind === "unknown") return uncertainCheck("power-list-unknown", owner + " powers are not completely observed.");
  const unsupported = powers.value.filter((power) => !SUPPORTED_POWER_IDS.has(power.id));
  if (unsupported.length > 0) return unsupportedCheck("unsupported-power", owner + " has unsupported power(s): " + unsupported.map((power) => power.id).join(", "));
  return knownCheck(powers.value);
}

function tickDebuffs(powers: readonly CombatPower[], ownerId: string, events: CombatEvent[]): SimulationCheck<CombatPower[]> {
  const updated: CombatPower[] = [];
  for (const power of powers) {
    if (power.id !== "WEAK_POWER" && power.id !== "VULNERABLE_POWER") { updated.push({ ...power }); continue; }
    if (power.duration.kind !== "known" || power.skipNextDurationTick.kind !== "known") {
      return uncertainCheck("power-lifecycle-unknown", ownerId + " " + power.id + " duration or skip-next-tick state is unknown.");
    }
    if (power.duration.value !== power.amount) return unsupportedCheck("power-duration-mismatch", ownerId + " " + power.id + " amount and duration disagree.");
    if (power.skipNextDurationTick.value) { updated.push({ ...power, skipNextDurationTick: knownValue(false) }); continue; }
    const remaining = Math.max(0, power.duration.value - 1);
    events.push({ type: "power-ticked", targetId: ownerId, powerId: power.id, amountRemaining: remaining });
    if (remaining > 0) updated.push({ ...power, amount: remaining, duration: knownValue(remaining) });
  }
  return knownCheck(updated);
}

/** Enemy intent labels are already modified by the game Hook.ModifyDamage. */
export function resolveEnemyTurn(state: CombatState): SimulationCheck<EnemyTurnResolution> {
  if (state.enemies.kind === "unknown") return uncertainCheck("enemy-list-unknown", "Enemy list is not completely observed.");
  if (state.player.hp.kind !== "known" || state.player.block.kind !== "known") return uncertainCheck("player-defence-unknown", "Player HP or Block is unknown.");
  if (!Number.isInteger(state.player.hp.value) || state.player.hp.value <= 0 || !Number.isInteger(state.player.block.value) || state.player.block.value < 0) {
    return unsupportedCheck("invalid-player-defence", "Observed player HP or Block is invalid.");
  }
  if (state.player.powers.kind !== "known") return uncertainCheck("player-powers-unknown", "Player powers are not completely observed.");
  const playerUnsupported = state.player.powers.value.filter((power) => !SUPPORTED_POWER_IDS.has(power.id));
  if (playerUnsupported.length > 0) return unsupportedCheck("unsupported-player-power", "Player has unsupported power(s): " + playerUnsupported.map((power) => power.id).join(", "));
  if (state.player.relics.kind === "unknown") return uncertainCheck("player-relics-unknown", "Player relic list is not completely observed.");
  if (state.player.relics.value.length > 0) return unsupportedCheck("unsupported-player-relic", "Enemy-turn relic triggers are outside the simulator vertical slice.");

  const parsedAttacks: Array<{ enemyId: string; attack: ParsedEnemyAttack }> = [];
  for (const enemy of state.enemies.value) {
    if (enemy.hp.kind !== "known") return uncertainCheck("enemy-hp-unknown", "Enemy HP is unknown, so alive/dead status cannot be established.");
    if (!Number.isInteger(enemy.hp.value) || enemy.hp.value < 0) return unsupportedCheck("invalid-enemy-hp", "Observed enemy HP is invalid.");
    if (enemy.hp.value <= 0) continue;
    const powers = checkPowerList(enemy.powers, "Enemy " + enemy.id);
    if (powers.kind !== "known") return powers;
    if (enemy.currentIntents.kind !== "known") return uncertainCheck("enemy-intent-unknown", "Current enemy intent is not completely observed.");
    if (enemy.currentIntents.value.length !== 1) return unsupportedCheck("compound-enemy-intent-unsupported", "Enemy moves with zero or multiple intent entries are outside the vertical slice.");
    const parsed = parseDisplayedAttackIntent(enemy.currentIntents.value[0]);
    if (parsed.kind !== "known") return parsed;
    parsedAttacks.push({ enemyId: enemy.id, attack: parsed.value });
  }

  const next = cloneCombatState(state);
  if (next.enemies.kind !== "known" || next.player.hp.kind !== "known" || next.player.block.kind !== "known" || next.player.powers.kind !== "known") {
    return uncertainCheck("combat-state-changed", "Required combat fields were unavailable while cloning.");
  }
  let hp = next.player.hp.value;
  let block = next.player.block.value;
  const events: CombatEvent[] = [];
  for (const entry of parsedAttacks) {
    for (let hit = 0; hit < entry.attack.hitCount; hit++) {
      const absorbed = Math.min(block, entry.attack.damagePerHit);
      block -= absorbed;
      hp = Math.max(0, hp - (entry.attack.damagePerHit - absorbed));
      events.push({ type: "damage-dealt", targetId: "player", amount: entry.attack.damagePerHit, hit: hit + 1 });
      if (hp === 0) return unsupportedCheck("player-death-cleanup-unsupported", "Combat-ending and death-trigger ordering is not modeled.");
    }
  }

  const playerPowers = tickDebuffs(next.player.powers.value, "player", events);
  if (playerPowers.kind !== "known") return playerPowers;
  next.player.powers = knownValue(playerPowers.value);
  for (const entry of parsedAttacks) {
    const enemy = next.enemies.value.find((candidate) => candidate.id === entry.enemyId);
    if (!enemy || enemy.powers.kind !== "known") continue;
    const ticked = tickDebuffs(enemy.powers.value, enemy.id, events);
    if (ticked.kind !== "known") return ticked;
    enemy.powers = knownValue(ticked.value);
    enemy.currentIntents = unknownValue("field-not-observed");
  }
  next.player.hp = knownValue(hp);
  next.player.block = knownValue(block);
  next.turnPhase = knownValue("awaiting-observation");
  events.push({ type: "turn-ended", side: "enemy" });
  return knownCheck({ state: next, events });
}