# Combat preview coverage (0.10.92)

Base: PR6 `2274773f65505c9e28679c2dce9137fc3db7697d`.

The production path in `src/main/index.ts` ranks the current legal actions using
SpireNet checkpoint probabilities, then calls `PolicyTurn.planTurn`. It does not
call `CombatSearchPlanner.searchCombatWithSpireNet`. The primary preview permits
up to 24 steps; alternative rows permit three. EndTurn is appended/planned but is
not executed by this preview loop. The model's opening probability is not a
comparison of equal-horizon branch outcomes.

Previously the primary callback retained its stop note, but alternative callbacks
discarded both note and completion. The renderer displayed only the first three
steps of every row, hiding even the length of longer primary plans. A truncated
alternative, a failed continuation and a planned EndTurn consequently lacked
visible coverage distinctions.

Each row now retains its own preview note/completion. The production renderer
shows the reason, explicitly identifies planned (unsimulated) EndTurn, reports
when only 3 of N steps are shown, and states that outcomes are not compared.
An opening without preview metadata is explicitly marked as such. Completion
continues to mean completion of a plan, not evaluated combat success. Rankings,
probabilities, recurrent histories, cache identities and planning budgets are
unchanged.

`npm run spirenet:selfcheck` includes `policy-preview-selfcheck.mjs`. This bundles
the real planTurn, callback payload helper and RecommendedSequence renderer.
Controlled host/policy fixtures reproduce a five-step primary (four host calls),
a three-step alternative (two calls) and EndTurn (zero calls), plus unavailable
continuations and stale results. It verifies rendered coverage labels and repeats
the alternative three times to check deterministic output/call counts. Existing
turn/replay/cache regressions remain in the suite. These fixtures verify behavior
and diagnostics, not game strategy. No wall-time performance claim is made.

For an actual search-quality change, capture a version-pinned checkpoint and
ordered replay including RNG/action/choice history, a verified live root and legal
action fingerprints, and host successors for both EndTurn and at least one card
line through enemy resolution and the same next-player decision boundary. Include
terminal victory/death, draw/RNG divergence, energy/potions, forced selections and
recurrent policy histories. Compare outcomes only at that common boundary and
measure real host/inference latency. No such game-backed branch fixture or live
Windows/Scry/SpireHost session was available in this task. No adaptive search,
calibration, horizon normalization or new strategic weights are introduced here.

## Distinct current card cost and potion slots (0.10.113)

SpireNet v2.2 [CombatHandler](https://github.com/YuuLuo/spirenet/blob/v2.2/host/SpireHost.Driver.Combat/CombatHandler.cs)
and [CardSelection](https://github.com/YuuLuo/spirenet/blob/v2.2/host/SpireHost.Driver.Combat/CardSelection.cs)
use contextual action references. A card source index is not universally a
hand position. The host resolves a PotionSlot through the actual ordered
inventory and uses its index for identity; only that exact kind is shown as a
one-based slot label.

The pinned [CardEnergyCost source](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Cards/CardEnergyCost.cs)
defines GetResolved as current cost including modifiers for non-X cards;
for X it means captured X, not the next energy spend. The decision snapshot
therefore exposes this value only for a non-X PlayCard action, and the UI
preserves the separate X flag or unknown if the value or flag is malformed
or omitted. No canonical cost is substituted for current cost.

Production ranking fixtures reproduce two equally discounted copies grouping
together while a same-name full-cost copy survives as a distinct alternative.
Identical potions in distinct valid slots survive as well. The policy order
and existing three-line limit are unchanged; equal-cost copies with other
mutable differences can still group. No visual hand anchors are inferred.
Windows CI validates the host patch output and fixtures; actual native
card/potion placement remains unverified. Repair SpireNet for this host patch.
