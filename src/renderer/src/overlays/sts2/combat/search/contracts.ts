/**
 * Minimal algorithm-independent search contracts.
 *
 * A problem supplies legal actions, state transitions, and an evaluation
 * function. An algorithm decides how to traverse the problem and can be
 * replaced without changing the combat simulator.
 */

export interface WeightedOutcome<State> {
  state: State;
  /** Probability for this outcome. The outcome set should sum to 1. */
  probability: number;
}

export interface TransitionIssue {
  code: string;
  message: string;
}

/** Failed transitions have no successor state and cannot feed later search steps. */
export type StateTransition<State> =
  | { kind: "deterministic"; state: State }
  | { kind: "stochastic"; outcomes: readonly WeightedOutcome<State>[] }
  | { kind: "uncertain"; issues: readonly TransitionIssue[] }
  | { kind: "unsupported"; issues: readonly TransitionIssue[] };

export interface SearchProblem<State, Action> {
  actions(state: State): readonly Action[];
  transition(state: State, action: Action): StateTransition<State>;
  evaluate(state: State): number;
}

export interface SearchResult<Action> {
  actions: readonly Action[];
  value: number;
}

export interface SearchStrategy<State, Action> {
  search(problem: SearchProblem<State, Action>, initialState: State): SearchResult<Action>;
}
