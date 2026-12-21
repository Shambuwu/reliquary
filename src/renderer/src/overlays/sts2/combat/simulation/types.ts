import type { CombatState } from "../model";
import type { CombatEvent } from "./events";

export type SimulationStatus = "uncertain" | "unsupported";
export interface SimulationIssue { code: string; message: string }
export type SimulationCheck<T> =
  | { kind: "known"; value: T }
  | { kind: SimulationStatus; issues: readonly SimulationIssue[] };

/**
 * A failed transition deliberately has no state field. It cannot be passed to
 * another simulation step or mistaken for a deterministic search successor.
 */
export type SimulationResult =
  | { kind: "deterministic"; state: CombatState; events: readonly CombatEvent[] }
  | { kind: SimulationStatus; issues: readonly SimulationIssue[] };

export function knownCheck<T>(value: T): SimulationCheck<T> {
  return { kind: "known", value };
}

export function uncertainCheck<T>(code: string, message: string): SimulationCheck<T> {
  return { kind: "uncertain", issues: [{ code, message }] };
}

export function unsupportedCheck<T>(code: string, message: string): SimulationCheck<T> {
  return { kind: "unsupported", issues: [{ code, message }] };
}

export function uncertainResult(issues: readonly SimulationIssue[]): SimulationResult {
  return { kind: "uncertain", issues };
}

export function unsupportedResult(issues: readonly SimulationIssue[]): SimulationResult {
  return { kind: "unsupported", issues };
}