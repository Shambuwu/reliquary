import type {
  CombatCardInstance,
  CombatEnemy,
  CombatPile,
  CombatPlayer,
  CombatState,
  Knowledge,
  Observation
} from "./model";

function cloneKnowledge<T>(
  source: Knowledge<T>,
  cloneValue: (value: T) => T
): Knowledge<T> {
  return source.kind === "known"
    ? { kind: "known", value: cloneValue(source.value) }
    : { kind: "unknown", reason: source.reason };
}

function cloneObservation<T>(source: Observation<T>, cloneValue: (value: T) => T): Observation<T> {
  if (source.kind === "known") return { kind: "known", value: cloneValue(source.value) };
  if (source.kind === "incomplete") return { kind: "incomplete", known: cloneValue(source.known), reason: source.reason };
  return { kind: "unknown", reason: source.reason };
}

function cloneCard(card: CombatCardInstance): CombatCardInstance {
  return {
    ...card,
    instanceId: cloneKnowledge(card.instanceId, (value) => value),
    currentCost: cloneKnowledge(card.currentCost, (value) => value),
    localCost: cloneKnowledge(card.localCost, (value) => value),
    defaultCost: cloneKnowledge(card.defaultCost, (value) => value),
    costsX: cloneKnowledge(card.costsX, (value) => value),
    enchantment: cloneKnowledge(card.enchantment, (value) => value),
    affliction: cloneKnowledge(card.affliction, (value) => value),
    cardType: cloneKnowledge(card.cardType, (value) => value)
  };
}

function clonePile(pile: CombatPile): CombatPile {
  return {
    knownCards: pile.knownCards.map(cloneCard),
    unidentifiedCount: cloneKnowledge(pile.unidentifiedCount, (value) => value),
    count: cloneKnowledge(pile.count, (value) => value),
    compositionComplete: pile.compositionComplete
  };
}

function clonePlayer(player: CombatPlayer): CombatPlayer {
  return {
    hp: cloneKnowledge(player.hp, (value) => value),
    maxHp: cloneKnowledge(player.maxHp, (value) => value),
    block: cloneKnowledge(player.block, (value) => value),
    energy: cloneKnowledge(player.energy, (value) => value),
    maxEnergy: cloneKnowledge(player.maxEnergy, (value) => value),
    stars: cloneKnowledge(player.stars, (value) => value),
    powers: cloneObservation(player.powers, (powers) => powers.map((power) => ({
      ...power,
      duration: cloneKnowledge(power.duration, (value) => value),
      skipNextDurationTick: cloneKnowledge(power.skipNextDurationTick, (value) => value)
    }))),
    relics: cloneKnowledge(player.relics, (relics) => relics.map((relic) => ({
      ...relic,
      status: cloneKnowledge(relic.status, (value) => value),
      stackCount: cloneKnowledge(relic.stackCount, (value) => value),
      isWax: cloneKnowledge(relic.isWax, (value) => value),
      isMelted: cloneKnowledge(relic.isMelted, (value) => value)
    }))),
    potions: cloneObservation(player.potions, (potions) => potions.map((potion) => ({
      ...potion,
      potionId: cloneKnowledge(potion.potionId, (value) => value)
    })))
  };
}

function cloneEnemy(enemy: CombatEnemy): CombatEnemy {
  return {
    ...enemy,
    modelId: cloneKnowledge(enemy.modelId, (value) => value),
    nextMoveId: cloneKnowledge(enemy.nextMoveId, (value) => value),
    name: cloneKnowledge(enemy.name, (value) => value),
    hp: cloneKnowledge(enemy.hp, (value) => value),
    maxHp: cloneKnowledge(enemy.maxHp, (value) => value),
    block: cloneKnowledge(enemy.block, (value) => value),
    powers: cloneObservation(enemy.powers, (powers) => powers.map((power) => ({
      ...power,
      duration: cloneKnowledge(power.duration, (value) => value),
      skipNextDurationTick: cloneKnowledge(power.skipNextDurationTick, (value) => value)
    }))),
    currentIntents: cloneObservation(enemy.currentIntents, (intents) =>
      intents.map((intent) => ({
        ...intent,
        attack: cloneKnowledge(intent.attack, (attack) => ({
          ...attack,
          damagePerHit: cloneKnowledge(attack.damagePerHit, (value) => value),
          hitCount: cloneKnowledge(attack.hitCount, (value) => value),
          damageAlreadyModified: cloneKnowledge(attack.damageAlreadyModified, (value) => value)
        }))
      }))
    )
  };
}

/**
 * Returns a fully independent plain-data copy. Mutating nested arrays or
 * records on the returned state cannot mutate the source state.
 */
export function cloneCombatState(state: CombatState): CombatState {
  return {
    schemaVersion: 2,
    combatActive: cloneKnowledge(state.combatActive, (value) => value),
    turnPhase: cloneKnowledge(state.turnPhase, (value) => value),
    roundNumber: cloneKnowledge(state.roundNumber, (value) => value),
    rng: cloneKnowledge(state.rng, (rng) => ({ exact: true, streams: rng.streams.map((stream) => ({ ...stream })) })),
    player: clonePlayer(state.player),
    enemies: cloneKnowledge(state.enemies, (enemies) => enemies.map(cloneEnemy)),
    piles: {
      draw: clonePile(state.piles.draw),
      hand: clonePile(state.piles.hand),
      discard: clonePile(state.piles.discard),
      exhaust: clonePile(state.piles.exhaust),
      play: clonePile(state.piles.play)
    }
  };
}
