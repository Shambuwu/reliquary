import { createHash } from 'node:crypto'
import type { RawCombatReplay } from '../scry/readers'
import { isCanonicalUInt64 } from './exactCheckpointId'
import { parseCheckpointJson } from './parseCheckpointJson'

function requireProof(value: unknown): asserts value {
  if (!value) throw new Error('Two-seat checkpoint rejected')
}

// Internal only. This contains the original save, never put it into diagnostics.
// The checkpoint roster comes from the MCR, independently of the save candidate.
type CheckpointHeader = Pick<RawCombatReplay, 'status' | 'headerComplete' | 'checkpointPresent' |
  'version' | 'gitCommit' | 'modelIdHash' | 'runStartTime' | 'checkpointStartTime' |
  'checkpointActIndex' | 'checkpointPlayerCount' | 'checkpointHasPreFinishedRoom' |
  'nextActionId' | 'nextHookId' | 'nextChecksumId' | 'choiceIds' | 'rewardIds'>
export function twoSeatCheckpoint(json: string, replay: CheckpointHeader,
  roster: readonly string[], local: string, hostModelHash: number) {
  const uint = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff
  requireProof(replay.status === 'recording' && replay.headerComplete && replay.checkpointPresent &&
    replay.version === 'v0.115.0' && replay.gitCommit === '5b7e59a8' &&
    Number.isSafeInteger(hostModelHash) && replay.modelIdHash === hostModelHash &&
    replay.checkpointPlayerCount === roster.length && replay.checkpointHasPreFinishedRoom === false &&
    replay.runStartTime === replay.checkpointStartTime && Number.isSafeInteger(replay.runStartTime) &&
    replay.runStartTime! > 0 && uint(replay.checkpointActIndex))
  requireProof(roster.length >= 2 && roster.length <= 4 && new Set(roster).size === roster.length &&
    Array.from(roster).every(x => isCanonicalUInt64(x)) && roster.includes(local))
  const {nextActionId, nextHookId, nextChecksumId, choiceIds, rewardIds} = replay
  requireProof(uint(nextActionId) && uint(nextHookId) && uint(nextChecksumId) &&
    Array.isArray(choiceIds) && choiceIds.length <= roster.length && Array.from(choiceIds).every(uint) &&
    Array.isArray(rewardIds) && rewardIds.length === roster.length &&
    Array.from(rewardIds).every(x => uint(x) && x <= 0x7fffffff))
  // Preserve exact numeric source tokens without depending on the host's JS
  // engine supporting the new JSON.parse reviver context argument.
  let save
  try { save = parseCheckpointJson(json) }
  catch { throw new Error('Malformed two-seat checkpoint') }
  const word = (x: unknown) => isCanonicalUInt64(x)
  const rng = (x: any) => x?.rngs && typeof x.rngs === 'object' && !Array.isArray(x.rngs) &&
    Object.keys(x.rngs).length > 0 && Object.values(x.rngs).every((state: any) => {
      const words = [state?.s0, state?.s1, state?.s2, state?.s3]
      return uint(state?.counter) && state.counter <= 0x7fffffff &&
        words.every(word) && words.some(x => x !== '0')
    })
  requireProof(save?.start_time === replay.runStartTime && save.current_act_index === replay.checkpointActIndex &&
    save.pre_finished_room == null && typeof save.rng?.seed === 'string' && save.rng.seed.length &&
    rng(save.rng) && Array.isArray(save.players) && save.players.length === roster.length &&
    roster.every((x,i) => save.players[i]?.net_id === x && word(save.players[i]?.rng?.seed) && rng(save.players[i]?.rng)))
  return { json, sha256:createHash('sha256').update(json).digest('hex'),
    local, localSeat:roster.indexOf(local), roster:[...roster], start:save.start_time, act:save.current_act_index,
    version:replay.version, commit:replay.gitCommit, modelHash:hostModelHash,
    header:{nextActionId, nextChecksumId, nextHookId, choiceIds:[...choiceIds], rewardIds:[...rewardIds]} }
}
