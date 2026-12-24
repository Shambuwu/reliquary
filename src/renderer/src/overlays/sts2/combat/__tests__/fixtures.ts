import type {
  Sts2Card,
  Sts2CardData,
  Sts2EnemiesState,
  Sts2PileState
} from "@shared/types";

function card(id: string, cost: number): Sts2Card {
  return {
    instanceId: "game-card:" + id,
    id,
    upgradeLevel: 0,
    enchantment: null,
    affliction: null,
    isPermanent: true,
    hasBeenCycled: false,
    cost,
    costIsHookComplete: true,
    defaultCost: cost,
    costsX: false
  };
}

export interface CombatSnapshotFixture {
  piles: Sts2PileState;
  enemies: Sts2EnemiesState;
  cardData: Sts2CardData;
}

export function createCombatSnapshotFixture(): CombatSnapshotFixture {
  return {
    piles: {
      // These identities exercise hidden ordered draw-pile transport and adaptation.
      draw: [card("HIDDEN_DRAW_CARD_A", 1), card("HIDDEN_DRAW_CARD_B", 2)],
      drawCount: 2,
      playCount: 0,
      handCount: 1,
      discardCount: 0,
      exhaustCount: 2,
      hand: [card("STRIKE", 1)],
      discard: [],
      exhaust: [],
      relics: ["BURNING_BLOOD"],
      availability: {
        counts: { draw: true, play: true, hand: true, discard: true, exhaust: true },
        compositions: { draw: true, play: true, hand: true, discard: true, exhaust: false },
        relics: true
      }
    },
    enemies: {
      enemiesComplete: true,
      enemies: [
        {
          id: "enemy-1",
          modelId: "CULTIST",
          nextMoveId: "ATTACK",
          name: "Cultist",
          currentHp: 20,
          maxHp: 20,
          block: 0,
          powers: [],
          powersComplete: true,
          intentsComplete: true,
          intents: [{
            type: "SingleAttackIntent",
            valueLabel: "6",
            hitCount: 1,
            damagePerHit: null,
            damageAlreadyModified: true,
            attackDataComplete: false
          }]
        }
      ],
      player: {
        energy: 3,
        maxEnergy: 3,
        stars: 0,
        currentHp: 40,
        maxHp: 50,
        block: 2,
        powers: [],
        powersComplete: true
      },
      isCombatInProgress: true,
      currentSide: 1,
      roundNumber: 1
    },
    cardData: {
      STRIKE: {
        name: "Strike",
        type: "attack",
        color: "ironclad",
        rarity: "basic"
      }
    }
  };
}
