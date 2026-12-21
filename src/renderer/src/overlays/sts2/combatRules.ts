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
  AFTERIMAGE: {
    cardId: 'AFTERIMAGE',
    supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'AFTERIMAGE_POWER', amount: 1, blockPerCardPlayed: 1 } }],
    explanation: 'Gain 1 Block whenever you play a card this turn.'
  },
  ABRASIVE: {
    cardId: 'ABRASIVE',
    supported: true,
    effects: [
      { type: 'applyStatus', target: 'player', status: { id: 'DEXTERITY_POWER', amount: 1, blockBonusPerStack: 1 } },
      { type: 'applyStatus', target: 'player', status: { id: 'THORNS_POWER', amount: 4, retaliationDamagePerHit: 1 } }
    ],
    limitations: ['Thorns retaliation is forecast against displayed enemy attack intents; it assumes all shown hits occur.']
  },
  ACCURACY: {
    cardId: 'ACCURACY',
    supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'ACCURACY_POWER', amount: 4, shivDamageBonusPerStack: 1 }, upgradeAmount: 2 }]
  },
  BLADE_DANCE: {
    cardId: 'BLADE_DANCE',
    supported: true,
    effects: [{ type: 'createCard', cardId: 'SHIV', amount: 3, upgradeAmount: 1, cost: 0, target: 'player' }]
  },
  SHIV: {
    cardId: 'SHIV',
    supported: true,
    effects: [{ type: 'damage', amount: 4, upgradeAmount: 2, target: 'selectedEnemy' }],
    limitations: ['Fan of Knives can change Shiv targeting to all enemies; this conditional target mode is not modeled.']
  },
  ACROBATICS: {
    cardId: 'ACROBATICS',
    supported: true,
    effects: [
      { type: 'draw', amount: 3, upgradeAmount: 1, target: 'player' },
      { type: 'discard', amount: 1, target: 'player' }
    ],
    limitations: ['The card selected for discard is not modeled; card-specific discard triggers or costs are omitted.']
  },
  ANGER: {
    cardId: 'ANGER',
    supported: true,
    effects: [{ type: 'damage', amount: 6, upgradeAmount: 2, target: 'selectedEnemy' }],
    limitations: ['Creates a copy in the discard pile; the generated copy is not part of this turn sequence.']
  },
  BALL_LIGHTNING: {
    cardId: 'BALL_LIGHTNING',
    supported: true,
    effects: [{ type: 'damage', amount: 7, upgradeAmount: 3, target: 'selectedEnemy' }],
    limitations: ['Channels a Lightning orb; passive and evoke damage are not simulated.']
  },
  BLUDGEON: {
    cardId: 'BLUDGEON',
    supported: true,
    effects: [{ type: 'damage', amount: 32, upgradeAmount: 10, target: 'selectedEnemy' }]
  },
  FINESSE: {
    cardId: 'FINESSE',
    supported: true,
    effects: [
      { type: 'block', amount: 4, upgradeAmount: 3, target: 'player' },
      { type: 'draw', amount: 1, target: 'player' }
    ]
  },
  FUEL: {
    cardId: 'FUEL',
    supported: true,
    effects: [
      { type: 'gainEnergy', amount: 1, target: 'player' },
      { type: 'draw', amount: 1, upgradeAmount: 1, target: 'player' }
    ]
  },
  LEAP: {
    cardId: 'LEAP',
    supported: true,
    effects: [{ type: 'block', amount: 9, upgradeAmount: 3, target: 'player' }]
  },
  METEOR_SHOWER: {
    cardId: 'METEOR_SHOWER',
    supported: true,
    effects: [
      { type: 'damage', amount: 14, upgradeAmount: 7, target: 'allEnemies' },
      { type: 'applyStatus', target: 'allEnemies', status: { id: 'WEAK_POWER', amount: 2, damageDealtMultiplier: 0.75 } },
      { type: 'applyStatus', target: 'allEnemies', status: { id: 'VULNERABLE_POWER', amount: 2, damageReceivedMultiplier: 1.5 } }
    ]
  },
  SKIM: {
    cardId: 'SKIM',
    supported: true,
    effects: [{ type: 'draw', amount: 3, upgradeAmount: 1, target: 'player' }]
  },
  SLICE: {
    cardId: 'SLICE',
    supported: true,
    effects: [{ type: 'damage', amount: 6, upgradeAmount: 3, target: 'selectedEnemy' }]
  },
  SOW: {
    cardId: 'SOW',
    supported: true,
    effects: [{ type: 'damage', amount: 8, upgradeAmount: 3, target: 'allEnemies' }]
  },
  CALTROPS: {
    cardId: 'CALTROPS',
    supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'THORNS_POWER', amount: 3, retaliationDamagePerHit: 1 }, upgradeAmount: 2 }],
    limitations: ['Thorns retaliation is forecast against displayed enemy attack intents; it assumes all shown hits occur.']
  },
  CHARGE_BATTERY: {
    cardId: 'CHARGE_BATTERY',
    supported: true,
    effects: [{ type: 'block', amount: 7, upgradeAmount: 3, target: 'player' }],
    limitations: ['Also grants 1 Energy next turn; delayed Energy is not included in the current-turn route.']
  },
  CLOAK_AND_DAGGER: {
    cardId: 'CLOAK_AND_DAGGER',
    supported: true,
    effects: [
      { type: 'block', amount: 6, target: 'player' },
      { type: 'createCard', cardId: 'SHIV', amount: 1, upgradeAmount: 1, cost: 0, target: 'player' }
    ]
  },
  CLOAK_OF_STARS: {
    cardId: 'CLOAK_OF_STARS',
    supported: true,
    effects: [{ type: 'block', amount: 7, upgradeAmount: 3, target: 'player' }]
  },
  CLAW: {
    cardId: 'CLAW',
    supported: true,
    effects: [
      { type: 'damage', amount: 3, upgradeAmount: 1, target: 'selectedEnemy' },
      { type: 'increaseCardDamage', cardId: 'CLAW', amount: 2, upgradeAmount: 1, target: 'player' }
    ],
    explanation: 'Damage increases for all Claws this combat.'
  },
  DEADLY_POISON: {
    cardId: 'DEADLY_POISON',
    supported: true,
    effects: [{ type: 'applyStatus', target: 'selectedEnemy', status: { id: 'POISON_POWER', amount: 5, poisonDamagePerStack: 1 }, upgradeAmount: 2 }],
    limitations: ['Poison is valued for one expected tick; its remaining duration and exact end-of-turn timing are not simulated.']
  },
  INFLAME: {
    cardId: 'INFLAME',
    supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'STRENGTH_POWER', amount: 2, damageDealtBonusPerStack: 1 }, upgradeAmount: 1 }]
  },
  NOXIOUS_FUMES: {
    cardId: 'NOXIOUS_FUMES',
    supported: true,
    effects: [{ type: 'applyStatus', target: 'allEnemies', status: { id: 'POISON_POWER', amount: 2, poisonDamagePerStack: 1 } }],
    limitations: ['Models the next 2 Poison application to each enemy, not the continuing Noxious Fumes power for later turns.']
  },
  POUNCE: {
    cardId: 'POUNCE',
    supported: true,
    effects: [{ type: 'damage', amount: 12, upgradeAmount: 6, target: 'selectedEnemy' }],
    limitations: ['Also grants a Free Skill power; the resulting skill-cost discounts are not simulated.']
  },
  BATTLE_TRANCE: {
    cardId: 'BATTLE_TRANCE',
    supported: true,
    effects: [
      { type: 'draw', amount: 3, upgradeAmount: 1, target: 'player' },
      { type: 'applyStatus', target: 'player', status: { id: 'NO_DRAW_POWER', amount: 1, preventsDraw: true } }
    ]
  },
  BLOODLETTING: {
    cardId: 'BLOODLETTING',
    supported: true,
    effects: [
      { type: 'loseHp', amount: 3, target: 'player' },
      { type: 'gainEnergy', amount: 2, upgradeAmount: 1, target: 'player' }
    ]
  },
  COOLHEADED: {
    cardId: 'COOLHEADED',
    supported: true,
    effects: [{ type: 'draw', amount: 1, upgradeAmount: 1, target: 'player' }],
    limitations: ['Channels a Frost orb; orb capacity, passive Block and evoke effects are not simulated.']
  },
  EXPERTISE: {
    cardId: 'EXPERTISE',
    supported: true,
    effects: [{ type: 'drawToHandSize', handSize: 6, upgradeAmount: 1, target: 'player' }]
  },
  HEMOKINESIS: {
    cardId: 'HEMOKINESIS',
    supported: true,
    effects: [
      { type: 'loseHp', amount: 2, target: 'player' },
      { type: 'damage', amount: 15, upgradeAmount: 5, target: 'selectedEnemy' }
    ]
  },
  OFFERING: {
    cardId: 'OFFERING',
    supported: true,
    effects: [
      { type: 'loseHp', amount: 6, target: 'player' },
      { type: 'gainEnergy', amount: 2, target: 'player' },
      { type: 'draw', amount: 3, upgradeAmount: 2, target: 'player' }
    ]
  },
  RAMPAGE: {
    cardId: 'RAMPAGE',
    supported: true,
    effects: [
      { type: 'damage', amount: 9, target: 'selectedEnemy' },
      { type: 'increaseCardDamage', cardId: 'RAMPAGE', amount: 5, upgradeAmount: 4, target: 'player' }
    ]
  },
  SUNDER: {
    cardId: 'SUNDER',
    supported: true,
    effects: [{ type: 'damage', amount: 24, upgradeAmount: 8, gainEnergyOnKill: 3, target: 'selectedEnemy' }]
  },
  MALAISE: {
    cardId: 'MALAISE',
    supported: true,
    effects: [
      { type: 'applyStatus', target: 'selectedEnemy', amountPerEnergy: true, amountSign: -1, status: { id: 'STRENGTH_POWER', amount: 1, damageDealtBonusPerStack: 1 }, upgradeAmount: 1 },
      { type: 'applyStatus', target: 'selectedEnemy', amountPerEnergy: true, status: { id: 'WEAK_POWER', amount: 1, damageDealtMultiplier: 0.75 }, upgradeAmount: 1 }
    ],
    limitations: ['Enemy attack intent values are trusted as already modified by the game. The post-Malaise intent forecast is not recomputed from enemy Strength or Weak.']
  },
  SKEWER: {
    cardId: 'SKEWER',
    supported: true,
    effects: [{ type: 'damage', amount: 8, upgradeAmount: 3, hitsPerEnergy: true, target: 'selectedEnemy' }]
  },
  WHIRLWIND: {
    cardId: 'WHIRLWIND',
    supported: true,
    effects: [{ type: 'damage', amount: 5, upgradeAmount: 3, hitsPerEnergy: true, target: 'allEnemies' }]
  },
  DRAMATIC_ENTRANCE: {
    cardId: 'DRAMATIC_ENTRANCE',
    supported: true,
    effects: [{ type: 'damage', amount: 11, upgradeAmount: 4, target: 'allEnemies' }]
  },
  FEAR: {
    cardId: 'FEAR',
    supported: true,
    effects: [
      { type: 'damage', amount: 7, upgradeAmount: 1, target: 'selectedEnemy' },
      { type: 'applyStatus', target: 'selectedEnemy', status: { id: 'VULNERABLE_POWER', amount: 1, damageReceivedMultiplier: 1.5 }, upgradeAmount: 1 }
    ]
  },
  MASTER_OF_STRATEGY: {
    cardId: 'MASTER_OF_STRATEGY',
    supported: true,
    exhausts: true,
    effects: [{ type: 'draw', amount: 3, upgradeAmount: 1, target: 'player' }]
  },
  PREPARED: {
    cardId: 'PREPARED',
    supported: true,
    effects: [
      { type: 'draw', amount: 1, upgradeAmount: 1, target: 'player' },
      { type: 'discard', amount: 1, upgradeAmount: 1, target: 'player' }
    ],
    limitations: ['The specific card selected for discard and its card-specific discard triggers are not simulated.']
  },
  RAGE: {
    cardId: 'RAGE',
    supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'RAGE_POWER', amount: 3, blockPerAttackCard: 1 }, upgradeAmount: 2 }],
    explanation: 'Gain Block whenever you play an Attack this turn.'
  },
  TURBO: {
    cardId: 'TURBO',
    supported: true,
    effects: [{ type: 'gainEnergy', amount: 2, upgradeAmount: 1, target: 'player' }],
    limitations: ['Creates a Void curse in the discard pile; the eventual draw/exhaust consequence is not simulated.']
  },
  SCRAWL: {
    cardId: 'SCRAWL',
    supported: true,
    exhausts: true,
    effects: [{ type: 'drawToHandSize', handSize: 10, target: 'player' }]
  },
  ADAPTIVE_STRIKE: {
    cardId: 'ADAPTIVE_STRIKE',
    supported: true,
    effects: [{ type: 'damage', amount: 18, upgradeAmount: 5, target: 'selectedEnemy' }],
    limitations: ['Creates a copy of itself in the discard pile at 0 Energy; the generated copy is not sequenced in the current turn.']
  },
  ADRENALINE: {
    cardId: 'ADRENALINE',
    supported: true,
    exhausts: true,
    effects: [
      { type: 'gainEnergy', amount: 1, upgradeAmount: 1, target: 'player' },
      { type: 'draw', amount: 2, target: 'player' }
    ]
  },
  ALIGNMENT: {
    cardId: 'ALIGNMENT',
    supported: true,
    effects: [{ type: 'gainEnergy', amount: 2, upgradeAmount: 1, target: 'player' }]
  },
  APPARITION: {
    cardId: 'APPARITION',
    supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'INTANGIBLE_POWER', amount: 1, damageCapPerHit: 1 } }],
    limitations: ['The Boot relic changes Intangible damage cap to 5; relic state is not modeled and this forecast assumes the default cap of 1.']
  },
  ARMAMENTS: {
    cardId: 'ARMAMENTS',
    supported: true,
    effects: [{ type: 'block', amount: 5, target: 'player' }],
    limitations: ['The card offers a hand upgrade choice, or upgrades all eligible hand cards when upgraded; the selected upgrade and its future card effects are not simulated.']
  },
  ASSASSINATE: {
    cardId: 'ASSASSINATE',
    supported: true,
    effects: [
      { type: 'damage', amount: 10, upgradeAmount: 3, target: 'selectedEnemy' },
      { type: 'applyStatus', target: 'selectedEnemy', status: { id: 'VULNERABLE_POWER', amount: 1, damageReceivedMultiplier: 1.5 }, upgradeAmount: 1 }
    ]
  },
  ASTRAL_PULSE: {
    cardId: 'ASTRAL_PULSE',
    supported: true,
    effects: [{ type: 'damage', amount: 14, upgradeAmount: 4, target: 'allEnemies' }]
  },
  BACKSTAB: {
    cardId: 'BACKSTAB',
    supported: true,
    exhausts: true,
    effects: [{ type: 'damage', amount: 11, upgradeAmount: 4, target: 'selectedEnemy' }]
  },
  ENTRENCH: {
    cardId: 'ENTRENCH',
    supported: true,
    effects: [{ type: 'block', amount: 0, amountFromPlayerBlock: true, target: 'player' }]
  },
  IMPERVIOUS: {
    cardId: 'IMPERVIOUS',
    supported: true,
    exhausts: true,
    effects: [{ type: 'block', amount: 30, upgradeAmount: 10, target: 'player' }]
  },
  WRAITH_FORM: {
    cardId: 'WRAITH_FORM',
    supported: true,
    effects: [
      { type: 'applyStatus', target: 'player', status: { id: 'INTANGIBLE_POWER', amount: 2, damageCapPerHit: 1 }, upgradeAmount: 1 }
    ],
    limitations: ['Also applies a recurring Dexterity loss; the delayed loss is not simulated. The Boot relic changes Intangible damage cap to 5 and is not modeled.']
  },
  BURNING_PACT: {
    cardId: 'BURNING_PACT',
    supported: true,
    effects: [
      { type: 'exhaust', amount: 1, target: 'player' },
      { type: 'draw', amount: 2, upgradeAmount: 1, target: 'player' }
    ],
    limitations: ['The card selected for Exhaust is not identified; a card the route later plays could be the selected card. Exhaust-trigger powers are not simulated.']
  },
  DAGGER_THROW: {
    cardId: 'DAGGER_THROW',
    supported: true,
    effects: [
      { type: 'damage', amount: 9, upgradeAmount: 3, target: 'selectedEnemy' },
      { type: 'draw', amount: 1, target: 'player' },
      { type: 'discard', amount: 1, target: 'player' }
    ],
    limitations: ['The selected discard is not identified; card-specific discard triggers or costs are omitted.']
  },
  DOUBLE_ENERGY: {
    cardId: 'DOUBLE_ENERGY',
    supported: true,
    effects: [{ type: 'multiplyEnergy', multiplier: 2, target: 'player' }]
  },
  MIND_BLAST: {
    cardId: 'MIND_BLAST',
    supported: true,
    effects: [{ type: 'damageFromDrawPile', target: 'selectedEnemy' }]
  },
  SECOND_WIND: {
    cardId: 'SECOND_WIND',
    supported: true,
    effects: [
      { type: 'blockPerHandCard', amount: 5, upgradeAmount: 2, target: 'player' },
      { type: 'exhaustAll', target: 'player' }
    ],
    limitations: ['The hand is exhausted as modeled, but powers triggered by each individual Exhaust are not simulated.']
  },
  ARSENAL: {
    cardId: 'ARSENAL',
    supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'ARSENAL_POWER', amount: 1, strengthPerGeneratedCard: 1 } }]
  },
  FEEL_NO_PAIN: {
    cardId: 'FEEL_NO_PAIN',
    supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'FEEL_NO_PAIN_POWER', amount: 3, blockPerExhaustedCard: 3 }, upgradeAmount: 1 }]
  },
  BUFFER: {
    cardId: 'BUFFER',
    supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'BUFFER_POWER', amount: 1, preventDamageHitCount: 1 }, upgradeAmount: 1 }]
  },
  DODGE_AND_ROLL: {
    cardId: 'DODGE_AND_ROLL',
    supported: true,
    effects: [{ type: 'block', amount: 4, upgradeAmount: 2, target: 'player' }],
    limitations: ['Also grants the same amount of Block next turn; delayed Block is not included in this turn forecast.']
  },
  FIEND_FIRE: {
    cardId: 'FIEND_FIRE',
    supported: true,
    exhausts: true,
    effects: [{ type: 'damage', amount: 7, upgradeAmount: 3, hitsFromHandAndExhaust: true, target: 'selectedEnemy' }]
  },
  GLACIER: {
    cardId: 'GLACIER',
    supported: true,
    effects: [{ type: 'block', amount: 6, upgradeAmount: 3, target: 'player' }],
    limitations: ['Channels two Frost orbs; passive Block and evoke effects are not simulated.']
  },
  GO_FOR_THE_EYES: {
    cardId: 'GO_FOR_THE_EYES',
    supported: true,
    effects: [
      { type: 'damage', amount: 3, upgradeAmount: 1, target: 'selectedEnemy' },
      { type: 'applyStatus', target: 'selectedEnemy', onlyIfTargetIntentAttacks: true, status: { id: 'WEAK_POWER', amount: 1, damageDealtMultiplier: 0.75 }, upgradeAmount: 1 }
    ]
  },
  HYPERBEAM: {
    cardId: 'HYPERBEAM',
    supported: true,
    effects: [{ type: 'damage', amount: 26, upgradeAmount: 8, target: 'allEnemies' }],
    limitations: ['Reduces Focus by 3 (4 upgraded); orb passive and evoke forecasts are not yet modeled.']
  },
  METEOR_STRIKE: {
    cardId: 'METEOR_STRIKE',
    supported: true,
    effects: [{ type: 'damage', amount: 24, upgradeAmount: 6, target: 'selectedEnemy' }],
    limitations: ['Channels three Plasma orbs; their passive Energy and evoke effects are not simulated.']
  },
  SWEEPING_BEAM: {
    cardId: 'SWEEPING_BEAM',
    supported: true,
    effects: [
      { type: 'damage', amount: 6, upgradeAmount: 3, target: 'allEnemies' },
      { type: 'draw', amount: 1, target: 'player' }
    ]
  },
  BARRICADE: {
    cardId: 'BARRICADE', supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'BARRICADE_POWER', amount: 1, preservesBlock: true } }]
  },
  BOOT_SEQUENCE: {
    cardId: 'BOOT_SEQUENCE', supported: true, exhausts: true,
    effects: [{ type: 'block', amount: 10, upgradeAmount: 3, target: 'player' }]
  },
  CLASH: {
    cardId: 'CLASH', supported: true, requiresOtherCardsType: 'attack',
    effects: [{ type: 'damage', amount: 14, upgradeAmount: 4, target: 'selectedEnemy' }]
  },
  CORRUPTION: {
    cardId: 'CORRUPTION', supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'CORRUPTION_POWER', amount: 1, skillsCostZero: true, skillsExhaust: true } }]
  },
  DARK_EMBRACE: {
    cardId: 'DARK_EMBRACE', supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'DARK_EMBRACE_POWER', amount: 1, drawPerExhaustedCard: 1 } }]
  },
  FEED: {
    cardId: 'FEED', supported: true, exhausts: true,
    effects: [{ type: 'damage', amount: 10, upgradeAmount: 2, gainMaxHpOnKill: 3, target: 'selectedEnemy' }]
  },
  FINISHER: {
    cardId: 'FINISHER', supported: true,
    effects: [{ type: 'damage', amount: 6, upgradeAmount: 2, hitsPerAttackCardPlayed: true, target: 'selectedEnemy' }]
  },
  BACKFLIP: {
    cardId: 'BACKFLIP',
    supported: true,
    effects: [
      { type: 'block', amount: 5, upgradeAmount: 3, target: 'player' },
      { type: 'draw', amount: 2, target: 'player' }
    ]
  },
  BEAM_CELL: {
    cardId: 'BEAM_CELL',
    supported: true,
    effects: [
      { type: 'damage', amount: 3, upgradeAmount: 1, target: 'selectedEnemy' },
      { type: 'applyStatus', target: 'selectedEnemy', status: { id: 'VULNERABLE_POWER', amount: 1, damageReceivedMultiplier: 1.5 }, upgradeAmount: 1 }
    ]
  },
  BLUR: {
    cardId: 'BLUR',
    supported: true,
    effects: [
      { type: 'block', amount: 5, upgradeAmount: 3, target: 'player' },
      { type: 'applyStatus', target: 'player', status: { id: 'BLUR_POWER', amount: 1 } }
    ],
    limitations: ['Blur preserves Block across the turn boundary; this single-turn route does not model turn-boundary Block decay.']
  },
  BODY_SLAM: {
    cardId: 'BODY_SLAM',
    supported: true,
    effects: [{ type: 'damage', amount: 0, amountFromPlayerBlock: true, target: 'selectedEnemy' }]
  },
  COLD_SNAP: {
    cardId: 'COLD_SNAP',
    supported: true,
    effects: [{ type: 'damage', amount: 6, upgradeAmount: 3, target: 'selectedEnemy' }],
    limitations: ['Channels a Frost orb; orb capacity, passive Block and evoke effects are not simulated.']
  },
  DASH: {
    cardId: 'DASH',
    supported: true,
    effects: [
      { type: 'block', amount: 10, upgradeAmount: 3, target: 'player' },
      { type: 'damage', amount: 10, upgradeAmount: 3, target: 'selectedEnemy' }
    ]
  },
  DAGGER_SPRAY: {
    cardId: 'DAGGER_SPRAY',
    supported: true,
    effects: [{ type: 'damage', amount: 4, upgradeAmount: 2, hits: 2, target: 'allEnemies' }]
  },
  DEFLECT: {
    cardId: 'DEFLECT',
    supported: true,
    effects: [{ type: 'block', amount: 4, upgradeAmount: 3, target: 'player' }]
  },
  FLASH_OF_STEEL: {
    cardId: 'FLASH_OF_STEEL',
    supported: true,
    effects: [
      { type: 'damage', amount: 5, upgradeAmount: 3, target: 'selectedEnemy' },
      { type: 'draw', amount: 1, target: 'player' }
    ]
  },
  FLAME_BARRIER: {
    cardId: 'FLAME_BARRIER',
    supported: true,
    effects: [
      { type: 'block', amount: 12, upgradeAmount: 4, target: 'player' },
      { type: 'applyStatus', target: 'player', status: { id: 'FLAME_BARRIER_POWER', amount: 4, retaliationDamagePerHit: 4 }, upgradeAmount: 2 }
    ],
    limitations: ['Reflects damage when enemies attack; the incoming-hit retaliation is shown as a power but not yet subtracted from enemy HP forecasts.']
  },
  FOOTWORK: {
    cardId: 'FOOTWORK',
    supported: true,
    effects: [{ type: 'applyStatus', target: 'player', status: { id: 'DEXTERITY_POWER', amount: 2, blockBonusPerStack: 1 }, upgradeAmount: 1 }]
  },
  HEADBUTT: {
    cardId: 'HEADBUTT',
    supported: true,
    effects: [{ type: 'damage', amount: 9, upgradeAmount: 3, target: 'selectedEnemy' }],
    limitations: ['Moves a selected card from discard to the top of the draw pile; that later draw is not simulated.']
  },
  LEG_SWEEP: {
    cardId: 'LEG_SWEEP',
    supported: true,
    effects: [
      { type: 'block', amount: 11, upgradeAmount: 3, target: 'player' },
      { type: 'applyStatus', target: 'selectedEnemy', status: { id: 'WEAK_POWER', amount: 2, damageDealtMultiplier: 0.75 }, upgradeAmount: 1 }
    ]
  },
  NEUTRALIZE: {
    cardId: 'NEUTRALIZE',
    supported: true,
    effects: [
      { type: 'damage', amount: 3, upgradeAmount: 1, target: 'selectedEnemy' },
      { type: 'applyStatus', target: 'selectedEnemy', status: { id: 'WEAK_POWER', amount: 1, damageDealtMultiplier: 0.75 }, upgradeAmount: 1 }
    ]
  },
  POMMEL_STRIKE: {
    cardId: 'POMMEL_STRIKE',
    supported: true,
    effects: [
      { type: 'damage', amount: 9, upgradeAmount: 1, target: 'selectedEnemy' },
      { type: 'draw', amount: 1, upgradeAmount: 1, target: 'player' }
    ]
  },
  POISONED_STAB: {
    cardId: 'POISONED_STAB',
    supported: true,
    effects: [
      { type: 'damage', amount: 6, upgradeAmount: 2, target: 'selectedEnemy' },
      { type: 'applyStatus', target: 'selectedEnemy', status: { id: 'POISON_POWER', amount: 3, poisonDamagePerStack: 1 }, upgradeAmount: 1 }
    ],
    limitations: ['Poison is valued for one expected tick; its remaining duration and exact end-of-turn timing are not simulated.']
  },
  SHOCKWAVE: {
    cardId: 'SHOCKWAVE',
    supported: true,
    effects: [
      { type: 'applyStatus', target: 'allEnemies', status: { id: 'WEAK_POWER', amount: 3, damageDealtMultiplier: 0.75 }, upgradeAmount: 2 },
      { type: 'applyStatus', target: 'allEnemies', status: { id: 'VULNERABLE_POWER', amount: 3, damageReceivedMultiplier: 1.5 }, upgradeAmount: 2 }
    ],
    explanation: 'Apply 3 Weak and 3 Vulnerable to all enemies.'
  },
  SHRUG_IT_OFF: {
    cardId: 'SHRUG_IT_OFF',
    supported: true,
    effects: [
      { type: 'block', amount: 8, upgradeAmount: 3, target: 'player' },
      { type: 'draw', amount: 1, target: 'player' }
    ]
  },
  SUCKER_PUNCH: {
    cardId: 'SUCKER_PUNCH',
    supported: true,
    effects: [
      { type: 'damage', amount: 8, upgradeAmount: 2, target: 'selectedEnemy' },
      { type: 'applyStatus', target: 'selectedEnemy', status: { id: 'WEAK_POWER', amount: 1, damageDealtMultiplier: 0.75 }, upgradeAmount: 1 }
    ]
  },
  THUNDERCLAP: {
    cardId: 'THUNDERCLAP',
    supported: true,
    effects: [
      { type: 'damage', amount: 4, upgradeAmount: 3, target: 'allEnemies' },
      { type: 'applyStatus', target: 'allEnemies', status: { id: 'VULNERABLE_POWER', amount: 1, damageReceivedMultiplier: 1.5 } }
    ]
  },
  UPPERCUT: {
    cardId: 'UPPERCUT',
    supported: true,
    effects: [
      { type: 'damage', amount: 13, target: 'selectedEnemy' },
      { type: 'applyStatus', target: 'selectedEnemy', status: { id: 'WEAK_POWER', amount: 1, damageDealtMultiplier: 0.75 }, upgradeAmount: 1 },
      { type: 'applyStatus', target: 'selectedEnemy', status: { id: 'VULNERABLE_POWER', amount: 1, damageReceivedMultiplier: 1.5 }, upgradeAmount: 1 }
    ]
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
  },
  DEXTERITY_POWER: {
    id: 'DEXTERITY_POWER',
    blockBonusPerStack: 1
  },
  POISON_POWER: {
    id: 'POISON_POWER',
    poisonDamagePerStack: 1
  },
  THORNS_POWER: {
    id: 'THORNS_POWER',
    retaliationDamagePerHit: 1
  },
  FLAME_BARRIER_POWER: {
    id: 'FLAME_BARRIER_POWER',
    retaliationDamagePerHit: 1
  },
  ACCURACY_POWER: {
    id: 'ACCURACY_POWER',
    shivDamageBonusPerStack: 1
  },
  AFTERIMAGE_POWER: {
    id: 'AFTERIMAGE_POWER',
    blockPerCardPlayed: 1
  },
  INTANGIBLE_POWER: {
    id: 'INTANGIBLE_POWER',
    damageCapPerHit: 1
  },
  FEEL_NO_PAIN_POWER: {
    id: 'FEEL_NO_PAIN_POWER',
    blockPerExhaustedCard: 3
  },
  ARSENAL_POWER: {
    id: 'ARSENAL_POWER',
    strengthPerGeneratedCard: 1
  },
  BUFFER_POWER: {
    id: 'BUFFER_POWER',
    preventDamageHitCount: 1
  },
  CORRUPTION_POWER: {
    id: 'CORRUPTION_POWER', skillsCostZero: true, skillsExhaust: true
  },
  DARK_EMBRACE_POWER: {
    id: 'DARK_EMBRACE_POWER', drawPerExhaustedCard: 1
  },
  BARRICADE_POWER: {
    id: 'BARRICADE_POWER', preservesBlock: true
  },
  RAGE_POWER: {
    id: 'RAGE_POWER',
    blockPerAttackCard: 1
  },
  NO_DRAW_POWER: {
    id: 'NO_DRAW_POWER',
    preventsDraw: true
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
