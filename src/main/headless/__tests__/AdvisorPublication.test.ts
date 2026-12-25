import assert from 'node:assert/strict'
import type { Sts2HeadlessAdvisorState } from '@shared/types'
import { mergeHeadlessAdvisorState, multiplayerAdvisorUpdate, rejectedDiagnosticKind } from '../AdvisorPublication'
import type { RawSnapshot } from '../../scry/readerProtocol'

export function runAdvisorPublicationTests(): void {
  const rawCount = (playerCount: number | null, held = false) => ({
    nGame: {playerCount}, readFailures: held ? {nGame:true} : undefined
  }) as RawSnapshot
  for (const count of [null,0,1,1.5,NaN,Infinity]) assert.equal(multiplayerAdvisorUpdate(rawCount(count)), null)
  assert.equal(multiplayerAdvisorUpdate(rawCount(2,true)), null)
  const multiplayer = multiplayerAdvisorUpdate(rawCount(2))
  assert.equal(multiplayer?.status, 'unavailable')
  assert.match(multiplayer?.detail ?? '', /Multiplayer combat advice is unsupported/)
  const missing = 'Repair SpireNet to verify the observed Fool arrow slots (host decision snapshot omitted the observation).'
  const differing = 'Fool arrow slots differs from the host decision snapshot. Policy output was not requested.'
  assert.equal(rejectedDiagnosticKind('decision', true, missing), 'host-repair')
  assert.equal(rejectedDiagnosticKind('decision', true, differing), 'state-mismatch')
  assert.equal(rejectedDiagnosticKind('state_mismatch', false, null), 'state-mismatch')
  assert.equal(rejectedDiagnosticKind('state_mismatch', false, missing), 'state-mismatch')
  assert.equal(rejectedDiagnosticKind('error', false, missing), undefined)
  assert.equal(rejectedDiagnosticKind('error', true, 'Repair SpireNet for other reasons'), undefined)
  assert.equal(rejectedDiagnosticKind('turn_transition', undefined, null), undefined)
  const initial: Sts2HeadlessAdvisorState = {
    status: 'idle', detail: 'Waiting for a complete live combat replay checkpoint.',
    replayEvents: 0, comparedFields: 0, liveStateMatch: null,
    gameVersion: null, gameCommit: null, updatedAt: 1, rngValidation: null,
    recommendation: null, alternatives: [], searchNodes: 0,
    rootActionsEvaluated: 0, rootActionsTotal: 0, searchDepth: 0, searchBudgetMs: 0,
    searchElapsedMs: 0, searchComplete: false, confidence: null
  }
  const idleUpdate = { status: 'idle' as const, detail: 'Waiting for combat.' }
  const idle = mergeHeadlessAdvisorState(initial, idleUpdate, 2)
  assert.notEqual(idle, initial)
  assert.equal(idle.updatedAt, 2)
  // The actual publication boundary uses reference equality. One minute of
  // unchanged idle reader polls would now trigger no further IPC sends.
  for (let time = 3; time < 243; time++) {
    assert.equal(mergeHeadlessAdvisorState(idle, idleUpdate, time), idle)
  }
  const preparingUpdate = { status: 'preparing' as const, detail: 'Reading combat replay…', replayEvents: 2 }
  const preparing = mergeHeadlessAdvisorState(idle, preparingUpdate, 243)
  assert.equal(preparing.updatedAt, 243)
  assert.equal(mergeHeadlessAdvisorState(preparing, preparingUpdate, 244), preparing)
  const rejectedUpdate = { status: 'rejected' as const, detail: 'Advice paused.', liveStateMatch: false }
  const rejected = mergeHeadlessAdvisorState(preparing, rejectedUpdate, 245)
  assert.notEqual(rejected, preparing)
  assert.equal(mergeHeadlessAdvisorState(rejected, rejectedUpdate, 246), rejected)
  const changedDetail = mergeHeadlessAdvisorState(rejected, { ...rejectedUpdate, detail: 'Different failure.' }, 247)
  assert.equal(changedDetail.updatedAt, 247)
  assert.equal(changedDetail.detail, 'Different failure.')

  const recommendation = { label: 'Strike', verb: 'play-card', cardId: 'STRIKE', targetId: 1, score: 12, sequence: [] }
  const recommended = mergeHeadlessAdvisorState(changedDetail, {
    status: 'recommended', detail: 'Verified.', recommendation, alternatives: [recommendation], confidence: 'policy'
  }, 248)
  assert.equal(recommended.recommendation?.cardId, 'STRIKE')
  assert.ok(multiplayer)
  const gated = mergeHeadlessAdvisorState(recommended, multiplayer)
  assert.equal(gated.recommendation, null)
  assert.deepEqual(gated.alternatives, [])
  // Equal but newly allocated recommendation payloads are not new revisions.
  assert.equal(mergeHeadlessAdvisorState(recommended, {
    status: 'recommended', recommendation: { ...recommendation }, alternatives: [{ ...recommendation }]
  }, 249), recommended)
  const changedRecommendation = mergeHeadlessAdvisorState(recommended, {
    recommendation: { ...recommendation, targetId: 2 }
  }, 250)
  assert.equal(changedRecommendation.updatedAt, 250)
  assert.equal(changedRecommendation.recommendation?.targetId, 2)
  const search = mergeHeadlessAdvisorState(changedRecommendation, { status: 'searching', detail: 'Checking alternatives.' }, 251)
  assert.equal(search.recommendation?.targetId, 2, 'existing recommendation survives searching as before')
  const cleared = mergeHeadlessAdvisorState(search, { status: 'preparing', detail: 'Updating turn…' }, 252)
  assert.equal(cleared.recommendation, null)
  assert.deepEqual(cleared.alternatives, [])
  assert.equal(cleared.confidence, null)
  assert.equal(cleared.updatedAt, 252)
  assert.equal(mergeHeadlessAdvisorState(cleared, { status: 'preparing', detail: 'Updating turn…' }, 253), cleared)
  const retry = mergeHeadlessAdvisorState(cleared, {
    status: 'rejected', diagnosticKind: 'replay-retrying', detail: 'Retrying replay event'
  }, 254)
  assert.equal(retry.diagnosticKind, 'replay-retrying')
  assert.equal(mergeHeadlessAdvisorState(retry, { status: 'rejected', diagnosticKind: 'replay-retrying', detail: 'Retrying replay event' }, 255), retry)
  assert.equal(mergeHeadlessAdvisorState(retry, { status: 'recommended', detail: 'Verified.' }, 255).diagnosticKind, undefined)
  const failure = mergeHeadlessAdvisorState(retry, {
    status: 'rejected', detail: 'Incomplete branch observation'
  }, 255)
  assert.equal(failure.diagnosticKind, undefined, 'a new rejected update cannot inherit an older diagnostic')
}
