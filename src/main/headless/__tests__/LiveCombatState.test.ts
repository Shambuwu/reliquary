import type { RawSnapshot } from '../../scry/readerProtocol'
import { buildHeadlessLiveState } from '../LiveCombatState'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function card(id: string, upgradeLevel = 0) {
  return {
    id,
    instanceId: id + '-instance',
    upgradeLevel,
    enchantment: null,
    enchantmentAmount: 0,
    enchantmentStatus: 0,
    affliction: null,
    afflictionAmount: 0,
    costsX: false,
    cost: 1,
    defaultCost: 1,
    isPermanent: true,
    baseAddress: id,
    meta: null
  }
}

export function snapshot(): RawSnapshot {
  const testPower = { id: 'TEST_POWER', amount: 2, skipNextDurationTick: true }
  return {
    nGame: { roomType: 'combat' } as unknown as RawSnapshot['nGame'],
    enemies: {
      enemiesComplete: true,
      enemies: [{
        id: 'enemy-1',
        modelId: 'SLIME',
        nextMoveId: 'SLAM',
        name: 'Slime',
        currentHp: 18,
        maxHp: 18,
        block: 0,
        powers: [testPower],
        powersComplete: true,
        intents: [],
        intentsComplete: true
      }],
      player: {
        energy: 3,
        maxEnergy: 3,
        stars: 0,
        currentHp: 50,
        maxHp: 60,
        block: 5,
        powers: [testPower],
        powersComplete: true
      },
      roundNumber: 2,
      isCombatInProgress: true,
      currentSide: 1
    },
    pile: {
      draw: [card('DEFEND'), card('STRIKE')],
      discard: [],
      play: [],
      hand: [card('BASH', 1), card('STRIKE')],
      exhaust: [],
      deck: [],
      relics: [],
      relicInstances: [],
      relicInstancesComplete: true,
      potionSlots: [{ id: 'FIRE_POTION', readable: true }, { id: null, readable: true }],
      potionSlotsComplete: true,
      availability: {
        counts: { draw: true, discard: true, play: true, hand: true, exhaust: true },
        compositions: { draw: true, discard: true, play: true, hand: true, exhaust: true },
        relics: true
      },
      drawCount: 2,
      discardCount: 0,
      playCount: 0,
      handCount: 2,
      exhaustCount: 0,
      deckSize: 4,
      deckPartial: false
    },
    items: null
  } as unknown as RawSnapshot
}

