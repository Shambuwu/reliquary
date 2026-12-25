import type { SpireNetShadowRequest, SpireNetShadowSummary } from './SpireNetHostClient'
import type { SpireAdvisorInference } from './SpireAdvisorRuntime'
import type { CombatAdvisorCardModifiers, Sts2CombatAdvisorStep, Sts2HeadlessAdvisorState } from '@shared/types'
import { observedStarBalance } from '../../shared/starBalance'

type Snapshot = NonNullable<SpireNetShadowSummary['decision_snapshot']>
export type PolicyLegalAction = Snapshot['actions'][number]

function isSoloPolicySnapshot(snapshot: Snapshot): boolean {
  if (snapshot.seat_count === undefined) {
    return snapshot.acting_seat === undefined && snapshot.seat_mask === undefined &&
      snapshot.actions.every(action => action.seat === undefined)
  }
  // Decision.Seal sets the mask from the legal rows; an empty solo decision
  // has mask zero. Preserve the existing no-unmasked-legal-action behavior.
  const expectedMask = snapshot.actions.length === 0 ? 0 : 1
  return snapshot.seat_count === 1 && snapshot.acting_seat === 0 && snapshot.seat_mask === expectedMask &&
    snapshot.actions.every(action => action.seat === 0)
}

export function rankActions(inference: SpireAdvisorInference, snapshot: Snapshot) {
  if (!isSoloPolicySnapshot(snapshot)) throw new Error('Multiplayer policy is not enabled.')
  return rankPolicyRows(inference, snapshot)
}

function rankPolicyRows(inference: SpireAdvisorInference, snapshot: Snapshot) {
  const rows = inference.actions
  const legal = new Map(snapshot.actions.map(action => [action.index, action]))
  if (!rows || rows.length !== snapshot.action_count || inference.n_actions !== snapshot.action_count ||
      legal.size !== rows.length || new Set(rows.map(r => r.row)).size !== rows.length) {
    throw new Error('Policy rows do not match the engine legal actions.')
  }
  return rows.map(row => {
    const action = legal.get(row.row)
    if (!action || !Number.isInteger(row.row) || !Number.isFinite(row.prob) || row.prob < 0) {
      throw new Error('Invalid policy row for this decision.')
    }
    return { action, probability: row.prob, banned: row.banned }
  }).filter(row => !row.banned)
    .sort((a,b) => b.probability - a.probability || a.action.index - b.action.index)
}

interface VerifiedLocalSeat {
  seat: number
  decisionSignature: string
}

/** Inactive multiplayer adapter. Proof must come from verified replay/roster
 * correspondence outside the snapshot. Call before inference or a forced step. */
export function admitLocalSeatActions(snapshot: Snapshot, proof: VerifiedLocalSeat | null): ReadonlySet<number> | null {
  const { seat_count: count, acting_seat: acting, seat_mask: mask, decision_kind: kind, actions } = snapshot
  if (!proof || !proof.decisionSignature || proof.decisionSignature !== snapshot.state_signature ||
      typeof count !== 'number' || !Number.isInteger(count) || count < 2 || count > 4 ||
      (kind !== 'Combat' && kind !== 'CardSelect') ||
      !Array.isArray(actions) || actions.length !== snapshot.action_count || !actions.length) return null
  const validSeat = (seat: unknown): seat is number =>
    typeof seat === 'number' && Number.isInteger(seat) && seat >= 0 && seat < count
  if (!validSeat(proof.seat) || (acting !== -1 && acting !== proof.seat) ||
      (kind === 'CardSelect' && acting === -1)) return null

  let observedMask = 0
  const local = new Set<number>()
  for (const [index, action] of actions.entries()) {
    if (!action || action.index !== index || action.decision_kind !== kind || !validSeat(action.seat)) return null
    observedMask |= 1 << action.seat
    if (action.seat === proof.seat) local.add(index)
  }
  if (!local.size || observedMask !== mask ||
      (acting === -1 ? observedMask === (1 << proof.seat) : observedMask !== (1 << proof.seat))) return null
  return local
}

/** Used only once a compatible co-op policy and the caller's proof are available.
 * Validate inference against the full sealed decision and preserve its scores. */
export function rankLocalSeatActions(
  inference: SpireAdvisorInference, snapshot: Snapshot, proof: VerifiedLocalSeat | null
) {
  const admitted = admitLocalSeatActions(snapshot, proof)
  return admitted ? rankPolicyRows(inference, snapshot).filter(row => admitted.has(row.action.index)) : null
}

