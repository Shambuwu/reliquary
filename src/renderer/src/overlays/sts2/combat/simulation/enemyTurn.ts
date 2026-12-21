import { cloneCombatState } from "../clone";
import { knownValue, unknownValue, type CombatEnemy, type CombatIntent, type CombatPower, type CombatState } from "../model";
import { SUPPORTED_POWER_IDS } from "./powers";
import { uncertainResult, unsupportedResult, type SimulationResult } from "./types";
import type { CombatEvent } from "./events";

export interface ParsedEnemyAttack { damagePerHit: number; hitCount: number }

export function parseDisplayedAttackIntent(intent: CombatIntent): ParsedEnemyAttack | SimulationResult {
  const type = intent.type;
  if (type.endsWith("DeathBlowIntent")) {
    return unsupportedResult([{ code: "deathblow-move-unsupported", message: "DeathBlow displays modified single-hit damage, but its special move execution is not modeled." }]);
  }
  const single = type.endsWith("SingleAttackIntent");
  const multi = type.endsWith("MultiAttackIntent");
  if (!single && !multi) {
    return unsupportedResult([{ code: "unsupported-enemy-intent", message: "Only SingleAttackIntent and MultiAttackIntent are supported." }]);
  }

  if (intent.attack.kind === "known") {
    const attack = intent.attack.value;
    if (!Number.isSafeInteger(attack.damagePerHit) || attack.damagePerHit < 0 ||
        !Number.isSafeInteger(attack.hitCount) || attack.hitCount < 1 || attack.hitCount > 50) {
      return unsupportedResult([{ code: "invalid-enemy-attack", message: "Structured intent damage or repeat count is invalid." }]);
    }
    if ((single && attack.hitCount !== 1) || (multi && attack.hitCount < 1)) {
      return unsupportedResult([{ code: "intent-hit-count-mismatch", message: "Structured repeat count does not match the intent type." }]);
    }
    return attack;
  }

  // The game source confirms the label fields are GetSingleDamage and Repeats.
  // GetSingleDamage applies Hook.ModifyDamage and truncates to an integer.
  const clean = intent.valueLabel.replace(/\[[^\]]*]/g, "").replace(/<[^>]*>/g, "").replace(/\s/g, "");
  if (single) {
    if (!/^\d+$/.test(clean)) return unsupportedResult([{ code: "unparsed-enemy-damage", message: "Single-attack label is not a plain integer." }]);
    return { damagePerHit: Number(clean), hitCount: 1 };
  }
  const match = /^(\d+)[x×](\d+)$/.exec(clean);
  if (!match) return unsupportedResult([{ code: "unparsed-multi-attack", message: "Multi-attack label does not contain per-hit damage and repeat count." }]);
  const damagePerHit = Number(match[1]);
  const hitCount = Number(match[2]);
  if (!Number.isSafeInteger(damagePerHit) || !Number.isSafeInteger(hitCount) || hitCount < 1 || hitCount > 50) {
    return unsupportedResult([{ code: "invalid-enemy-attack", message: "Parsed multi-attack values are outside the supported bound." }]);
  }
  return { damagePerHit, hitCount };
}

function powerCheck(powers: CombatEnemy["powers"], enemyId: string): SimulationResult | null {
  if (powers.kind === "unknown") return uncertainResult([{ code: "enemy-powers-unknown", message: "Enemy " + enemyId + " powers are not fully observed." }]);
  const unsupported = powers.value.filter((power) => !SUPPORTED_POWER_IDS.has(power.id));
  return unsupported.length > 0
    ? unsupportedResult([{ code: "unsupported-enemy-power", message: "Enemy " + enemyId + " has unmodeled power(s): " + unsupported.map((power) => power.id).join(", ") }])
    : null;
}

function tickDebuffs(powers: readonly CombatPower[], ownerId: string, events: CombatEvent[]): CombatPower[] | SimulationResult {
  const updated: CombatPower[] = [];
  for (const power of powers) {
    if (power.id !== "WEAK_POWER" && power.id !== "VULNERABLE_POWER") { updated.push({ ...power }); continue; }
    if (power.duration.kind !== "known" || power.skipNextDurationTick.kind !== "known") {
      return uncertainResult([{ code: "power-lifecycle-unknown", message: ownerId + " " + power.id + " duration or skip-next-tick state is unknown." }]);
    }
    if (power.duration.value !== power.amount) return unsupportedResult([{ code: "power-duration-mismatch", message: ownerId + " " + power.id + " amount and duration disagree." }]);
    if (power.skipNextDurationTick.value) { updated.push({ ...power, skipNextDurationTick: knownValue(false) }); continue; }
    const remaining = Math.max(0, power.duration.value - 1);
    events.push({ type: "power-ticked", targetId: ownerId, powerId: power.id, amountRemaining: remaining });
    if (remaining > 0) updated.push({ ...power, amount: remaining, duration: knownValue(remaining) });
  }
  return updated;
}

