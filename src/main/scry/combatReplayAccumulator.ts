import type { Sts2CombatReplayState } from '@shared/types';
import type { RawCombatReplay } from './readers';

const MAX_STORED_REPLAY_EVENTS = 20_000;

function emptyState(
  status: Sts2CombatReplayState['status'] = 'inactive',
  diag: string | null = null
): Sts2CombatReplayState {
  return {
    status,
    replayToken: null,
    version: null,
    gitCommit: null,
    modelIdHash: null,
    checkpointPresent: false,
    headerComplete: false,
    checkpointStartTime: null,
    checkpointActIndex: null,
    checkpointPlayerCount: null,
    checkpointHasPreFinishedRoom: null,
    runStartTime: null,
    choiceIds: null,
    nextActionId: null,
    nextChecksumId: null,
    nextHookId: null,
    rewardIds: null,
    eventCount: 0,
    events: [],
    eventsComplete: false,
    complete: false,
    checksumCount: 0,
    diag
  };
}

function signature(state: Sts2CombatReplayState): string {
  return [
    state.status,
    state.replayToken ?? '',
    state.version ?? '',
    state.gitCommit ?? '',
    state.modelIdHash ?? '',
    state.checkpointPresent ? '1' : '0',
    state.headerComplete ? '1' : '0',
    state.checkpointStartTime ?? '',
    state.checkpointActIndex ?? '',
    state.checkpointPlayerCount ?? '',
    state.checkpointHasPreFinishedRoom === null ? '' : state.checkpointHasPreFinishedRoom ? '1' : '0',
    state.runStartTime ?? '',
    state.choiceIds.join(','),
    state.nextActionId ?? '',
    state.nextChecksumId ?? '',
    state.nextHookId ?? '',
    state.rewardIds.join(','),
    state.eventCount,
    state.events.length,
    state.eventsComplete ? '1' : '0',
    state.complete ? '1' : '0',
    state.checksumCount,
    state.diag ?? ''
  ].join('|');
}

/**
 * Converts per-poll replay deltas into one ordered, immutable view.
 *
 * The reader only advances its cursor after a stable batch. This accumulator
 * independently checks token identity, expected start indexes and every
 * absolute event index before appending. It never silently skips a gap.
 */
export class CombatReplayAccumulator {
  private state = emptyState();

  get current(): Sts2CombatReplayState {
    return this.state;
  }

  reset(): { state: Sts2CombatReplayState; changed: boolean } {
    return this.commit(emptyState());
  }

  apply(delta: RawCombatReplay): { state: Sts2CombatReplayState; changed: boolean } {
    if (delta.status === 'inactive') return this.commit(emptyState());

    if (delta.status === 'unavailable') {
      return this.commit({
        ...this.state,
        status: 'unavailable',
        complete: false,
        diag: delta.diag ?? 'live combat replay is unavailable'
      });
    }

    const replayToken = delta.replayToken;
    if (!replayToken) {
      return this.commit({
        ...this.state,
        status: 'incomplete',
        complete: false,
        diag: 'recording replay has no stable object identity'
      });
    }

    const reset = delta.replayReset;
    let events = reset ? [] : this.state.events;

    if (!reset && this.state.replayToken !== replayToken) {
      return this.commit({
        ...this.state,
        status: 'incomplete',
        complete: false,
        diag: 'replay object changed without a reset marker'
      });
    }

    if (reset && delta.eventsFrom !== 0) {
      return this.commit({
        status: 'incomplete',
        replayToken,
        version: delta.version,
        gitCommit: delta.gitCommit,
        modelIdHash: delta.modelIdHash,
        checkpointPresent: delta.checkpointPresent,
        headerComplete: delta.headerComplete,
        checkpointStartTime: delta.checkpointStartTime,
        checkpointActIndex: delta.checkpointActIndex,
        checkpointPlayerCount: delta.checkpointPlayerCount,
        checkpointHasPreFinishedRoom: delta.checkpointHasPreFinishedRoom,
        runStartTime: delta.runStartTime,
        choiceIds: delta.choiceIds,
        nextActionId: delta.nextActionId,
        nextChecksumId: delta.nextChecksumId,
        nextHookId: delta.nextHookId,
        rewardIds: delta.rewardIds,
        eventCount: delta.eventCount,
        events: [],
        eventsComplete: false,
        complete: false,
        checksumCount: delta.checksumCount,
        diag: 'reset replay delta did not begin at event zero'
      });
    }

    const metadata = {
      replayToken,
      version: delta.version,
      gitCommit: delta.gitCommit,
      modelIdHash: delta.modelIdHash,
      checkpointPresent: delta.checkpointPresent,
      headerComplete: delta.headerComplete,
      checkpointStartTime: delta.checkpointStartTime,
      checkpointActIndex: delta.checkpointActIndex,
      checkpointPlayerCount: delta.checkpointPlayerCount,
      checkpointHasPreFinishedRoom: delta.checkpointHasPreFinishedRoom,
      runStartTime: delta.runStartTime,
      choiceIds: delta.choiceIds,
      nextActionId: delta.nextActionId,
      nextChecksumId: delta.nextChecksumId,
      nextHookId: delta.nextHookId,
      rewardIds: delta.rewardIds,
      eventCount: delta.eventCount,
      checksumCount: delta.checksumCount
    };

    if (!delta.deltaComplete) {
      return this.commit({
        ...metadata,
        status: 'incomplete',
        events,
        eventsComplete: false,
        complete: false,
        diag: delta.diag ?? 'replay event batch was not read consistently'
      });
    }

    if (delta.eventsFrom !== events.length) {
      return this.commit({
        ...metadata,
        status: 'incomplete',
        events,
        complete: false,
        diag: 'replay gap: expected event ' + events.length + ', received batch from ' + delta.eventsFrom
      });
    }

    if (delta.eventCount < events.length + delta.events.length) {
      return this.commit({
        ...metadata,
        status: 'incomplete',
        events,
        complete: false,
        diag: 'replay batch extends beyond the writer event count'
      });
    }

    for (let offset = 0; offset < delta.events.length; offset++) {
      const event = delta.events[offset]!;
      const expectedIndex = events.length + offset;
      if (event.index !== expectedIndex || !event.complete) {
        return this.commit({
          ...metadata,
          status: 'incomplete',
          events,
          complete: false,
          diag: 'replay event sequence invalid at ' + expectedIndex
        });
      }
    }

    if (events.length + delta.events.length > MAX_STORED_REPLAY_EVENTS) {
      return this.commit({
        ...metadata,
        status: 'overflow',
        events: [],
        complete: false,
        diag: 'combat replay exceeds ' + MAX_STORED_REPLAY_EVENTS + ' stored events'
      });
    }

    if (delta.events.length) events = [...events, ...delta.events];
    const eventsComplete = events.length === delta.eventCount;
    const complete = delta.headerComplete && eventsComplete;

    return this.commit({
      ...metadata,
      status: 'recording',
      events,
      eventsComplete,
      complete,
      diag: complete ? null : delta.headerComplete
        ? 'waiting for the remaining replay events'
        : 'replay header or checkpoint metadata is incomplete'
    });
  }

  private commit(next: Sts2CombatReplayState): { state: Sts2CombatReplayState; changed: boolean } {
    const changed = signature(next) !== signature(this.state);
    if (changed) this.state = next;
    return { state: this.state, changed };
  }
}
