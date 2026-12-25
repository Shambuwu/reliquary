# Local card-cost parity (0.10.94)

Base PR8: `0a3ae4ea76b5eea496418a03ad8053900fe98ccd`.

Reported live rejection: `piles.draw[16].current_cost: expected 0, host 2`,
then `piles.hand[5].current_cost: expected 0, host 2`. The second screenshot
shows a green zero-cost Rocket Punch in the corresponding visible position.
The screenshots do not prove the underlying slot identity or replay contents.
No private logs or screenshots are included in this change.

## Confirmed contract defect

Scry's `CardEnergyCost.getCurrentCost()` applies ordered local cost modifiers.
Both `ShadowLiveStateMatcher.CompareCards` and `ShadowDecisionSnapshot.Cards`
used `GetWithModifiers(CostModifiers.None)`, which deliberately skips them.
For a base-2 card with two local -1 discounts (or a local absolute zero), the
reader reports 0 while the old matcher reads 2 even if the host has correctly
replayed the modifiers.
This is a cost-definition disagreement, not proof that replay lost the effect.

Pinned source references:

- [RocketPunch, exact v0.115](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Cards/RocketPunch.cs): after generation of a Status owned by the same player, calls `EnergyCost.AddUntilPlayed(-1)`; base cost 2. Unlike the older source initially cited, the current game gives a relative discount for each generated Status. The modifiers persist through End Turn and expire when played.
- [CardEnergyCost](https://github.com/hongyipan152/STS2SourceCode/blob/d3db818409984371aa5582b94c55877ee2f72e3e/src/Core/Entities/Cards/CardEnergyCost.cs): local setters append modifiers with lifetime flags; `None` skips them, `Local` applies them, `Global` invokes hooks; X and negative base sentinels bypass modifiers. Upgrades/custom base alter `_base`; `Canonical` is separate.
- [LocalCostModifier](https://github.com/hongyipan152/STS2SourceCode/blob/d3db818409984371aa5582b94c55877ee2f72e3e/src/Core/Entities/Cards/LocalCostModifier.cs): absolute/relative and reduce-only behavior.
- [Independent CardEnergyCost source](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Cards/CardEnergyCost.cs) confirms the same modifier flag behavior.

These mirrors document semantics; they are not the user's exact game assembly.
The host still uses its pinned installed assembly and the existing replay/state
verification. Entomancer-specific behavior is not hard-coded.

## Change and safeguards

Matcher and decision snapshot now use `Math.Max(0, GetWithModifiers(Local))`.
The reader also follows the game contract's X/negative sentinel bypass and
rejects missing, unknown-type or concurrently mutated local modifier entries.
Global hook costs are not introduced into this local-cost parity field; actual
legal actions/energy spending remain the game's responsibility. Canonical cost,
upgrades, enchantment/affliction data and ordered pile matching remain intact.
No cost is replaced by the host's value and no mismatch is ignored. If replay
really lacks the local discount, the comparison still rejects 0 versus 2.

## Verification and limits

Native get()-only fixtures exercise real `toCardData` → `readPileState` →
`buildHeadlessLiveState` → JSON. Fifteen cases cover successive Rocket Punch discounts, observed End Turn persistence and cleared modifiers, plain/temporary,
custom/upgraded base, absolute/relative order, reduce-only, negative clamp, X
and unplayable sentinel costs, while retaining enchantment/tainted data.
Ordered duplicate-ID fixtures exercise draw[16] and hand[5] with two relative discounts. Incomplete modifier
fixtures stay fail-closed.

The reader self-check also compiles the unchanged production C# CompareCards,
its primitive comparison helpers and Cards serializer against a minimal
source-grounded game-cost stub, using those reader-produced JSON fixtures.
It asserts matching costs, wrong/missing expected costs, and rejection when the
host discount is absent. This is a contract test, not a game-backed replay.
The .NET check is required on Windows CI; it is explicitly skipped on local
Linux when no dotnet SDK is installed. Existing PowerShell patch checks require
Local in the generated matcher/snapshot, while catalog export remains None.

Full live Windows/Scry/game-backed host replay remains to be verified. The
unrelated rest-site Options reader errors are not addressed here.

## Bal's next live test

1. Install the 0.10.94 draft build after Windows CI succeeds.
2. Open **SpireNet → Repair SpireNet** and wait until setup completes. This
   recompiles the locally managed host using the new patches. Updating the
   Reliquary app alone does not replace an already-installed local host.
3. In a supported game profile, test the next Rocket Punch/status-generation
   situation. Capture the card's green cost and Advisor verification status.
4. If rejection persists after repair, keep fail-closed behavior. Send the
   exact pile/index/field mismatch, game profile, visible card identity and
   whether repair completed. The specific combat may still expose a separate
   replay or ordering issue; do not claim the screenshot's run has been replayed
   successfully by this patch.
