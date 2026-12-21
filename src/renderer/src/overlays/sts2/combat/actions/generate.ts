import type { CombatState, CombatCardInstance } from "../model";
import { validateCombatPile } from "../model";
import { getCardDefinition } from "../simulation/cardDefinitions";
import type { ActionGeneration, CombatAction, PlayCardAction } from "./types";

interface ActionIssueWithKind { code: string; message: string; kind: "uncertain" | "unsupported" }

function result(actions: CombatAction[], issues: ActionIssueWithKind[]): ActionGeneration {
  const unsupported = issues.filter((issue) => issue.kind === "unsupported");
  const uncertain = issues.filter((issue) => issue.kind === "uncertain");
  if (unsupported.length > 0) {
    return {
      kind: "unsupported",
      actions,
      issues: issues.map(({ code, message }) => ({ code, message }))
    };
  }
  if (uncertain.length > 0) {
    return {
      kind: "uncertain",
      actions,
      issues: issues.map(({ code, message }) => ({ code, message }))
    };
  }
  return { kind: "complete", actions, issues: [] };
}

function cardIssues(card: CombatCardInstance): { code: string; message: string; kind: "uncertain" | "unsupported" }[] {
  const definition = getCardDefinition(card.cardId);
  if (card.instanceId.kind === "unknown") {
    return [{ kind: "uncertain", code: "card-instance-identity-unknown", message: `Card ${card.cardId} instance identity is unknown.` }];
  }
  if (!definition) {
    return [{
      kind: "unsupported",
      code: "unsupported-card",
      message: `Card ${card.cardId} has no verified definition.`
    }];
  }

  const issues: { code: string; message: string; kind: "uncertain" | "unsupported" }[] = [];
  if (!Number.isInteger(card.upgradeLevel) || card.upgradeLevel < 0) {
    issues.push({ kind: "unsupported", code: "invalid-upgrade-level", message: "Card upgrade level is invalid." });
  }
  if (card.costsX.kind === "unknown") {
    issues.push({ kind: "uncertain", code: "x-cost-semantics-unknown", message: `Card ${card.cardId} X-cost semantics are not observed.` });
  } else if (card.costsX.value) {
    issues.push({ kind: "unsupported", code: "x-cost-unsupported", message: `Card ${card.cardId} has an X cost.` });
  }
  if (card.defaultCost.kind === "unknown") {
    issues.push({ kind: "uncertain", code: "default-cost-unknown", message: `Card ${card.cardId} base cost is unknown.` });
  } else if (card.defaultCost.value !== definition.baseCost) {
    issues.push({ kind: "unsupported", code: "card-cost-mismatch", message: `Card ${card.cardId} default cost does not match the verified definition.` });
  }
  if (card.enchantment.kind === "unknown" || card.affliction.kind === "unknown") {
    issues.push({ kind: "uncertain", code: "card-modifier-unknown", message: `Card ${card.cardId} enchantment or affliction is unknown.` });
  } else if (card.enchantment.value !== null || card.affliction.value !== null) {
    issues.push({ kind: "unsupported", code: "card-modifier-unsupported", message: `Card ${card.cardId} has an enchantment or affliction.` });
  }
  if (card.currentCost.kind === "unknown") {
    issues.push({ kind: "uncertain", code: "current-cost-unknown", message: `Card ${card.cardId} current cost is unknown.` });
  } else if (!Number.isInteger(card.currentCost.value) || card.currentCost.value < 0) {
    issues.push({ kind: "unsupported", code: "invalid-current-cost", message: `Card ${card.cardId} current cost is not a non-negative integer.` });
  }
  return issues;
}

/**
 * Produces only actions backed by fully identified, supported cards. Partial
 * hand information is surfaced in the result kind so callers cannot mistake
 * the returned subset for the complete legal action set.
 */
export function generateCombatActions(state: CombatState): ActionGeneration {
  const actions: CombatAction[] = [];
  const issues: { code: string; message: string; kind: "uncertain" | "unsupported" }[] = [];

  if (state.combatActive.kind === "unknown") {
    issues.push({ kind: "uncertain", code: "combat-state-unknown", message: "Combat activity is not known." });
  } else if (!state.combatActive.value) {
    issues.push({ kind: "unsupported", code: "combat-inactive", message: "No active combat is available to simulate." });
  }

  if (state.turnPhase.kind === "unknown") {
    issues.push({ kind: "uncertain", code: "turn-phase-unknown", message: "Current turn phase is unknown." });
  } else if (state.turnPhase.value !== "player") {
    issues.push({ kind: "unsupported", code: "not-player-phase", message: "Only player-phase actions can be generated." });
  }

  const pileIssues = validateCombatPile(state.piles.hand);
  for (const issue of pileIssues) {
    issues.push({ kind: "unsupported", code: issue.code, message: issue.message });
  }

  if (!state.piles.hand.compositionComplete) {
    issues.push({
      kind: "uncertain",
      code: "hand-composition-incomplete",
      message: "Hand contains unidentified or unverified card slots."
    });
  }
  if (state.piles.hand.unidentifiedCount.kind === "unknown" ||
      (state.piles.hand.unidentifiedCount.kind === "known" && state.piles.hand.unidentifiedCount.value > 0)) {
    issues.push({
      kind: "uncertain",
      code: "unknown-hand-cards",
      message: "Unidentified hand slots are preserved but cannot produce PlayCard actions."
    });
  }

  const energy = state.player.energy;
  if (energy.kind === "unknown") {
    issues.push({ kind: "uncertain", code: "energy-unknown", message: "Player energy is unknown." });
  }

  for (const card of state.piles.hand.knownCards) {
    const currentIssues = cardIssues(card);
    issues.push(...currentIssues);
    if (currentIssues.length > 0 || card.instanceId.kind !== "known") continue;
    if (energy.kind !== "known" || card.currentCost.kind !== "known") continue;
    if (card.currentCost.value > energy.value) continue;

    const definition = getCardDefinition(card.cardId);
    if (!definition) continue;

    if (definition.target === "self") {
      const action: PlayCardAction = {
        kind: "play-card",
        cardInstanceId: card.instanceId.value,
        cardId: card.cardId,
        targetId: null
      };
      actions.push(action);
      continue;
    }

    if (state.enemies.kind === "unknown") {
      issues.push({
        kind: "uncertain",
        code: "enemy-list-unknown",
        message: `Targets for ${card.cardId} are not known.`
      });
      continue;
    }

    let targetKnowledgeIncomplete = false;
    for (const enemy of state.enemies.value) {
      if (enemy.hp.kind === "unknown") {
        targetKnowledgeIncomplete = true;
        continue;
      }
      if (enemy.hp.value <= 0) continue;
      actions.push({
        kind: "play-card",
        cardInstanceId: card.instanceId.value,
        cardId: card.cardId,
        targetId: enemy.id
      });
    }
    if (targetKnowledgeIncomplete) {
      issues.push({
        kind: "uncertain",
        code: "enemy-target-knowledge-incomplete",
        message: `Some possible targets for ${card.cardId} have unknown HP.`
      });
    }
  }

  if (state.turnPhase.kind === "known" && state.turnPhase.value === "player") {
    actions.push({ kind: "end-turn" });
  }
  return result(actions, issues);
}
