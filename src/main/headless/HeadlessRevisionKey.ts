import { createHash, type Hash } from 'node:crypto'
import type { Sts2CombatReplayState } from '@shared/types'
import type { RawSnapshot } from '../scry/readerProtocol'
import { immutableReplayPrefix } from '../scry/combatReplayAccumulator'
import type { LiveRunSaveResult } from '../scry/currentRunSaveReader'
import { buildHeadlessLiveState } from './LiveCombatState'

export interface HeadlessRevisionCheckpoint {
  replay: Sts2CombatReplayState
  save: LiveRunSaveResult | null
}

function digest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** Serialize the newly appended whole JSON events in bounded chunks.
 * Cold/reset prefixes use one full serialization; ordinary appends avoid it. */
function extendPrefix(hash: Hash, events: Sts2CombatReplayState['events'], from: number): void {
  let chunk = ''
  for (let index = from; index < events.length; index++) {
    chunk += (index === 0 ? '' : ',') + (JSON.stringify(events[index]) ?? 'null')
    if (chunk.length >= 64 * 1024) {
      hash.update(chunk, 'utf8')
      chunk = ''
    }
  }
  if (chunk.length) hash.update(chunk, 'utf8')
}

/**
 * Local revision identity for invalidating an attempt, not a simulator proof.
 *
 * The accumulator publishes immutable replay arrays; ordinary snapshots reuse
 * that exact array, and appending/resetting creates a new one. A digest state
 * of the exact JSON prefix can be copied and extended on a proven append.
 * A reset/replacement or collected predecessor is fully hashed instead.
 * An array without accumulator-owned proof still gets a full digest each call.
 * Weak keys and a weak predecessor reference do not retain discarded prefixes. The live state and header
 * remain checked at every call and no native/host verification gate is relaxed.
 */
export class HeadlessRevisionKey {
  private eventDigests = new WeakMap<Sts2CombatReplayState['events'], { prefix: Hash; hash: string }>()
  private saveDigests = new WeakMap<LiveRunSaveResult, { json: string; hash: string }>()

  private eventsDigest(events: Sts2CombatReplayState['events']): string {
    const cached = this.eventDigests.get(events)
    if (cached !== undefined) return cached.hash
    const proof = immutableReplayPrefix(events)
    if (!proof) return digest(JSON.stringify(events))

    const parent = proof.previous?.deref()
    const prior = parent && this.eventDigests.get(parent)
    let prefix: Hash
    if (prior && parent && parent.length === proof.previousLength && proof.previousLength < events.length) {
      // The accumulator proves this is an append of the exact old immutable
      // array. Copy the hash state before the final "]"; include commas and
      // the new event JSON exactly as the full array serialization would.
      prefix = prior.prefix.copy()
      extendPrefix(prefix, events, proof.previousLength)
    } else {
      const serialized = Buffer.from(JSON.stringify(events), 'utf8')
      // Remove only the final ASCII array delimiter. Keeping the hash before
      // that delimiter makes later appends equivalent to full serialization.
      prefix = createHash('sha256').update(serialized.subarray(0, -1))
    }
    const hash = prefix.copy().update(']').digest('hex')
    this.eventDigests.set(events, { prefix, hash })
    return hash
  }

  private saveDigest(save: LiveRunSaveResult): string | null {
    if (save.saveJson === null) return null
    const previous = this.saveDigests.get(save)
    // The string itself is immutable, even if a future save wrapper is reused.
    if (previous?.json === save.saveJson) return previous.hash
    const hash = digest(JSON.stringify(save.saveJson))
    this.saveDigests.set(save, { json: save.saveJson, hash })
    return hash
  }

  key(checkpoint: HeadlessRevisionCheckpoint | null, raw: RawSnapshot | null): string | null {
    if (!checkpoint || !raw) return null

    const { replay, save } = checkpoint
    const rawReplay = raw.combatReplay
    const liveState = buildHeadlessLiveState(raw)
    const signature = JSON.stringify({
      replayToken: replay.replayToken,
      replayVersion: replay.version,
      replayCommit: replay.gitCommit,
      replayModelIdHash: replay.modelIdHash,
      replayEventCount: replay.eventCount,
      replayEventsDigest: this.eventsDigest(replay.events),
      // A prefix can become unverified without its token/count or payload
      // changing. These are the readiness/checkpoint fields checked before
      // an attempt starts, so a change must invalidate a pending result too.
      replayStatus: replay.status,
      replayComplete: replay.complete,
      replayEventsComplete: replay.eventsComplete,
      replayHeaderComplete: replay.headerComplete,
      checkpointPresent: replay.checkpointPresent,
      checkpointStartTime: replay.checkpointStartTime,
      checkpointActIndex: replay.checkpointActIndex,
      checkpointPlayerCount: replay.checkpointPlayerCount,
      checkpointHasPreFinishedRoom: replay.checkpointHasPreFinishedRoom,
      runStartTime: replay.runStartTime,
      replayHeader: {
        nextActionId: replay.nextActionId,
        nextChecksumId: replay.nextChecksumId,
        nextHookId: replay.nextHookId,
        choiceIds: replay.choiceIds,
        rewardIds: replay.rewardIds
      },
      rawReplay: rawReplay ? {
        replayToken: rawReplay.replayToken,
        eventCount: rawReplay.eventCount,
        deltaComplete: rawReplay.deltaComplete,
        status: rawReplay.status,
        headerComplete: rawReplay.headerComplete
      } : null,
      // Save identity is part of the actual restore request, not just its
      // timestamp. A different or no-longer-matched save cannot reuse advice.
      save: save ? {
        status: save.status,
        startTime: save.startTime,
        actIndex: save.actIndex,
        playerCount: save.playerCount,
        hasPreFinishedRoom: save.hasPreFinishedRoom,
        saveDigest: this.saveDigest(save)
      } : null,
      rawIdentity: raw.nGame ? {
        character: raw.nGame.characterId,
        runStartTime: raw.nGame.runStartTime,
        actIndex: raw.nGame.currentActIndex,
        playerCount: raw.nGame.playerCount
      } : null,
      liveState: liveState.ok ? liveState.state : { invalid: liveState.reason }
    })
    return replay.replayToken + ':' + replay.eventCount + ':' + digest(signature)
  }
}
