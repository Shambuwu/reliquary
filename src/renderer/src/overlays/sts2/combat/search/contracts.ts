/**
 * Minimal algorithm-independent search contracts.
 *
 * A problem supplies a complete legal-action set, state transitions, and an
 * evaluation function. Search algorithms must not expand an incomplete set or
 * a transition that ended as uncertain/unsupported.
 */
export interface WeightedOutcome<State> {
  state: State;
  /** Probability for this outcome. The outcome set should sum to 1. */
  probability: number;
}

export interface TransitionIssue { code: string; message: string }

export type SearchActionSet<Action> =
  | { kind: "complete"; actions: readonly Action[]; issues: readonly [] }
  | { kind: "uncertain" | "unsupported"; actions: readonly Action[]; issues: readonly TransitionIssue[] };

/** Failed transitions have no successor state and cannot feed later search steps. */
export type StateTransition<State> =
  | { kind: "deterministic"; state: State }
  | { kind: "stochastic"; outcomes: readonly WeightedOutcome<State>[] }
  | { kind: "uncertain"; issues: readonly TransitionIssue[] }
  | { kind: "unsupported"; issues: readonly TransitionIssue[] };

export function canEnumerateActions<Action>(set: SearchActionSet<Action>): set is Extract<SearchActionSet<Action>, { kind: "complete" }> {
  return set.kind === "complete";
}

export function isSearchableTransition<State>(
  transition: StateTransition<State>
): transition is Extract<StateTransition<State>, { kind: "deterministic" | "stochastic" }> {
  return transition.kind === "deterministic" || transition.kind === "stochastic";
}

/** Adapts simulator results without ever manufacturing a state on failure. */
export function asSearchTransition<State>(
  result:
    | { kind: "deterministic"; state: State }
    | { kind: "uncertain"; issues: readonly TransitionIssue[] }
    | { kind: "unsupported"; issues: readonly TransitionIssue[] }
): StateTransition<State> {
  if (result.kind === "deterministic") return { kind: "deterministic", state: result.state };
  return result.kind === "uncertain"
    ? { kind: "uncertain", issues: result.issues }
    : { kind: "unsupported", issues: result.issues };
}

export interface SearchProblem<State, Action> {
  actions(state: State): SearchActionSet<Action>;
  transition(state: State, action: Action): StateTransition<State>;
  evaluate(state: State): number;
}

export interface SearchResult<Action> { actions: readonly Action[]; value: number }
export interface SearchStrategy<State, Action> {
  search(problem: SearchProblem<State, Action>, initialState: State): SearchResult<Action>;
}