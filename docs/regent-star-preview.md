# Regent combat star balance
The Combat Advisor originally presented energy, HP and hand size but omitted
the Regent's second resource even though Scry already reads the live
`PlayerCombatState._stars` backing field, and the SpireNet host already
serializes and compares the player's star balance.

The state strip now shows the current observed star balance only for the
actual Regent character ID (including its existing model resolver alias).
Missing, invalid or unreadable values display a dash, never zero. Other
classes and the limited demo remain unchanged.

Policy preview steps carry the engine's star balances from the decision
snapshot immediately before an action and the verified next decision in
the same turn after it. Opening-only, failed, stale, terminal and unsimulated
End Turn actions do not invent after values. Both primary and alternative
preview cards can show a before-to-after star indicator and its hover detail.
The renderer requires a verified recommendation and a root star balance
matching the latest live reading; each line is checked independently. The
existing replay/state revision and branch freshness checks still apply.

These are observed resource balances for the simulated action prefix,
including effects that generated or spent stars. They are **not** per-card
costs, an assertion that individual star costs are matched, a parsed
description, or an evaluated combat/turn outcome. This change does not
modify native reads, the host matcher, replay mechanics, or policy rankings.

`node scripts/policy-preview-selfcheck.mjs` (included in the existing
SpireNet self-check) exercises the real planner and server-rendered
Combat Advisor/sequence components. Cases cover gain/spend/unchanged stars,
genuine zero, missing/invalid data, stale root and alternative previews,
other characters, and unsimulated/terminal actions. Existing energy and
policy-preview behavior are regression-tested. This is not a live Windows
game test; actual native game behavior and viewport appearance still need
verification.
