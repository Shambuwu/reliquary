import type { Sts2CombatReplayState } from '@shared/types';
import type { RawCombatReplay } from './readers';

const MAX_STORED_REPLAY_EVENTS = 20_000;

/** Weak ownership proof and append provenance, without retaining a chain
 * of old replay arrays (which would grow quadratically across a long fight). */
export interface ImmutableReplayPrefix {
  readonly previous: WeakRef<Sts2CombatReplayState['events']> | null;
  readonly previousLength: number;
}
const immutablePrefixes = new WeakMap<Sts2CombatReplayState['events'], ImmutableReplayPrefix>();

export function immutableReplayPrefix(events: Sts2CombatReplayState['events']): ImmutableReplayPrefix | undefined {
  return immutablePrefixes.get(events);
}

export function isImmutableReplayPrefix(events: Sts2CombatReplayState['events']): boolean {
  return immutablePrefixes.has(events);
}

/** Walk only newly accepted events, including children of shallow-frozen
 * inputs. Existing prefixes were already frozen and are never edited. */
function freezeEvent(value: unknown, seen = new WeakSet<object>()): void {
  if (typeof value !== 'object' || value === null || seen.has(value)) return;
  seen.add(value);
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const child of Object.values(value)) freezeEvent(child, seen);
}

function markPrefix(events: Sts2CombatReplayState['events'], previous?: Sts2CombatReplayState['events']): void {
  if (immutablePrefixes.has(events)) return;
  Object.freeze(events);
  const knownParent = previous && immutablePrefixes.has(previous) && previous.length < events.length ? previous : null;
  immutablePrefixes.set(events, Object.freeze({
    previous: knownParent ? new WeakRef(knownParent) : null,
    previousLength: knownParent?.length ?? 0
  }));
}

function emptyState(
  status: Sts2CombatReplayState['status'] = 'inactive',
  diag: string | null = null
): Sts2CombatReplayState {
  const events: Sts2CombatReplayState['events'] = [];
  markPrefix(events);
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
    events,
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
    state.choiceIds?.join(',') ?? '',
    state.nextActionId ?? '',
    state.nextChecksumId ?? '',
    state.nextHookId ?? '',
    state.rewardIds?.join(',') ?? '',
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
 * absolute event index before appending. Header completeness and event
 * completeness are separate invariants; both are required for overall readiness.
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

    if (reset && delta.eventsFrom !== 0) {
      return this.commit({
        ...metadata,
        status: 'incomplete',
        events: [],
        eventsComplete: false,
        complete: false,
        diag: 'reset replay delta did not begin at event zero'
      });
    }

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
        eventsComplete: false,
        complete: false,
        diag: 'replay gap: expected event ' + events.length + ', received batch from ' + delta.eventsFrom
      });
    }

    if (delta.eventCount < events.length + delta.events.length) {
      return this.commit({
        ...metadata,
        status: 'incomplete',
        events,
        eventsComplete: false,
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
          eventsComplete: false,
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
        eventsComplete: false,
        complete: false,
        diag: 'combat replay exceeds ' + MAX_STORED_REPLAY_EVENTS + ' stored events'
      });
    }

    if (delta.events.length) {
      // The raw reader supplies new event objects and their nested choice
      // lists. No consumer may edit an already-verified prefix in place.
      for (const event of delta.events) freezeEvent(event);
      const previous = events;
      events = [...previous, ...delta.events];
      // Only a validated append (never a reset/replacement) gets parent proof.
      markPrefix(events, reset ? undefined : previous);
    }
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
    // The writer can be reread from event zero after a reader restart/fence
    // failure. A replacement prefix can have the same token, counts and
    // metadata yet different action/selection payloads. Normal unchanged
    // incremental polls share the immutable events array, so inspect content
    // only when the metadata is equal and the array has been replaced.
    const changed = signature(next) !== signature(this.state) || (
      next.events !== this.state.events &&
      JSON.stringify(next.events) !== JSON.stringify(this.state.events)
    );
    if (changed) {
      markPrefix(next.events);
      this.state = next;
    }
    return { state: this.state, changed };
  }
}
