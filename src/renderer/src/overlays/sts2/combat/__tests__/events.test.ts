import assert from "node:assert/strict";
import { CombatEventQueue } from "../simulation/events";

export function runEventTests(): void {
  const queue = new CombatEventQueue(8);
  const order: string[] = [];
  queue.on("damage-dealt", (_event, emit) => {
    order.push("priority-10");
    emit({ type: "enemy-killed", enemyId: "enemy-1" });
  }, 10);
  queue.on("damage-dealt", () => order.push("priority-0"), 0);
  queue.on("enemy-killed", () => order.push("secondary-event"));
  queue.emit({ type: "damage-dealt", targetId: "enemy-1", amount: 6, hit: 1 });
  const result = queue.flush();
  assert.equal(result.kind, "complete");
  assert.deepEqual(order, ["priority-10", "priority-0", "secondary-event"]);
  assert.deepEqual(result.events.map((event) => event.type), ["damage-dealt", "enemy-killed"]);

  const loop = new CombatEventQueue(3);
  loop.on("block-gained", (event, emit) => emit(event));
  loop.emit({ type: "block-gained", amount: 1 });
  const bounded = loop.flush();
  assert.equal(bounded.kind, "unsupported");
  assert.equal(bounded.issue?.code, "event-budget-exceeded");
  assert.equal(bounded.events.length, 3);
}
