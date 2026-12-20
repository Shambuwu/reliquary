import type { CombatCardRule, CombatPowerRule } from './combatPlanner'

/**
 * Values in this registry were cross-checked against the current game model
 * definitions. Keep each entry simple and explicit. Add complex cards only
 * after all draw, exhaust, conditional and generated-card side effects are
 * represented by the planner.
 */
export const VERIFIED_COMBAT_CARD_RULES: Readonly<Record<string, CombatCardRule>> = {
  STRIKE_IRONCLAD: {
    cardId: 'STRIKE_IRONCLAD',
    supported: true,
    effects: [{ type: 'damage', amount: 6, upgradeAmount: 3, target: 'selectedEnemy' }]
  },
  STRIKE_SILENT: {
    cardId: 'STRIKE_SILENT',
    supported: true,
    effects: [{ type: 'damage', amount: 6, upgradeAmount: 3, target: 'selectedEnemy' }]
  },
  STRIKE_DEFECT: {
    cardId: 'STRIKE_DEFECT',
    supported: true,
    effects: [{ type: 'damage', amount: 6, upgradeAmount: 3, target: 'selectedEnemy' }]
  },
  STRIKE_REGENT: {
    cardId: 'STRIKE_REGENT',
    supported: true,
    effects: [{ type: 'damage', amount: 6, upgradeAmount: 3, target: 'selectedEnemy' }]
  },
  STRIKE_NECROBINDER: {
    cardId: 'STRIKE_NECROBINDER',
    supported: true,
    effects: [{ type: 'damage', amount: 6, upgradeAmount: 3, target: 'selectedEnemy' }]
  },
  DEFEND_IRONCLAD: {
    cardId: 'DEFEND_IRONCLAD',
    supported: true,
    effects: [{ type: 'block', amount: 5, upgradeAmount: 3, target: 'player' }]
  },
  DEFEND_SILENT: {
    cardId: 'DEFEND_SILENT',
    supported: true,
    effects: [{ type: 'block', amount: 5, upgradeAmount: 3, target: 'player' }]
  },
  DEFEND_DEFECT: {
    cardId: 'DEFEND_DEFECT',
    supported: true,
    effects: [{ type: 'block', amount: 5, upgradeAmount: 3, target: 'player' }]
  },
  DEFEND_REGENT: {
    cardId: 'DEFEND_REGENT',
    supported: true,
    effects: [{ type: 'block', amount: 5, upgradeAmount: 3, target: 'player' }]
  },
  DEFEND_NECROBINDER: {
    cardId: 'DEFEND_NECROBINDER',
    supported: true,
    effects: [{ type: 'block', amount: 5, upgradeAmount: 3, target: 'player' }]
  },
  BASH: {
    cardId: 'BASH',
    supported: true,
    effects: [
      { type: 'damage', amount: 8, upgradeAmount: 2, target: 'selectedEnemy' },
      {
        type: 'applyStatus',
        target: 'selectedEnemy',
        status: {
          id: 'VULNERABLE_POWER',
          amount: 2,
          damageReceivedMultiplier: 1.5
        },
        upgradeAmount: 1
      }
    ]
  },
  IRON_WAVE: {
    cardId: 'IRON_WAVE',
    supported: true,
    effects: [
      { type: 'block', amount: 5, upgradeAmount: 2, target: 'player' },
      { type: 'damage', amount: 5, upgradeAmount: 2, target: 'selectedEnemy' }
    ]
  },
  TWIN_STRIKE: {
    cardId: 'TWIN_STRIKE',
    supported: true,
    effects: [{ type: 'damage', amount: 5, upgradeAmount: 2, hits: 2, target: 'selectedEnemy' }]
  }
}

/**
 * Power IDs and stack semantics were cross-checked against the game source.
 * Only mechanics represented by these exact formulas affect the simulator.
 */
export const VERIFIED_COMBAT_POWER_RULES: Readonly<Record<string, CombatPowerRule>> = {
  STRENGTH_POWER: {
    id: 'STRENGTH_POWER',
    damageDealtBonusPerStack: 1
  },
  WEAK_POWER: {
    id: 'WEAK_POWER',
    damageDealtMultiplier: 0.75
  },
  VULNERABLE_POWER: {
    id: 'VULNERABLE_POWER',
    damageReceivedMultiplier: 1.5
  }
}

/**
 * The stub uses simplified sample values solely to exercise the planner and
 * panel layout. These values are not production card definitions.
 */
export const STUB_COMBAT_CARD_RULES: Readonly<Record<string, CombatCardRule>> = {
  strike: {
    cardId: 'strike',
    supported: true,
    effects: [{ type: 'damage', amount: 6, hits: 1, target: 'selectedEnemy' }],
    explanation: 'Demo rule: deal 6 damage.'
  },
  defend: {
    cardId: 'defend',
    supported: true,
    effects: [{ type: 'block', amount: 5, target: 'player' }],
    explanation: 'Demo rule: gain 5 Block.'
  },
  bash: {
    cardId: 'bash',
    supported: true,
    effects: [{ type: 'damage', amount: 8, hits: 1, target: 'selectedEnemy' }],
    explanation: 'Demo rule: deal 8 damage.'
  },
  cleave: {
    cardId: 'cleave',
    supported: true,
    effects: [{ type: 'damage', amount: 5, hits: 1, target: 'allEnemies' }],
    explanation: 'Demo rule: deal 5 damage to all enemies.'
  },
  iron_wave: {
    cardId: 'iron_wave',
    supported: true,
    effects: [
      { type: 'block', amount: 5, target: 'player' },
      { type: 'damage', amount: 5, hits: 1, target: 'selectedEnemy' }
    ],
    explanation: 'Demo rule: deal 5 damage and gain 5 Block.'
  },
  twin_strike: {
    cardId: 'twin_strike',
    supported: true,
    effects: [{ type: 'damage', amount: 5, hits: 2, target: 'selectedEnemy' }],
    explanation: 'Demo rule: two hits of 5 damage.'
  },
  anger: {
    cardId: 'anger',
    supported: true,
    effects: [{ type: 'damage', amount: 6, hits: 1, target: 'selectedEnemy' }],
    explanation: 'Demo rule: deal 6 damage.'
  }
}
