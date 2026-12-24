# Regent Combat Advisor compatibility — v0.115.0 source audit

## Scope and evidence

Regent's exact [91-card pool](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/CardPools/RegentCardPool.cs)
includes 23 fixed or X-star cards. The production SpireNet host already derives
legal actions from the actual game engine and compares the player's live stars.
However, the live card matcher previously compared energy cost and ordinary
identity/upgrade/modifiers only, not observed local star costs or Sovereign Blade
Forge values. A matched player star balance alone does not establish that the
replayed card state is identical.

The v0.10.98 Regent event-11 HookAction fix was independently reproduced in its
reader fixture. It does not identify a particular triggering card from the
screenshot. Falling Star consumes both card-action targeting and 2 stars (0E);
Venerate gains stars, and Slimed draws then exhausts. These are mechanics to
test, not evidence that any one of these cards caused the earlier error.

## New observed-state checks

The game-side [CardModel](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/CardModel.cs)
lazily initializes BaseStarCost and applies the most recent local
[TemporaryCardCost](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Cards/TemporaryCardCost.cs).
When known on the current Regent's combat cards, compare initialized base star
cost, local current star cost and last stars spent against the reconstructed host.
Preserve the negative no-star sentinel when a temporary cost is zero, distinguish
real zero from missing, and fence cost list reads around their version. Do not
substitute metadata or invoke guessed native getters. Unknown extra observations
are omitted, rather than silently converted into a cost; existing strict required
state comparisons still apply.

[Sovereign Blade](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Cards/SovereignBlade.cs)
tracks mutable decimal current damage and repeats. Compare exact backing values
when natively observable as integral numbers, and include the actual host's
corresponding values in Regent decision-state signatures. No coercion of unknown
native decimal wrappers. The game-side
[Forge command](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Commands/ForgeCmd.cs)
creates/reuses non-duplicate blades, applies persistent Forge damage to the
non-duplicate blade instances, including exhausted ones. Blade damage/repeats are
not the same as final target-adjusted damage.

These extra fields improve *observed* replay parity, not a fully calibrated or
exhaustive state match. Global hook-modified star cost, virtual X flag and decimal
wrapper access need native/live fixtures; the engine's GetStarCostWithModifiers
still determines actual playability and X spending. No changes to the game,
replay legality, native game methods, policy network or other classes'
existing required comparisons. After installing a build with these host
patches, **Repair SpireNet** to rebuild the local host.

## Source-based high-risk regression matrix

Paths below refer to the same pinned v0.115 source (card and power names are
class names under Core/Models/Cards and Core/Models/Powers). This is a backlog,
not a claim that the current engine fails every case.

| Mechanic | Cards / effects | Required evidence or scenario |
| --- | --- | --- |
| Two resources, costs and X | Falling Star, Venerate, Comet, Quasar, Stardust, Void Form | Fixed/temporary star costs, legitimate zero, exhausted stars, per-turn free-cost limit, X-star spending/duplicate effects, no guessed global modifiers. |
| Forge and dynamic output | Forge cards, Sovereign Blade, Hammer Time, Summon Forth, Seeking Edge, Parry | First creation, repeated Forge in different piles, exhausted and duplicated blades, mutable damage/repeats; current target mode and power effects. |
| Ordered draw/discard selections | Charge, Cosmic Indifference, Tutor, Glimmer, Photon Cut | Real combat card identity, selected card from correct pile, order and transformation to the selected card (not hand ordinal guess). |
| Transformation and optional/multiple choices | Begone, Guards, Quasar, Heirloom Hammer | Guards can choose zero/multiple and makes MinionSacrifice; Charge and Begone source-upgrade rules; optional choose index incl skip, generated colorless/copies, never guess a selection. |
| Hook-generated choices | Foregone Conclusion, Tyranny, Decisions Decisions | Before-draw and turn-start selections, repeated/nested/autoplay choices; stable combat-card indexes (see [CardSelectCmd](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Commands/CardSelectCmd.cs)). |
| History-dependent scaling | Crescent Spear, Radiate, Supermassive, Lunar Blast, Heavenly Drill, Make It So | Actual combat-pile star cards, sum of positive stars gained, generated cards and skill history, resolved energy-X hit threshold, every third skill. |
| Autoplay, cost changes and persistent state | Bombardment, I Am Invincible, Kingly Kick/Punch, Convergence | Exhaust or draw autoplay, local cost/damage mutations after drawing, retention and card movement across turns. |
| Relic hooks | Divine Right, Fencing Manual, Galactic Dust, Mini Regent, Lunar Pastry, Orange Dough, Regalite, Vitruvian Minion | Start/end-turn resource changes, Forge, spawned cards, counters and per-turn first-use hooks. |

The production reader→projection fixtures and compiled host contract target
the local fields added in this change. A real Windows game retest with star
discounts and Forge is still required. Next verify actual native player-choice
result shapes with Regent and Silent, then extend the matrix to all current
classes with live reproduction. Do not bypass strict replay on any unsupported
selection or omit previous verified fixes.
