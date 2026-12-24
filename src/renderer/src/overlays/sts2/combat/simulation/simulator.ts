import { cloneCombatState } from "../clone";
import { knownValue } from "../model";
import type { CombatState } from "../model";
import type { CombatAction, PlayCardAction } from "../actions/types";
import { generateCombatActions } from "../actions/generate";
import { getCardDefinition } from "./cardDefinitions";
import { resolveCardEffects } from "./effects";
import { resolveCurrentEnemyTurn } from "./enemyTurn";
import { CombatEventQueue, type CombatEvent } from "./events";
import { moveHandCardToDiscard, spendEnergy, validatePileAccounting } from "./operations";
import { uncertainResult, unsupportedResult, type SimulationResult } from "./types";

function flushEvents(events: readonly CombatEvent[]): { kind: "complete"; events: readonly CombatEvent[] } | { kind: "unsupported"; code: string; message: string } {
  const queue = new CombatEventQueue();
  for (const event of events) queue.emit(event);
  const flushed = queue.flush();
  if (flushed.kind === "unsupported") {
    return { kind: "unsupported", code: flushed.issue?.code ?? "event-queue-failed", message: flushed.issue?.message ?? "Combat event processing failed." };
  }
  return { kind: "complete", events: flushed.events };
}

function samePlayAction(candidate: CombatAction, action: PlayCardAction): boolean {
  return candidate.kind === "play-card" &&
    candidate.cardInstanceId === action.cardInstanceId &&
    candidate.cardId === action.cardId &&
    candidate.targetId === action.targetId;
}

function simulatePlayCard(state: CombatState, action: PlayCardAction): SimulationResult {
  const card = state.piles.hand.knownCards.find((candidate) =>
    candidate.instanceId.kind === "known" && candidate.instanceId.value === action.cardInstanceId && candidate.cardId === action.cardId
  );
  if (!card) {
    return unsupportedResult([{ code: "card-not-in-known-hand", message: "Selected card is not a known identity in the hand." }]);
  }
  if (card.instanceId.kind !== "known") {
    return uncertainResult([{ code: "card-instance-identity-unknown", message: "Selected card instance identity is unknown." }]);
  }
  const definition = getCardDefinition(card.cardId);
  if (!definition) {
    return unsupportedResult([{ code: "unsupported-card", message: "The identified card has no verified effect definition." }]);
  }
  if (definition.target === "self" ? action.targetId !== null : !action.targetId) {
    return unsupportedResult([{ code: "invalid-card-target", message: "Action target does not match the card definition." }]);
  }
  if (card.currentCost.kind !== "known") {
    return uncertainResult([{ code: "current-cost-unknown", message: "Card current cost is not observed." }]);
  }
  const paid = spendEnergy(state, card.currentCost.value);
  if (paid.kind !== "known") {
    return paid.kind === "uncertain" ? uncertainResult(paid.issues) : unsupportedResult(paid.issues);
  }
  const effects = resolveCardEffects(paid.value, definition.createEffects(card), action.targetId ?? undefined);
  if (effects.kind !== "known") {
    return effects.kind === "uncertain" ? uncertainResult(effects.issues) : unsupportedResult(effects.issues);
  }
  const moved = moveHandCardToDiscard(effects.state, card.instanceId.value);
  if (moved.kind !== "known") {
    return moved.kind === "uncertain" ? uncertainResult(moved.issues) : unsupportedResult(moved.issues);
  }

  const collected = flushEvents([{ type: "card-played", cardId: card.cardId, instanceId: card.instanceId.value }, ...effects.events]);
  if (collected.kind !== "complete") return unsupportedResult([{ code: collected.code, message: collected.message }]);
  return { kind: "deterministic", state: moved.value, events: collected.events };
}

function simulateEndTurn(state: CombatState): SimulationResult {
  // Action generation must have proved that every hand slot is identified and
  // every card has a supported definition. This is not a partial hand discard.
  let next = cloneCombatState(state);
  for (const card of [...next.piles.hand.knownCards]) {
    if (card.instanceId.kind !== "known") {
      return uncertainResult([{ code: "card-instance-identity-unknown", message: "End turn cannot move a card without its stable instance identity." }]);
    }
    const definition = getCardDefinition(card.cardId);
    if (!definition) {
      return unsupportedResult([{ code: "unsupported-card-retention", message: "End turn cannot model this card\u0027s retention or pile movement." }]);
    }
    if (card.enchantment.kind === "unknown" || card.affliction.kind === "unknown") {
      return uncertainResult([{ code: "card-modifier-unknown", message: "Card modifiers may change its end-of-turn movement." }]);
    }
    if (card.enchantment.value !== null || card.affliction.value !== null) {
      return unsupportedResult([{ code: "card-modifier-unsupported", message: "Modified cards are outside the vertical slice." }]);
    }
    const moved = moveHandCardToDiscard(next, card.instanceId.value);
    if (moved.kind !== "known") {
      return moved.kind === "uncertain" ? uncertainResult(moved.issues) : unsupportedResult(moved.issues);
    }
    next = moved.value;
  }

  next.turnPhase = knownValue("enemy");
  const enemyTurn = resolveCurrentEnemyTurn(next);
  if (enemyTurn.kind !== "deterministic") {
    return enemyTurn.kind === "uncertain"
      ? uncertainResult(enemyTurn.issues)
      : unsupportedResult(enemyTurn.issues);
  }

  const collected = flushEvents([{ type: "turn-ended", side: "player" }, ...enemyTurn.events]);
  if (collected.kind !== "complete") return unsupportedResult([{ code: collected.code, message: collected.message }]);
  return { kind: "deterministic", state: enemyTurn.state, events: collected.events };
}

/**
 * Applies exactly one legal player action. An incomplete action set is
 * terminal uncertainty/unsupported, never a partial deterministic transition.
 */
export function simulateCombatAction(state: CombatState, action: CombatAction): SimulationResult {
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
    return pileCheck.kind === "uncertain" ? uncertainResult(pileCheck.issues) : unsupportedResult(pileCheck.issues);
  }

  const generated = generateCombatActions(state);
  if (generated.kind === "uncertain") return uncertainResult(generated.issues);
  if (generated.kind === "unsupported") return unsupportedResult(generated.issues);
  if (!generated.actions.some((candidate) => action.kind === "play-card"
    ? samePlayAction(candidate, action)
    : candidate.kind === "end-turn")) {
    return unsupportedResult([{ code: "illegal-action", message: "Action is not in the complete legal-action set." }]);
  }

  return action.kind === "play-card"
    ? simulatePlayCard(state, action)
    : simulateEndTurn(state);
}