/** Resolve one current enemy phase. No future intents, energy resets or draws are generated. */
export function resolveCurrentEnemyTurn(state: CombatState): SimulationResult {
  if (state.turnPhase.kind === "unknown") return uncertainResult([{ code: "turn-phase-unknown", message: "Current turn phase is unknown." }]);
  if (state.turnPhase.value !== "enemy") return unsupportedResult([{ code: "not-enemy-phase", message: "Enemy turn resolution requires the enemy phase." }]);
  if (state.combatActive.kind === "unknown") return uncertainResult([{ code: "combat-state-unknown", message: "Combat state is unknown." }]);
  if (!state.combatActive.value) return unsupportedResult([{ code: "combat-inactive", message: "Combat is no longer active." }]);
  if (state.enemies.kind === "unknown") return uncertainResult([{ code: "enemy-list-unknown", message: "Enemy list is unknown." }]);
  if (state.player.hp.kind !== "known" || state.player.block.kind !== "known") return uncertainResult([{ code: "player-defence-unknown", message: "Player HP or Block is unknown." }]);
  if (!Number.isSafeInteger(state.player.hp.value) || state.player.hp.value <= 0 ||
      !Number.isSafeInteger(state.player.block.value) || state.player.block.value < 0) {
    return unsupportedResult([{ code: "invalid-player-defence", message: "Observed player HP or Block is invalid." }]);
  }
  if (state.player.powers.kind !== "known") return uncertainResult([{ code: "player-powers-unknown", message: "Player powers are not completely observed." }]);
  const unsupportedPlayer = state.player.powers.value.filter((power) => !SUPPORTED_POWER_IDS.has(power.id));
  if (unsupportedPlayer.length > 0) return unsupportedResult([{ code: "unsupported-player-power", message: "Player has unmodeled power(s): " + unsupportedPlayer.map((power) => power.id).join(", ") }]);
  if (state.player.relics.kind === "unknown") return uncertainResult([{ code: "player-relics-unknown", message: "Player relic list is not completely observed." }]);
  if (state.player.relics.value.length > 0) return unsupportedResult([{ code: "unsupported-player-relic", message: "Enemy-turn relic triggers are outside the vertical slice." }]);

  const parsedAttacks: Array<{ enemyId: string; attack: ParsedEnemyAttack }> = [];
  for (const enemy of state.enemies.value) {
    if (enemy.hp.kind !== "known") return uncertainResult([{ code: "enemy-hp-unknown", message: "Enemy " + enemy.id + " HP is unknown." }]);
    if (!Number.isSafeInteger(enemy.hp.value) || enemy.hp.value < 0) return unsupportedResult([{ code: "invalid-enemy-hp", message: "Enemy " + enemy.id + " HP is invalid." }]);
    if (enemy.hp.value <= 0) continue;
    const powerFailure = powerCheck(enemy.powers, enemy.id);
    if (powerFailure) return powerFailure;
    if (enemy.currentIntents.kind !== "known") return uncertainResult([{ code: "enemy-intent-unknown", message: "Enemy " + enemy.id + " current intent is unknown." }]);
    if (enemy.currentIntents.value.length !== 1) return unsupportedResult([{ code: "compound-enemy-intent-unsupported", message: "Enemy " + enemy.id + " has zero or multiple intent entries." }]);
    const parsed = parseDisplayedAttackIntent(enemy.currentIntents.value[0]);
    if ("kind" in parsed) return parsed;
    parsedAttacks.push({ enemyId: enemy.id, attack: parsed });
  }
  if (parsedAttacks.length === 0) return uncertainResult([{ code: "no-living-enemy-attacks", message: "No living enemy attack could be resolved." }]);

  if (parsedAttacks.length > 1) {
    return uncertainResult([{
      code: "enemy-order-unverified",
      message: "The Scry enemy list order has not been verified against game execution order for multiple enemies."
    }]);
  }

  const next = cloneCombatState(state);
  if (next.enemies.kind !== "known" || next.player.hp.kind !== "known" ||
      next.player.block.kind !== "known" || next.player.powers.kind !== "known") {
    return uncertainResult([{ code: "combat-state-incomplete", message: "Combat fields became unavailable while cloning." }]);
  }
  let hp = next.player.hp.value;
  let block = next.player.block.value;
  const events: CombatEvent[] = [];
  for (const entry of parsedAttacks) {
    const enemy = next.enemies.value.find((candidate) => candidate.id === entry.enemyId);
    if (!enemy || enemy.hp.kind !== "known" || enemy.hp.value <= 0) continue;
    for (let hit = 0; hit < entry.attack.hitCount; hit++) {
      const absorbed = Math.min(block, entry.attack.damagePerHit);
      block -= absorbed;
      hp = Math.max(0, hp - (entry.attack.damagePerHit - absorbed));
      events.push({ type: "damage-dealt", targetId: "player", amount: entry.attack.damagePerHit, hit: hit + 1 });
      if (hp === 0) return unsupportedResult([{ code: "player-death-cleanup-unsupported", message: "Combat-ending and death-trigger ordering is not modeled." }]);
    }
  }

  const playerPowers = tickDebuffs(next.player.powers.value, "player", events);
  if (!Array.isArray(playerPowers)) return playerPowers;
  next.player.powers = knownValue(playerPowers);
  for (const entry of parsedAttacks) {
    const enemy = next.enemies.value.find((candidate) => candidate.id === entry.enemyId);
    if (!enemy || enemy.powers.kind !== "known") continue;
    const updated = tickDebuffs(enemy.powers.value, enemy.id, events);
    if (!Array.isArray(updated)) return updated;
    enemy.powers = knownValue(updated);
    enemy.currentIntents = unknownValue("field-not-observed");
  }
  next.player.hp = knownValue(hp);
  next.player.block = knownValue(block);
  next.turnPhase = knownValue("awaiting-observation");
  events.push({ type: "turn-ended", side: "enemy" });
  return { kind: "deterministic", state: next, events };
}
