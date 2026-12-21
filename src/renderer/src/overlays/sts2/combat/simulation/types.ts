import type { CombatState } from "../model";

export type SimulationStatus = "uncertain" | "unsupported";

export interface SimulationIssue {
  code: string;
  message: string;
}

export type SimulationCheck<T> =
  | { kind: "known"; value: T }
  | { kind: SimulationStatus; issues: readonly SimulationIssue[] };

/**
 * Failure variants intentionally have no successor state. diagnosticState is
 * an inspection aid only and must never be passed to another search transition.
 */
export type SimulationResult =
  | { kind: "deterministic"; state: CombatState }
  | {
      kind: SimulationStatus;
      issues: readonly SimulationIssue[];
      diagnosticState?: CombatState;
    };

export function knownCheck<T>(value: T): SimulationCheck<T> {
  return { kind: "known", value };
}

export function uncertainCheck<T>(code: string, message: string): SimulationCheck<T> {
  return { kind: "uncertain", issues: [{ code, message }] };
}

export function unsupportedCheck<T>(code: string, message: string): SimulationCheck<T> {
  return { kind: "unsupported", issues: [{ code, message }] };
}

export function uncertainResult(
  issues: readonly SimulationIssue[],
  diagnosticState?: CombatState
): SimulationResult {
  return diagnosticState
    ? { kind: "uncertain", issues, diagnosticState }
    : { kind: "uncertain", issues };
}

export function unsupportedResult(
  issues: readonly SimulationIssue[],
  diagnosticState?: CombatState
): SimulationResult {
  return diagnosticState
    ? { kind: "unsupported", issues, diagnosticState }
    : { kind: "unsupported", issues };
}