export function runHeadlessStateTests(): void {
  for (const count of [0, 2, 4, null, undefined, -1, 1.5]) {
    const raw = snapshot()
    raw.enemies!.player!.powers = [{
      id: 'JUGGLING_POWER', amount: 1, skipNextDurationTick: false,
      jugglingAttacksPlayedThisTurn: count
    }]
    const live = buildHeadlessLiveState(raw)
    if (count === 0 || count === 2 || count === 4) {
      assert(live.ok && live.state.player.powers[0]?.juggling_attacks_played_this_turn === count,
        'Juggling must preserve the exact attack count independently of Amount.')
    } else {
      assert(!live.ok, 'Juggling with an unproven attack count must reject verification.')
    }
  }
  const full = buildHeadlessLiveState(snapshot())
  assert(full.ok, 'Complete Scry combat snapshot should be accepted.')
  assert(full.state.player.energy === 3, 'Player energy must be preserved.')
  assert(full.state.enemies[0]?.model_id === 'SLIME', 'Enemy identity must be preserved.')
  assert(full.state.piles.draw.map(c => c.id).join(',') === 'DEFEND,STRIKE', 'Draw-pile order must be preserved.')
  assert(full.state.piles.hand.map(c => c.id).join(',') === 'BASH,STRIKE', 'Hand order must be preserved.')
  assert(full.state.piles.hand[0]?.current_cost === 1, 'Current card cost must be preserved.')
  assert(full.state.piles.hand[0]?.enchantment_status === 0, 'Enchantment status must be preserved.')
  assert(full.state.piles.hand[0]?.default_cost === 1, 'Canonical card cost must be preserved.')
  assert(full.state.player.powers[0]?.skip_next_duration_tick === true, 'Player power duration flags must be preserved.')
  assert(full.state.enemies[0]?.powers[0]?.skip_next_duration_tick === true, 'Enemy power duration flags must be preserved.')
  assert(full.state.potion_slots[0] === 'FIRE_POTION', 'Potion slot order must be preserved.')

  const optionalLifecycle = snapshot()
  optionalLifecycle.enemies!.player!.powers = [{ id: 'TEST_POWER', amount: 2, skipNextDurationTick: null }]
  optionalLifecycle.enemies!.enemies[0]!.powers = [{ id: 'TEST_POWER', amount: 2, skipNextDurationTick: null }]
  const acceptedOptionalLifecycle = buildHeadlessLiveState(optionalLifecycle)
  assert(acceptedOptionalLifecycle.ok, 'Unavailable optional power lifecycle flags must not invalidate readable power identities and amounts.')
  if (acceptedOptionalLifecycle.ok) {
    assert(acceptedOptionalLifecycle.state.player.powers[0]?.skip_next_duration_tick === null, 'Unavailable power lifecycle flags must remain explicitly unknown.')
  }

  const incompletePowerList = snapshot()
  incompletePowerList.enemies!.player!.powersComplete = false
  const rejectedPowerList = buildHeadlessLiveState(incompletePowerList)
  assert(!rejectedPowerList.ok && rejectedPowerList.reason.includes('Player powers are incomplete'), 'A partial player power list must still be rejected.')

  const missingPowerAmount = snapshot()
  missingPowerAmount.enemies!.player!.powers = [{ id: 'TEST_POWER', amount: Number.NaN, skipNextDurationTick: true }]
  const rejectedPowerAmount = buildHeadlessLiveState(missingPowerAmount)
  assert(!rejectedPowerAmount.ok && rejectedPowerAmount.reason.includes('invalid identity or amount'), 'An invalid power amount must still be rejected.')

  const partial = snapshot()
  partial.pile!.availability.compositions.draw = false
  const rejectedPile = buildHeadlessLiveState(partial)
  assert(!rejectedPile.ok && rejectedPile.reason.includes('draw'), 'Incomplete draw pile must be rejected.')

  const torn = snapshot()
  torn.pile!.hand[0]!.enchantmentAmount = null
  const rejectedCard = buildHeadlessLiveState(torn)
  assert(!rejectedCard.ok && rejectedCard.reason.includes('card pile'), 'Unreadable card modifiers must be rejected.')

  const unknownCost = snapshot()
  unknownCost.pile!.hand[0]!.cost = null
  const rejectedCost = buildHeadlessLiveState(unknownCost)
  assert(!rejectedCost.ok && rejectedCost.reason.includes('card pile'), 'Unreadable current card cost must be rejected.')

  const failed = snapshot()
  failed.readFailures = { enemies: true }
  const rejectedReader = buildHeadlessLiveState(failed)
  assert(!rejectedReader.ok && rejectedReader.reason.includes('readers failed'), 'Core reader failure must be rejected.')

  const optionalFailed=snapshot()
  optionalFailed.readFailures={items:true}
  assert(buildHeadlessLiveState(optionalFailed).ok,'An optional offer read failure cannot invalidate independent combat state.')

  const unknownEnemy = snapshot()
  unknownEnemy.enemies!.enemies[0]!.nextMoveId = null
  const rejectedMove = buildHeadlessLiveState(unknownEnemy)
  assert(!rejectedMove.ok && rejectedMove.reason === 'Enemy 0 is missing move.', 'Unknown enemy move must have a specific diagnostic.')

  const missingIdentity = snapshot()
  missingIdentity.enemies!.enemies[0]!.modelId = null
  const rejectedIdentity = buildHeadlessLiveState(missingIdentity)
  assert(!rejectedIdentity.ok && rejectedIdentity.reason === 'Enemy 0 is missing identity.', 'Missing enemy identity must have a specific diagnostic.')

  const missingHp = snapshot()
  missingHp.enemies!.enemies[0]!.currentHp = null
  const rejectedHp = buildHeadlessLiveState(missingHp)
  assert(!rejectedHp.ok && rejectedHp.reason === 'Enemy 0 is missing current HP.', 'Missing enemy HP must have a specific diagnostic.')
}
