import type { CombatCardInstance } from "../model";
import type { CardEffect } from "./effects";

export interface CardDefinition {
  id: string;
  baseCost: number;
  target: "enemy" | "self";
  createEffects(card: CombatCardInstance): readonly CardEffect[];
}

function upgraded(base: number, perUpgrade: number, card: CombatCardInstance): number {
  return base + perUpgrade * card.upgradeLevel;
}

function strike(id: string): CardDefinition {
  return {
    id,
    baseCost: 1,
    target: "enemy",
    createEffects: (card) => [
      { kind: "damage", amount: upgraded(6, 3, card), hits: 1, target: "selected-enemy" }
    ]
  };
}

function defend(id: string): CardDefinition {
  return {
    id,
    baseCost: 1,
    target: "self",
    createEffects: (card) => [
      { kind: "block", amount: upgraded(5, 3, card), target: "player" }
    ]
  };
}

const definitions: readonly CardDefinition[] = [
  strike("STRIKE"),
  strike("STRIKE_IRONCLAD"),
  strike("STRIKE_SILENT"),
  strike("STRIKE_DEFECT"),
  strike("STRIKE_REGENT"),
  strike("STRIKE_NECROBINDER"),
  defend("DEFEND"),
  defend("DEFEND_IRONCLAD"),
  defend("DEFEND_SILENT"),
  defend("DEFEND_DEFECT"),
  defend("DEFEND_REGENT"),
  defend("DEFEND_NECROBINDER"),
  {
    id: "BASH",
    baseCost: 2,
    target: "enemy",
    createEffects: (card) => [
      { kind: "damage", amount: upgraded(8, 2, card), hits: 1, target: "selected-enemy" },
      { kind: "apply-power", powerId: "VULNERABLE_POWER", amount: upgraded(2, 1, card), target: "selected-enemy" }
    ]
  },
  {
    id: "TWIN_STRIKE",
    baseCost: 1,
    target: "enemy",
    createEffects: (card) => [
      { kind: "damage", amount: upgraded(5, 2, card), hits: 2, target: "selected-enemy" }
    ]
  }
];

const byId = new Map(definitions.map((definition) => [definition.id, definition]));

export function getCardDefinition(cardId: string): CardDefinition | undefined {
  return byId.get(cardId);
}
