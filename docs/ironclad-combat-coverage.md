# Ironclad Combat Advisor compatibility — v0.115.0 source audit

The exact [Ironclad pool](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/CardPools/IroncladCardPool.cs)
contains 90 cards, with [eight class relics](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/RelicPools/IroncladRelicPool.cs).
The host uses the actual game engine to generate legal actions and replay combat.
The existing ordered inventory matcher compares relic ID, status, stack count,
wax and melted fields, but these do not independently establish whether some
future hooks will trigger.

## New observed-state fields

| Relic | Exact v0.115 source flag | Why compare it |
| --- | --- | --- |
| [Demon Tongue](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Relics/DemonTongue.cs) | `_triggeredThisTurn` | Heals the first unblocked HP loss on its owner's turn; resets at owner side start. HP alone cannot identify whether the heal was used. |
| [Ruined Helmet](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Relics/RuinedHelmet.cs) | `_usedThisCombat` | Doubles the first positive Strength received; resets after combat. Current Strength alone does not establish whether the next gain is doubled. |
| [Red Skull](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Relics/RedSkull.cs) | `_strengthApplied` | Controls application/removal on the half-HP threshold. Status and HP describe the threshold, not the actual flag. |

Read only the specific relic ID's exact private bool via native `get()`, sample
it twice to reject obvious torn reads, preserve actual false, and omit missing,
malformed or unreadable optional observations. Do not infer the flag from health,
Strength, status, tooltip or card art. The final host matcher compares the exact
known flags and fails closed on identity/type/mismatch. Include the actual host's
known values in its decision snapshot/state signature to distinguish states with
identical visible HP and relic status. All previously required state comparisons
remain unchanged. Other characters who acquire one of these relics also benefit;
no assumptions about their class or unsupported game versions are introduced.

Native `get()` fixtures execute actual inventory reader and projection; compiled
host fixtures execute extracted production matcher/serializer methods in Windows
CI. The local Linux check can skip compilation if no .NET SDK is installed.
No actual live game session or native game assembly has validated these fields.
After installing a host-patch build, **Repair SpireNet** before live retest.

## Juggling attack-counter verification (0.10.110)

[Exact v0.115 source](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Powers/JugglingPower.cs):
`PowerModel._internalData` contains `JugglingPower.Data.attacksPlayedThisTurn`
(an integer). It initializes from the owner's actual attack history when applied,
increments for the owner's attacks, and resets at the end of a side turn in
which the owner participated. The third attack sets a transient `cardToClone`.
Visible power Amount alone cannot distinguish counts 2 and 3.

Native observations require a stable data address and repeated valid integer,
including zero. Missing/partial/malformed/torn reads fail closed because native
unavailability has not been distinguished reliably from incomplete access.
The C# matcher and decision snapshot use the same exact backing field; the
main-process proof also checks the ordered power identity and actual count, and
asks for Repair if an older installed host omits the observation. Fixtures cover
zero, unequal counts, old host, wrong power identity and changing native data.
The compiled host fixture is required on Windows CI; local Linux without a .NET
SDK skips it. This is a counter parity test, not proof of the transient clone
reference, a live game capture or all Ironclad interactions.

## Further source-grounded regression backlog

The following scenarios and fields are not claims of currently failing engine
behavior, nor implicit fixes. They require separate verification and testing.
Paths are relative to the same pinned game source.

| Mechanic | Cards, powers or relics | Required test/remaining observation |
| --- | --- | --- |
| Mutable card damage | `Cards/Rampage.cs`, `Cards/Thrash.cs` | Exact `_extraDamageFromPlays`/`_extraDamage` decimals, including downgrade reapplication and independently changing duplicate cards. Thrash can inherit hook-adjusted fractional damage; never round native decimal wrappers. |
| Power-local history/counters | `Powers/JugglingPower.cs`, `Powers/DarkEmbracePower.cs`, `Powers/RupturePower.cs`, `Powers/HellraiserPower.cs` | Juggling verifies the observed `_internalData.attacksPlayedThisTurn` counter at the decision boundary. Unreadable or changing data blocks verification because a live capture has not established a reliable unavailable classification. This check does not cover the transient `cardToClone` reference. The other counters still need independent observation. |
| Power-local self damage | `Powers/CrimsonMantlePower.cs`, `Powers/InfernoPower.cs` | Stacked SelfDamage dynamic variable differs from visible power Amount; require proven `_dynamicVars._vars` dictionary/decimal shape and fresh per-power state, not inferred counter. |
| Exact choices | Brand, Burning Pact, True Grit+, Armaments, Headbutt | Hand exhaust/upgrade and discard-pile duplicate selection; selected instance and original candidate list, ordered move to draw top; no inferred ordinal. |
| Cost and exhaust hooks | Corruption, Unrelenting/FreeAttackPower, Stomp, Midnight, Expect a Fight | Distinguish global free-cost hooks from local cost modifiers, lifetime/expiry, exhaust and conditional release. Zero cost and X are distinct. |
| X, autoplay and generation | Whirlwind, Cascade, Havoc, Infernal Blade, Anger, Stoke, Primal Force, Hellraiser, Stampede | Zero/nonzero X, nested autoplay, seeded random targets, order of transformed/generated/exhausted instances and retained modifiers. |
| History-sensitive calculations | Spite, Evil Eye, Forgotten Ritual, Tear Asunder, Body Slam/Barricade, Feed | True unblocked self HP loss per turn/total, exhaust history, hit count, cumulative block, fatal max-HP eligibility and actual state transitions. |
| Relic and power interactions | Demon Tongue, Ruined Helmet, Red Skull, Brimstone, Charon's Ashes, Self Forming Clay, Feel No Pain | First/second HP-loss and Strength events, healing crosses threshold, per-side reset, multi-exhaust hook ordering, actual game-backed smoke. |
| Duplicate action display | Enchanted, afflicted, or mutable duplicates | Alternatives distinguish resolved energy cost, potion slot, and observed modifier identity, amount and enchantment status. Missing or malformed modifier observations keep card rows separate and show **Modifiers unknown**. Repair SpireNet to enable the structured action fields on an older host. Other card-local fields such as Genetic Algorithm block are outside this grouping. Labels do not infer damage or visual position. |
