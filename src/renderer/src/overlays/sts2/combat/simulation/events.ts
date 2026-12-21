export type CombatEvent =
  | { type: "card-played"; cardId: string; instanceId: string }
  | { type: "damage-dealt"; targetId: string; amount: number; hit: number }
  | { type: "block-gained"; amount: number }
  | { type: "power-applied"; targetId: string; powerId: string; amount: number }
  | { type: "enemy-killed"; enemyId: string }
  | { type: "turn-ended"; side: "player" | "enemy" };

export type CombatEventType = CombatEvent["type"];
export type EventOfType<T extends CombatEventType> = Extract<CombatEvent, { type: T }>;

export interface EventQueueResult {
  kind: "complete" | "unsupported";
  events: readonly CombatEvent[];
  issue?: { code: string; message: string };
}

type EventHandler<T extends CombatEventType> = (
  event: EventOfType<T>,
  emit: (event: CombatEvent) => void
) => void;

interface RegisteredHandler {
  type: CombatEventType;
  priority: number;
  sequence: number;
  run: (event: CombatEvent, emit: (event: CombatEvent) => void) => void;
}

/**
 * Small FIFO event queue for deterministic simulation events.
 *
 * Handlers for one event run by descending priority and then registration
 * order. Any events emitted by a handler are appended to the queue and are
 * processed only after every handler for the current event has run.
 */
export class CombatEventQueue {
  private readonly queue: CombatEvent[] = [];
  private readonly handlers: RegisteredHandler[] = [];
  private nextSequence = 0;

  constructor(private readonly maxEvents = 128) {
    if (!Number.isInteger(maxEvents) || maxEvents < 1) {
      throw new Error("maxEvents must be a positive integer.");
    }
  }

  on<T extends CombatEventType>(
    type: T,
    handler: EventHandler<T>,
    priority = 0
  ): () => void {
    const registered: RegisteredHandler = {
      type,
      priority,
      sequence: this.nextSequence++,
      run: (event, emit) => handler(event as EventOfType<T>, emit)
    };
    this.handlers.push(registered);
    return () => {
      const index = this.handlers.indexOf(registered);
      if (index >= 0) this.handlers.splice(index, 1);
    };
  }

  emit(event: CombatEvent): void {
    this.queue.push(event);
  }

  flush(): EventQueueResult {
    const delivered: CombatEvent[] = [];
    while (this.queue.length > 0) {
      if (delivered.length >= this.maxEvents) {
        this.queue.length = 0;
        return {
          kind: "unsupported",
          events: delivered,
          issue: {
            code: "event-budget-exceeded",
            message: "Event dispatch exceeded its finite event budget."
          }
        };
      }

      const event = this.queue.shift()!;
      delivered.push(event);
      const handlers = this.handlers
        .filter((handler) => handler.type === event.type)
        .sort((a, b) => b.priority - a.priority || a.sequence - b.sequence);
      for (const handler of handlers) {
        handler.run(event, (next) => this.emit(next));
      }
    }
    return { kind: "complete", events: delivered };
  }
}