export function onlyEndTurn(snapshot: Snapshot): PolicyLegalAction | undefined {
  const action = snapshot.actions[0]
  return isSoloPolicySnapshot(snapshot) && snapshot.action_count === 1 && snapshot.actions.length === 1 && action?.verb === 'EndTurn'
    ? action : undefined
}

export function energyOf(snapshot: Snapshot): number {
  const energy = (snapshot.state.player as { energy?: unknown } | undefined)?.energy
  if (typeof energy !== 'number' || !Number.isFinite(energy) || energy < 0) throw new Error('Invalid engine energy.')
  return energy
}

function starsOf(snapshot: Snapshot): number | null {
  return observedStarBalance((snapshot.state.player as { stars?: unknown } | undefined)?.stars)
}

function observedHp(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function hpOf(snapshot: Snapshot): number | null {
  return observedHp((snapshot.state.player as { current_hp?: unknown } | undefined)?.current_hp)
}

function fairyConsumed(before: Snapshot, after: Snapshot, action: PolicyLegalAction): boolean {
  if (action.verb !== 'PlayCard' && action.verb !== 'UsePotion') return false
  const hp = hpOf(after)
  const previous = before.state.potions
  const next = after.state.potions
  if (hp === null || hp === 0 || !Array.isArray(previous) || !Array.isArray(next) ||
      previous.length !== next.length ||
      ![...previous, ...next].every(item => item === null || (typeof item === 'string' && item.length > 0))) return false
  return previous.some((id, index) => id === 'FAIRY_IN_A_BOTTLE' && next[index] === null) &&
    previous.filter(id => id === 'FAIRY_IN_A_BOTTLE').length > next.filter(id => id === 'FAIRY_IN_A_BOTTLE').length
}

/** Construct a policy action at an engine decision, including opening-only
 * previews. An unexecuted action has a before balance, never an after balance. */
export function policyStepAtSnapshot(
  action: PolicyLegalAction,
  snapshot: Snapshot,
  toStep: (action: PolicyLegalAction, energy: number) => Sts2CombatAdvisorStep
): Sts2CombatAdvisorStep {
  const step = { ...toStep(action, energyOf(snapshot)) }
  // The host's CardSelect frame exposes ConfirmSelection only after picks;
  // Skip is its explicitly empty option. Other decision kinds retain labels.
  if (action.decision_kind === 'CardSelect') {
    if (action.verb === 'ConfirmSelection') {
      step.kind = 'confirm-selection'
      step.label = 'Confirm selection'
    } else if (action.verb === 'Skip') {
      step.kind = 'skip-selection'
      step.label = 'Choose no cards'
    }
  }
  return {
    ...step,
    ...(action.card_id ? { cardModifiers: cardModifiers(action.card_modifiers) } : {}),
    ...(action.verb === 'SelectCard' && action.card_id ? {
      sameNamedSelectionOptions: snapshot.actions.some(other => other.index !== action.index &&
        other.verb === 'SelectCard' && other.card_id === action.card_id && other.card_upgrade === action.card_upgrade)
    } : {}),
    resolvedEnergyCost: resolvedEnergyCost(action),
    potionSlot: potionSlot(action),
    starsBefore: starsOf(snapshot), starsAfter: null
  }
}

function modifier(value: unknown): { id: string; amount: number } | null | undefined {
  if (value === null) return null
  if (typeof value !== 'object' || !value) return undefined
  const { id, amount } = value as Record<string, unknown>
  if (typeof id !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(id) ||
      typeof amount !== 'number' || !Number.isInteger(amount) || amount < -0x80000000 || amount > 0x7fffffff) return undefined
  return { id, amount }
}

function cardModifiers(raw: unknown): CombatAdvisorCardModifiers | null {
  if (typeof raw !== 'object' || !raw) return null
  const { enchantment, affliction } = raw as Record<string, unknown>
  const enchant = modifier(enchantment)
  const afflict = modifier(affliction)
  if (enchant === undefined || afflict === undefined) return null
  if (enchant === null) return { enchantment: null, affliction: afflict }
  const status = (enchantment as Record<string, unknown>).status
  if (status !== 0 && status !== 1) return null
  return { enchantment: { ...enchant, status }, affliction: afflict }
}

function resolvedEnergyCost(action: PolicyLegalAction): number | 'x' | null {
  if (action.verb !== 'PlayCard') return null
  if (action.card_costs_x === true) return 'x'
  if (action.card_costs_x !== false) return null
  const cost = action.card_resolved_cost
  return typeof cost === 'number' && Number.isSafeInteger(cost) && cost >= 0 ? cost : null
}

function potionSlot(action: PolicyLegalAction): number | null {
  return action.source_kind === 'PotionSlot' && Number.isSafeInteger(action.source_index) && action.source_index >= 0
    ? action.source_index : null
}

/** Scope to one replay and one round. Keep compact decisions, never OBS buffers.
 * A row number alone is not an identity: two targets can share a card name. */
export class TurnMemory {
  private scope = ''
  private entries = new Map<string, {
    inference?: SpireAdvisorInference
    snapshot: Snapshot
    edges: Map<string, string>
  }>()
  private visible = new Map<string, number>()

  begin(scope: string): void {
    if (this.scope !== scope || this.entries.size > 64) {
      this.entries.clear()
      this.visible.clear()
      this.scope = scope
    }
  }

  key(summary: SpireNetShadowSummary): string {
    if (!summary.live_state_match || !summary.decision_snapshot?.state_signature || !summary.decision_hash ||
        !summary.policy_history?.every(item => item.obs_hash)) return ''
    return JSON.stringify([summary.decision_snapshot.state_signature, summary.decision_hash,
      summary.policy_history.map(item => [item.obs_hash, item.step_id, item.action])])
  }

  get(key: string) { return this.entries.get(key) }

  remember(key: string, snapshot: Snapshot, inference?: SpireAdvisorInference): void {
    if (key && !this.entries.has(key)) this.entries.set(key, { snapshot, inference, edges: new Map() })
  }

  origin(key: string): number | undefined {
    const line = this.visible.get(key)
    this.visible.clear()
    return line
  }

  follow(parent: string, action: PolicyLegalAction): string {
    return this.get(parent)?.edges.get(JSON.stringify([action.index, action.fingerprint])) ?? ''
  }

  link(parent: string, action: PolicyLegalAction, child: string, line: number): void {
    if (!parent || !child) return
    this.get(parent)?.edges.set(JSON.stringify([action.index, action.fingerprint]), child)
    this.visible.set(child, line)
  }
}

export function distinctOpenings(inference: SpireAdvisorInference, snapshot: Snapshot) {
  const seen = new Set<string>()
  return rankActions(inference, snapshot).filter(({action}) => {
    const modifiers = action.card_id ? cardModifiers(action.card_modifiers) : null
    const key = JSON.stringify([action.verb, action.card_id, action.card_upgrade, action.card_cost,
      action.source_id, action.potion_id, action.target_id, action.selection_kind,
      resolvedEnergyCost(action), potionSlot(action),
      action.verb === 'SelectCard' || (action.card_id && !modifiers) ? action.index : modifiers])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 3)
}

// Each branch starts from the same verified replay. The model sees the complete
// observation/action history, including the hypothetical choices made so far.
export async function planTurn(
  request: SpireNetShadowRequest, root: SpireNetShadowSummary, first: PolicyLegalAction,
  toStep: (action: PolicyLegalAction, energy: number) => Sts2CombatAdvisorStep,
  run: (request: SpireNetShadowRequest) => Promise<SpireNetShadowSummary>,
  infer: (result: SpireNetShadowSummary) => Promise<SpireAdvisorInference>,
  current: () => boolean,
  publish: (steps: Sts2CombatAdvisorStep[], note: string, complete: boolean) => void,
  memory = new TurnMemory(), line = 0, cachedOnly = false
): Promise<void> {
  const start = root.decision_snapshot!
  if (!isSoloPolicySnapshot(start)) {
    if (current()) publish([], 'Multiplayer policy is not enabled.', false)
    return
  }
  const steps = [policyStepAtSnapshot(first, start, toStep)]
  const seen = new Set([start.state_signature])
  const indices: number[] = [], fingerprints: string[] = []
  let action = first
  let before = start
  let parent = memory.key(root)
  const report = (note: string, complete = false): void => {
    if (current()) publish(steps.slice(), note, complete)
  }
  const recordPotionOutcome = (after: unknown, defeated = false): void => {
    const step = steps[steps.length - 1]!
    if (step.kind !== 'use-potion' || step.potionId !== 'FOUL_POTION') return
    const hpBefore = hpOf(before)
    const hpAfter = observedHp(after)
    steps[steps.length - 1] = {
      ...step,
      ...(hpBefore !== null && hpAfter !== null ? { potionHp: { before: hpBefore, after: hpAfter } } : {}),
      ...(defeated ? { potionDefeat: true } : {})
    }
  }
  const recordFairyOutcome = (after: Snapshot): void => {
    if (fairyConsumed(before, after, action)) {
      steps[steps.length - 1] = { ...steps[steps.length - 1]!, fairyConsumed: true }
    }
  }
  try {
    while (current()) {
      if (action.verb === 'EndTurn') return report('End turn', true)
      if (root.branch_depth !== 0) return report('Run SpireNet repair to enable full turns.')
      if (line > 0 && steps.length >= 3) return report('Preview limit · 3 steps')
      if (steps.length >= 24) return report('Preview limit reached')
      indices.push(action.index)
      fingerprints.push(action.fingerprint)
      let child = memory.follow(parent, action)
      const cached = memory.get(child)
      let snapshot: Snapshot
      let prediction: SpireAdvisorInference | undefined
      if (cached) {
        snapshot = cached.snapshot
        if (!isSoloPolicySnapshot(snapshot)) return report('Multiplayer policy is not enabled.')
        prediction = cached.inference
        recordPotionOutcome(hpOf(snapshot))
        recordFairyOutcome(snapshot)
      } else {
        if (cachedOnly) return report('Cached preview · continuation not evaluated')
        report('Planning…')
        const next = await run({ ...request, branch_actions: indices.slice(),
          branch_action_fingerprints: fingerprints.slice(), max_steps: indices.length + 1 })
        if (!current()) return
        if (!next.live_state_match || next.branch_depth !== indices.length) {
          throw new Error(next.detail || 'Unverified turn prefix')
        }
        if (next.ok && next.status === 'wiped') {
          recordPotionOutcome(next.hp_after, true)
          return report('Projected defeat', true)
        }
        if (next.status === 'turn_finished' || next.status === 'run_won' || next.status === 'won') {
          if (next.ok && next.status !== 'turn_finished') recordPotionOutcome(next.hp_after)
          return report('Turn or combat ends', true)
        }
        if (!next.ok || next.status !== 'decision' || !next.decision_snapshot || !next.trailing_obs ||
            next.policy_history?.length !== root.policy_history!.length + indices.length ||
            !indices.every((index, i) => next.policy_history![root.policy_history!.length + i]?.action === index)) {
          throw new Error(next.detail || 'Incomplete branch observation')
        }
        snapshot = next.decision_snapshot
        if (!isSoloPolicySnapshot(snapshot)) return report('Multiplayer policy is not enabled.')
        if (snapshot.state.round_number !== start.state.round_number ||
            snapshot.state.current_side !== start.state.current_side) return report('Turn ends', true)
        // The immediate verified HP outcome is already known, even if a
        // subsequent policy inference fails or continuation is unavailable.
        recordPotionOutcome(hpOf(snapshot))
        recordFairyOutcome(snapshot)
        child = memory.key(next)
        if (!onlyEndTurn(snapshot)) {
          prediction = memory.get(child)?.inference ?? await infer(next)
          if (!current()) return
        }
      }
      const forced = onlyEndTurn(snapshot)
      if (forced) {
        memory.remember(child, snapshot)
        memory.link(parent, action, child, line)
        const energy = energyOf(snapshot)
        steps[steps.length - 1] = { ...steps[steps.length - 1]!, energyAfter: energy, starsAfter: starsOf(snapshot) }
        steps.push(policyStepAtSnapshot(forced, snapshot, toStep))
        return report('End turn', true)
      }
      if (!prediction) throw new Error('Missing policy for nonterminal decision')
      if (seen.has(snapshot.state_signature)) return report('Repeated state · partial plan')
      seen.add(snapshot.state_signature)
      const energy = energyOf(snapshot)
      steps[steps.length - 1] = { ...steps[steps.length - 1]!, energyAfter: energy, starsAfter: starsOf(snapshot) }
      const best = rankActions(prediction, snapshot)[0]
      if (!best) return report('No further policy choice')
      memory.remember(child, snapshot, prediction)
      memory.link(parent, action, child, line)
      parent = child
      before = snapshot
      action = best.action
      steps.push(policyStepAtSnapshot(action, snapshot, toStep))
    }
  } catch (error) {
    if (current()) {
      console.warn('[SpireNet] Turn preview stopped', String(error))
      report('Partial plan · continuation unavailable')
    }
  }
}

/** Preserve the stop reason for each row; complete describes the plan only. */
export function withTurnPreview(
  recommendation: NonNullable<Sts2HeadlessAdvisorState['recommendation']>,
  sequence: Sts2CombatAdvisorStep[], note: string, complete: boolean
): NonNullable<Sts2HeadlessAdvisorState['recommendation']> {
  return { ...recommendation, sequence, preview: { note, complete } }
}
