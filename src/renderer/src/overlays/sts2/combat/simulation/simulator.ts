import type { CombatState } from "../model";
import type { CombatAction } from "../actions/types";
import { generateCombatActions } from "../actions/generate";
import { getCardDefinition } from "./cardDefinitions";
import { resolveCardEffects } from "./effects";
import {
  moveHandCardToDiscard,
  spendEnergy,
  validatePileAccounting
} from "./operations";
import {
  uncertainResult,
  unsupportedResult,
  type SimulationResult
} from "./types";

/**
 * Execute one isolated combat action. Failed/uncertain transitions never
 * expose a successor state, so they cannot be chained by a search strategy.
 */
export function simulateCombatAction(
  state: CombatState,
  action: CombatAction
): SimulationResult {
  if (state.combatActive.kind === "unknown") {
    return uncertainResult([{ code: "combat-state-unknown", message: "Combat activity is not observed." }]);
  }
  if (!state.combatActive.value) {
    return unsupportedResult([{ code: "combat-inactive", message: "Cannot simulate an action outside combat." }]);
  }
  if (state.turnPhase.kind === "unknown") {
    return uncertainResult([{ code: "turn-phase-unknown", message: "Current turn phase is not observed." }]);
  }
  if (state.turnPhase.value !== "player") {
    return unsupportedResult([{ code: "not-player-phase", message: "Only player-phase actions can be simulated." }]);
  }

  const pileCheck = validatePileAccounting(state);
  if (pileCheck.kind !== "known") {
    return pileCheck.kind === "uncertain"
      ? uncertainResult(pileCheck.issues)
      : unsupportedResult(pileCheck.issues);
  }

  if (action.kind === "end-turn") {
    return uncertainResult([{
      code: "enemy-intent-damage-unavailable",
      message: "The current reader does not expose verified per-hit enemy damage and repeat counts. End turn cannot be resolved safely."
    }]);
  }

  const generated = generateCombatActions(state);
  // A partial action list is useful for diagnostics and UI hints, but it is
  // not a complete legal-action set and must never seed a search successor.
  if (generated.kind === "uncertain") return uncertainResult(generated.issues);
  if (generated.kind === "unsupported") return unsupportedResult(generated.issues);
  if (!generated.actions.some((candidate) =>
    candidate.kind === "play-card" &&
    candidate.cardInstanceId === action.cardInstanceId &&
    candidate.cardId === action.cardId &&
    candidate.targetId === action.targetId
  )) {
    return unsupportedResult([{
      code: "illegal-action",
      message: "The requested card play is not among the complete generated legal action set."
    }]);
  }

  const cardIndex = state.piles.hand.knownCards.findIndex(
    (card) => card.instanceId === action.cardInstanceId
  );
  if (cardIndex < 0) {
    return unsupportedResult([{
      code: "card-not-in-known-hand",
      message: "The requested card instance is not a known hand card."
    }]);
  }
  const card = state.piles.hand.knownCards[cardIndex];
  if (card.cardId !== action.cardId) {
    return unsupportedResult([{
      code: "card-identity-mismatch",
      message: "The action card ID does not match the identified hand instance."
    }]);
  }

  const definition = getCardDefinition(card.cardId);
  if (!definition) {
    return unsupportedResult([{
      code: "unsupported-card",
      message: "The identified card has no verified effect definition."
    }]);
  }
  if (definition.target === "self" ? action.targetId !== null : !action.targetId) {
    return unsupportedResult([{
      code: "invalid-card-target",
      message: "The action target does not match the card definition."
    }]);
  }

  const cost = card.currentCost;
  if (cost.kind === "unknown") {
    return uncertainResult([{
      code: "current-cost-unknown",
      message: "The card's current cost is not observed."
    }]);
  }
  const paid = spendEnergy(state, cost.value);
  if (paid.kind !== "known") {
    return paid.kind === "uncertain"
      ? uncertainResult(paid.issues)
      : unsupportedResult(paid.issues);
  }

  const effects = resolveCardEffects(
    paid.value,
    definition.createEffects(card),
    action.targetId ?? undefined
  );
  if (effects.kind !== "known") {
    return effects.kind === "uncertain"
      ? uncertainResult(effects.issues)
      : unsupportedResult(effects.issues);
  }

  const moved = moveHandCardToDiscard(effects.state, card.instanceId);
  if (moved.kind !== "known") {
    return moved.kind === "uncertain"
      ? uncertainResult(moved.issues)
      : unsupportedResult(moved.issues);
  }

  // Events are returned by the card effect interpreter but are not dispatched
  // through relic/power handlers until the vertical slice adds a verified
  // mechanic that requires a listener.
  return { kind: "deterministic", state: moved.value };
}
