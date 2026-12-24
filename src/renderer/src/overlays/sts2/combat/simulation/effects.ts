import type { CombatState } from "../model";
import { applyPower, damageEnemy, gainBlock } from "./operations";
import { playerAttackDamage } from "./powers";
import type { CombatEvent } from "./events";
import { knownCheck, unsupportedCheck, uncertainCheck } from "./types";

export type CardEffect =
  | { kind: "damage"; amount: number; hits: number; target: "selected-enemy" }
  | { kind: "block"; amount: number; target: "player" }
  | {
      kind: "apply-power";
      powerId: "VULNERABLE_POWER" | "WEAK_POWER" | "STRENGTH_POWER";
      amount: number;
      target: "selected-enemy" | "player";
    };

export type EffectResolution =
  | { kind: "known"; state: CombatState; events: readonly CombatEvent[] }
  | { kind: "uncertain" | "unsupported"; issues: readonly { code: string; message: string }[] };

function targetEnemy(state: CombatState, targetId: string | undefined) {
  if (state.enemies.kind === "unknown") {
    return uncertainCheck<never>("enemy-list-unknown", "Enemy list is not completely observed.");
  }
  if (!targetId) {
    return unsupportedCheck<never>("target-required", "This effect requires a selected enemy.");
  }
  const enemy = state.enemies.value.find((candidate) => candidate.id === targetId);
  return enemy
    ? knownCheck(enemy)
    : unsupportedCheck<never>("unknown-target", "Selected enemy is not present.");
}

export function resolveCardEffects(
  initialState: CombatState,
  effects: readonly CardEffect[],
  selectedTargetId?: string
): EffectResolution {
  let state = initialState;
  const events: CombatEvent[] = [];

  for (const effect of effects) {
    if (effect.kind === "damage") {
      const lookup = targetEnemy(state, selectedTargetId);
      if (lookup.kind !== "known") return { kind: lookup.kind, issues: lookup.issues };
      const target = lookup.value;
      if (target.hp.kind === "unknown" || target.block.kind === "unknown") {
        return {
          kind: "uncertain",
          issues: [{ code: "enemy-defence-unknown", message: "Target HP or Block is unknown." }]
        };
      }
      const damage = playerAttackDamage(state, target, effect.amount);
      if (damage.kind !== "known") return { kind: damage.kind, issues: damage.issues };

      for (let hit = 0; hit < effect.hits; hit++) {
        const before = state.enemies.kind === "known"
          ? state.enemies.value.find((enemy) => enemy.id === target.id)
          : undefined;
        if (!before || before.hp.kind !== "known" || before.hp.value <= 0) break;
        const previousHp = before.hp.value;
        const applied = damageEnemy(state, target.id, damage.value, 1);
        if (applied.kind !== "known") return { kind: applied.kind, issues: applied.issues };
        state = applied.value;
        events.push({
          type: "damage-dealt",
          targetId: target.id,
          amount: damage.value,
          hit: hit + 1
        });
        const after = state.enemies.kind === "known"
          ? state.enemies.value.find((enemy) => enemy.id === target.id)
          : undefined;
        if (after?.hp.kind === "known" && previousHp > 0 && after.hp.value === 0) {
          return {
            kind: "unsupported",
            issues: [{
              code: "enemy-death-cleanup-unsupported",
              message: "Enemy death removal and death-trigger ordering are not modeled."
            }]
          };
        }
      }
      continue;
    }

    if (effect.kind === "block") {
      const applied = gainBlock(state, effect.amount);
      if (applied.kind !== "known") return { kind: applied.kind, issues: applied.issues };
      state = applied.value;
      if (effect.amount > 0) events.push({ type: "block-gained", amount: effect.amount });
      continue;
    }

    const target =
      effect.target === "player"
        ? ({ side: "player" } as const)
        : selectedTargetId
          ? ({ side: "enemy", enemyId: selectedTargetId } as const)
          : null;
    if (!target) {
      return {
        kind: "unsupported",
        issues: [{ code: "target-required", message: "Power application requires a selected enemy." }]
      };
    }
    const applied = applyPower(state, target, effect.powerId, effect.amount);
    if (applied.kind !== "known") return { kind: applied.kind, issues: applied.issues };
    state = applied.value;
    events.push({
      type: "power-applied",
      targetId: effect.target === "player" ? "player" : selectedTargetId!,
      powerId: effect.powerId,
      amount: effect.amount
    });
  }

  return { kind: "known", state, events };
}
