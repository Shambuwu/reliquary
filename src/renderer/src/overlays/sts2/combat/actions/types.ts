export interface PlayCardAction {
  kind: "play-card";
  cardInstanceId: string;
  cardId: string;
  /** Null for self-targeted cards. */
  targetId: string | null;
}

export interface EndTurnAction {
  kind: "end-turn";
}

export type CombatAction = PlayCardAction | EndTurnAction;

export interface ActionIssue {
  code: string;
  message: string;
}

export type ActionGeneration =
  | { kind: "complete"; actions: readonly CombatAction[]; issues: readonly [] }
  | {
      kind: "uncertain" | "unsupported";
      actions: readonly CombatAction[];
      issues: readonly ActionIssue[];
    };
