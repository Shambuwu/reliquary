# Combat Advisor

## Scope of this PR

This is the first implementation layer for the Combat Advisor. It adds a collapsible right-side overlay, a deterministic bounded search engine, a live combat snapshot extension, and explicit registries for verified card and power behavior.

The implementation does not claim that every StS2 card or enemy ability is modeled. The production registries contain a deliberately small, source-checked first batch: the five characters' basic Strikes and Defends, Bash, Iron Wave and Twin Strike, plus Strength, Weak and Vulnerable. Every other card or power is considered unsupported until its full behavior is verified. The stub mode uses separate illustrative rules and state only to exercise the UI and search engine.

## Architecture

- **Live reader:** captures player energy, HP, max HP, block and power IDs and current amounts/counters; captures each enemy's model ID, name, current/max HP, block, power IDs and current amounts/counters and existing intent labels. Player energy is read from the game's `PlayerCombatState._energy` backing field, with the public `Energy` property retained as a fallback for builds that expose it.
- **Shared contract:** transports those values through the existing `sts2.enemiesState` keyed snapshot.
- **Rule registries:** `combatRules.ts` separates verified production card/power rules from stub-only sample card rules.
- **Planner:** `combatPlanner.ts` is a pure TypeScript beam search. It evaluates supported card order and target choices, simulates damage, block, energy gains, card-applied statuses and known incoming attack intents.
- **Overlay:** `CombatAdvisor.tsx` displays the ordered route and outcome estimate. It is foldable, remembers its collapsed state, and recalculates when the live hand or combat snapshot changes.
- **Settings:** `enableCombatAdvisor` is independent and defaults to off while live rules are being verified.

## Data correctness

The Scry reader reads the current game model fields for energy and creature combat data. Optional fields are read independently. A failed read is represented as unavailable rather than replaced with zero. Power IDs and amounts are observations only. Their mechanical behavior is applied only through `VERIFIED_COMBAT_POWER_RULES`.

The first production card and power entries were cross-checked against a public source mirror. The game model field names were also checked there:
- [PlayerCombatState.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/Entities/Players/PlayerCombatState.cs)
- [Creature.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/Entities/Creatures/Creature.cs)
- [PowerModel.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/Models/PowerModel.cs)
- [Bash.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/Models/Cards/Bash.cs)
- [IronWave.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/Models/Cards/IronWave.cs)
- [TwinStrike.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/Models/Cards/TwinStrike.cs)
- [StrengthPower.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/Models/Powers/StrengthPower.cs)
- [WeakPower.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/Models/Powers/WeakPower.cs)
- [VulnerablePower.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/Models/Powers/VulnerablePower.cs)
- [AttackIntent.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/MonsterMoves/Intents/AttackIntent.cs)

That mirror is not an official compatibility guarantee. The fields must still be validated against each supported game build. Reader failures degrade to unavailable data.

## Independent combat engine foundation

Phase 1 adds an isolated, game-independent model under
`src/renderer/src/overlays/sts2/combat`. It is not connected to the existing
planner or overlay in this phase.

- `model.ts` defines plain combat state, player/enemy data, pile knowledge,
  and explicit known/unknown values.
- `stateAdapter.ts` converts shared Scry snapshots into this model. Pile
  composition is accepted only when the provider explicitly marks that pile as
  available.
- `clone.ts` deep-clones the model so later simulation branches cannot mutate
  their parent state.
- `search/contracts.ts` contains only the minimum algorithm-independent
  contracts: legal actions, deterministic or probability-weighted transitions,
  state evaluation, and a search strategy interface.

### Information visibility and unknown state

The engine has separate fields for pile composition and pile count. They have
independent availability, so a known count can coexist with unknown
composition. It never copies draw-pile card identities or ordering into
`CombatState`, even though the underlying Scry snapshot can contain those
identities for the pre-existing draw-pile UI. Draw-pile count is read separately
from the native list size and is known only when the provider reports that count
as available.

Hand, discard, and exhaust composition are considered known only when the Scry
provider explicitly reports the corresponding list as completely materialized.
If any list entry cannot be read, that pile's composition remains unknown
rather than presenting a partial list as complete. Its native count can still
be known independently. An empty available list is known-empty. An unavailable
list, a missing snapshot, or a legacy snapshot without availability metadata
remains unknown.

Stars and potion inventory are currently absent from the combat Scry snapshot
and therefore remain unknown. Current displayed enemy intents are observations;
future enemy moves are not predicted or fabricated by the adapter. Missing
enemy/player fields and unreadable power lists remain unknown rather than
defaulting to zero or an empty list. Power-list completeness is tracked
separately so the existing UI can retain its historical partial-list behavior
while the new engine treats an incomplete list as unknown.

### Phase 1 validation

The repository has no dedicated unit-test framework. The project already uses
standalone Node self-check scripts that bundle TypeScript with the esbuild
dependency supplied by Vite. Combat model and adapter checks follow that
convention through `npm run combat:selfcheck`; no test runner or additional
dependency is introduced.

The self-check covers deep clone independence, deterministic/stochastic search
contract shapes, visible versus hidden pile information, known-empty versus
unknown piles, missing snapshot metadata, and unobserved Stars/potions.

## Planner behavior

The planner uses bounded beam search (default width 48, maximum depth 8) over supported hand cards and selected enemy targets. It ranks candidate states using damage dealt, enemy kills, useful block against known incoming attacks, expected damage to the player, and explicitly modeled status effects.

Currently supported effect primitives:
- Direct damage, including multiple hits and all-enemy targeting.
- Block.
- Energy gain.
- Applying a known status modifier to the player or enemies.

The incoming-intent parser currently understands numeric labels for single attacks, multi-attacks (`NxM`), and death-blow intents. The game itself calculates attack intent damage using its local-player damage hooks; Reliquary trusts the displayed number instead of applying Strength, Weak or Vulnerable a second time. Unknown attack intent formats create a coverage warning.

The planner does not control the game or play cards automatically. It returns a suggested sequence only.

## Deliberate limitations

The registry now includes the five character Strike and Defend variants, Barricade, Boot Sequence, Clash, Corruption, Dark Embrace, Feed and Finisher, Arsenal, Buffer, Dodge and Roll, Feel No Pain, Fiend Fire, Abrasive, Accuracy, Acrobatics, Adaptive Strike, Adrenaline, Afterimage, Alignment, Anger, Apparition, Armaments, Assassinate, Astral Pulse, Backflip, Backstab, Ball Lightning, Bash, Battle Trance, Beam Cell, Blade Dance, Bludgeon, Bloodletting, Body Slam, Blur, Burning Pact, Caltrops, Charge Battery (Block only), Claw, Cloak and Dagger, Cloak of Stars, Cold Snap, Coolheaded, Dagger Throw, Dash, Dagger Spray, Deadly Poison, Deflect, Dramatic Entrance, Double Energy, Entrench, Expertise (dynamic draw), Fear, Finesse, Flash of Steel, Flame Barrier, Footwork, Fuel, Headbutt, Hemokinesis, Impervious, Inflame, Iron Wave, Leap, Leg Sweep, Malaise, Master of Strategy, Meteor Shower, Mind Blast, Glacier, Go For the Eyes, Hyperbeam, Meteor Strike, Sweeping Beam, Neutralize, Noxious Fumes, Offering, Pommel Strike, Poisoned Stab, Pounce, Prepared, Rage, Rampage, Scrawl, Second Wind, Shockwave, Shiv, Shrug It Off, Skewer, Skim, Slice, Sow, Sunder, Sucker Punch, Thunderclap, Turbo, Twin Strike, Uppercut, Whirlwind and Wraith Form. Added source-backed effects include draw value, generated Shivs with same-turn sequencing, Dexterity, Afterimage, Accuracy's Shiv-only damage bonus, Thorns / Flame Barrier retaliation forecasts, Poison, Strength, self-HP costs, card-specific Claw and Rampage damage scaling, Sunder kill refunds, multi-hit AoE damage and damage derived from current Block. Expertise and Scrawl use the simulated post-play hand size to calculate exact draw counts within the known draw-pile size. Battle Trance blocks subsequent draw effects in the same suggested route. These rules were checked against individual C# card-model constructors, OnPlay methods, canonical dynamic variables and upgrade methods in the decompiled source mirror.

The source mirror lists 584 card-model classes, including non-playable tokens, curses, statuses, and mock/test models. The runtime rule registry is still a verified subset, not all 584 classes. The following mechanics remain incomplete and must not be inferred from card names or display text:
- Most production card definitions, including cards with exhaust, retain, conditional, relic-triggered and enchantment/affliction interactions. Cards with enchantments or afflictions are excluded even when their base card has a verified rule. Draw effects are valued but drawn cards are not added to the simulated hand.
- The mechanical behavior of most powers beyond Strength, Weak, Vulnerable, Dexterity, Afterimage, Poison, No Draw, Intangible, Buffer, Feel No Pain, Arsenal, Corruption, Dark Embrace, Barricade and the current-turn Rage Block trigger. The Thorns and Flame Barrier powers now estimate reflected damage from the enemies' currently displayed attack intents. This forecast assumes all shown hits occur and does not resolve enemy deaths cancelling later attacks. Unknown observed powers are reported by ID.
- Star costs, discard/exhaust selection beyond card-count changes, actual drawn-card sequencing, orb capacity/passive/evoke effects beyond the limited registered card caveats, generated-card interactions beyond registered Shivs, retain, random effects, conditional effects, relic triggers, or multiplayer resource rules. Energy-X scaling is implemented for source-verified Whirlwind, Skewer and Malaise effects only.
- Enemy move logic beyond the damage represented by recognized current intents.
- Action-dependent enemy behavior, reactions, or state changes not represented by the registered effect primitives.

Cards without verified complete effect rules are excluded from the route and counted in the coverage warning. Unknown powers are shown as unmodeled. Enemy model IDs are included for future enemy-specific rules. Missing energy or enemy HP prevents a recommendation; missing block or powers is reported as a partial model rather than silently treated as a verified zero.

## Validation checklist

Before enabling live recommendations by default:
1. Run `npm run typecheck` and `npm run build`.
2. Verify player energy, HP and block reads during a live player turn.
3. Verify enemy HP, block and power IDs and current amounts/counters across ordinary and multi-enemy encounters.
4. Expand the card rules one at a time, checking base and upgraded values, target rules and all side effects against the game.
5. Add power rules one at a time, checking whether stack amount means magnitude, duration or another counter.
6. Compare planner predictions to actual outcomes, especially lethal attacks, multi-hit attacks, enemy block, retaliation, Strength/Weak/Vulnerable interactions, and status order.
7. Keep the setting default-off until live-game testing has covered supported game versions.

## Follow-up phases

1. Expand the verified card catalog to additional effects, including card draw, exhaust, generated cards, card-specific costs and conditions.
2. Expand power/passive rules with enemy-specific mechanics, and expose more of their interpretation in the panel.
3. Model stars, draw effects, exhaust, generated cards, relic triggers and conditional effects.
4. Add alternative route objectives such as safest play versus maximum damage.
5. Add combat fixtures and regression cases from observed game states.


## Phase 2: independent simulation engine

Phase 2 adds an isolated transition engine under `src/renderer/src/overlays/sts2/combat/`. It remains independent of `combatPlanner.ts`, `combatRules.ts`, `CombatAdvisor.tsx`, and the overlay. It does not add a search algorithm.

### Module boundaries

- `model.ts`, `clone.ts`, and `stateAdapter.ts` define and construct the simulator state, preserving partial observations and hidden draw-pile identities.
- `actions/types.ts` and `actions/generate.ts` define `PlayCard` and `EndTurn`, and only expose playable actions for fully identified, supported cards.
- `simulation/operations.ts` contains state mutations for energy, Block, damage, card movement, draws represented as unidentified slots, and conservative power application.
- `simulation/powers.ts` holds the verified Strength, Weak, and Vulnerable damage modifiers. Unknown powers and nonempty relic lists are not silently ignored.
- `simulation/cardDefinitions.ts` is deliberately limited to basic Strike/Defend variants, Bash, and Twin Strike. It is not a general card catalog.
- `simulation/effects.ts` resolves a small effect representation. Unusual mechanics need an explicit verified handler before they can be simulated.
- `simulation/events.ts` provides a bounded FIFO event queue with stable priority and registration order. It currently carries only events needed by the vertical slice; no broad relic or power trigger registry is implemented.
- `simulation/enemyTurn.ts` resolves only supported currently observed ordinary attacks. `simulation/simulator.ts` validates actions, composes operations, and emits deterministic/uncertain/unsupported transition results.
- `search/contracts.ts` remains algorithm-independent. It distinguishes complete from partial action sets, deterministic from weighted stochastic transitions, and failed transitions without successor states.

### Pile and hidden-information invariants

For every pile with a known total, the required accounting equation is `total = known card identities + unidentified slots`. Both sides must be non-negative integers. A complete composition must have zero unidentified slots and its total must equal the number of known identities. Contradictory provider observations are preserved and rejected by validation rather than silently reconciled.

The adapter now carries ordered identities for draw, hand, discard, exhaust, and play piles. Each pile keeps native count, successfully materialized identities, unidentified-slot count, and composition completeness separately. Partially materialized piles preserve known identities and mark the remainder unknown. Unidentified hand slots never generate `PlayCard` actions. The action generator may show known-card actions as a partial diagnostic set, but marks that set uncertain; the simulator and search contract refuse to expand it.

A draw consumes the first identity in the observed ordered draw pile only when the entire pile composition is complete. The decompiled `CardPileCmd` path uses `DrawPile.Cards.FirstOrDefault()`, establishing index zero as the next card for the inspected source revision. Incomplete ordering, unknown counts, and unmodeled reshuffles stop the transition.

### Enemy-turn source investigation and current boundary

The current reader exposes the runtime intent model class and rendered label for diagnostics. It now also reads the public `Repeats` getter for ordinary single/multi attack intents, records that the corresponding `GetSingleDamage` semantics are hook-modified, and explicitly marks the attack data incomplete. It does not derive damage from the rendered label.

The decompiled source mirror at commit `64ed626b7ec9692bc54536b0123fc3cb580c28da` establishes:

- `SingleAttackIntent.GetIntentLabel` calls `GetTotalDamage`, which is `GetSingleDamage`; its `Repeats` getter returns 1.
- `MultiAttackIntent.GetIntentLabel` adds `GetSingleDamage` and `Repeats` separately. Its total is per-hit damage multiplied by the repeat count. The displayed per-hit value is not total damage.
- `AttackIntent.GetSingleDamage` calls `Hook.ModifyDamage` for the local player and truncates the result to a non-negative integer. It passes `ValueProp.Move`; `ValuePropExtensions.IsPoweredAttack` confirms Move is powered unless explicitly marked Unpowered. Thus the preview includes applicable enemy Strength/Weak and player Vulnerable modifiers. A value obtained from this method must not receive those modifiers a second time.
- `DeathBlowIntent` derives from `SingleAttackIntent`, but has a distinct intent type and special move execution. It remains unsupported.
- The Scry property reader can read model properties such as `Repeats`, but cannot safely invoke the hook-aware `GetSingleDamage` method or execute the `DamageCalc` delegate. The numeric label is deliberately not treated as structured input, even when it looks like an integer or `NxM`.

The game executes enemies in `CombatManager.ExecuteEnemyTurn` by iterating `_state.Enemies.ToList()`. For each creature still contained in the combat state, it performs the visual intent, calls `Creature.TakeTurn`, waits, and calls `CheckWinCondition` before proceeding to the next enemy. `Creature.TakeTurn` delegates to `MonsterModel.PerformMove` unless the monster spawned this turn. The intent is therefore a preview of the current `MoveState`, not proof that the move action consists only of the displayed attack. A move can carry multiple intents or action-side effects. `CheckWinCondition` considers pending loss and `IsEnding`; `IsEnding` depends on alive primary enemies and `Hook.ShouldStopCombatFromEnding`.

The Scry reader now obtains `CombatState.Enemies` directly and matches each creature to its `NCreature` node by object identity. This preserves the same model-list order used by `ExecuteEnemyTurn`; Godot child order is no longer treated as execution order. `CombatState.SortEnemiesBySlotName` and `SetEnemyIndex` further confirm that this list is the game-managed order.

The combat engine's primitive damage handling is visible in `Creature.DamageBlockInternal` and `Creature.LoseHpInternal`: ordinary damage consumes Block before HP, while unblockable damage bypasses Block. More importantly, `CreatureCmd.Damage` runs additional hooks after `Hook.ModifyDamage`, including before-damage-received and HP-loss hooks, before calling those primitives. The intent's `GetSingleDamage` result therefore establishes that the base damage modifier hook has run, but does not prove that the entire damage resolution is complete. The model separately tracks hook-modification status, MoveState execution verification, and post-damage-hook verification.

**Deterministic enemy actions are currently disabled for live reader data.** The adapter records per-hit damage as unknown, hit count when the public getter is readable, hook-modification status, and an explicit completeness flag. It marks both MoveState execution and post-damage hooks as unverified. Consequently, a current intent preview cannot produce a deterministic enemy-turn successor. The transition code can exercise per-hit Block/HP arithmetic only when a caller supplies a complete hook-modified attack and separately attests that the MoveState action and post-damage hooks are verified. The live reader never makes those attestations.

Source references (community decompile, not an official compatibility guarantee):
- [AttackIntent.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/MonsterMoves/Intents/AttackIntent.cs)
- [SingleAttackIntent.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/MonsterMoves/Intents/SingleAttackIntent.cs)
- [MultiAttackIntent.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/MonsterMoves/Intents/MultiAttackIntent.cs)
- [DeathBlowIntent.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/MonsterMoves/Intents/DeathBlowIntent.cs)
- [CombatManager.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Combat/CombatManager.cs)
- [CombatState.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Combat/CombatState.cs)
- [Creature.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Entities/Creatures/Creature.cs)
- [CreatureCmd.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Commands/CreatureCmd.cs)
- [ValuePropExtensions.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/ValueProps/ValuePropExtensions.cs)
- [MonsterModel.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Models/MonsterModel.cs)

### Phase 3: reuse of game enemy-turn prediction logic

Investigation result: **no general-purpose, non-mutating enemy-turn prediction API was found in the inspected game source**. The game has an attack-damage preview path, but it does not simulate a complete enemy action or produce a resulting combat state.

#### Existing preview and execution paths

- `AttackIntent.GetSingleDamage(targets, owner)` evaluates the intent's `DamageCalc` delegate and passes the result through `Hook.ModifyDamage` with `ValueProp.Move`, `ModifyDamageHookType.All`, and `CardPreviewMode.None`. It returns a non-negative integer. `SingleAttackIntent.GetTotalDamage` returns this value; `MultiAttackIntent.GetTotalDamage` multiplies it by `Repeats`.
- `AttackIntent.GetIntentDescription` and intent-label methods use the preview calculation. The attack preview is therefore structured inside the game model, but it remains an intent-level damage calculation, not an action result.
- `DamageVar.UpdateCardPreview` is a card-visual preview path. It calls `Hook.ModifyDamage` and stores a `PreviewValue` on a dynamic variable. It is not an enemy-turn simulation API.
- `MonsterModel.NextMove` is a `MoveState`. `MoveState.Intents` describes its displayed intents, but the action itself is the private `_onPerform` delegate. `MoveState.PerformMove(targets)` invokes that delegate. There is no separate prediction method on `MoveState` in the inspected source.
- `Creature.TakeTurn` calls `MonsterModel.PerformMove`. That method invokes `NextMove.PerformMove`, advances the move-state machine, records history, and may remove a dead creature. It is execution, not prediction.
- `CombatManager.ExecuteEnemyTurn` iterates a snapshot of `CombatState.Enemies`, checks that each enemy is still in the state, performs its intent and move, then calls `CheckWinCondition`. It is not safe to invoke for a preview.

#### What the game's damage path actually resolves

`CreatureCmd.Damage` is the authoritative damage execution path, but it is stateful and asynchronous. In order, it applies `Hook.ModifyDamage`, `Hook.AfterModifyingDamageAmount`, `Hook.BeforeDamageReceived`, Block consumption via `Creature.DamageBlockInternal`, HP-loss hooks before and after Osty redirection, `Creature.LoseHpInternal`, and then post-damage hooks such as `AfterBlockBroken`, `AfterCurrentHpChanged`, `AfterDamageGiven`, and `AfterDamageReceived`. Killed creatures are passed to `CreatureCmd.Kill`, which runs death hooks, removal checks, power cleanup, and combat-loss handling.

The primitive `DamageBlockInternal` and `LoseHpInternal` methods account for Block and HP arithmetic, but they do not represent the complete damage pipeline. Calling `CreatureCmd.Damage` or `CreatureCmd.Kill` to obtain a predicted result would mutate live combat state and run game actions. They must not be used by the reader as prediction methods.

`Hook.ModifyDamage` is synchronous and returns a modified number, but it iterates active hook listeners and calls model override methods (`ModifyDamageAdditive`, `ModifyDamageMultiplicative`, and `ModifyDamageCap`). The source does not establish a purity contract for arbitrary installed model/mod hooks. The subsequent damage-received and after-modification hooks are explicitly asynchronous and may run actions or mutate state. Thus even the synchronous modifier path should not be treated as a guaranteed side-effect-free API merely because its return type is numeric.

#### Scry invocation and mutation boundary

The current Scry bridge is a memory-inspection interface, not a managed method-invocation bridge:

- `ScryObject.read/unsafe/object/number/string/boolean` use the native wrapper's `obj.get(key)` to read properties.
- `GodotObject.getFieldValue(key)` reads a field value.
- `GodotContext.getClass` obtains a managed class wrapper; it does not expose a method invocation facility.
- The native module contract used by `connection.ts` exposes `Scry.connect`, `DotNetCoreScry.getModule`, and `GodotScry.getGodotEngine`. The typed wrappers in `godot.ts` expose property/field reads and Godot node traversal, not arbitrary managed method calls or delegate invocation.

Consequently, the existing Scry integration can read the public `Repeats` getter and model fields, but cannot call `GetSingleDamage`, invoke the `DamageCalc` delegate, or call `MoveState.PerformMove`. Adding arbitrary invocation to this native memory reader would be a new capability with a much larger safety and compatibility surface, not a small reader extension. No such invocation was added.

#### Combat-state cloning and sandboxing

The inspected source does not provide a `CombatState.Clone` or whole-combat snapshot API. `CombatState.CloneCard` clones a card, while `AbstractModel.ClonePreservingMutability/MutableClone` clones an individual model through `MemberwiseClone` plus model-specific field cloning. These are not a deep clone of the connected graph of players, creatures, powers, monster move-state machines, RNG, run state, hooks, history, and manager state. Reconstructing that graph in a sandbox cannot be assumed isolated or behaviorally equivalent.

`MoveState` stores its behavior as a delegate. A generic clone of the state object would not turn that delegate into a read-only prediction. Invoking it on live objects would execute the enemy action; invoking it against partially cloned objects could still reference captured live objects and external managers.

#### Approach comparison

| Approach | Accuracy | Scry access | Mutation risk | Coverage and complexity |
|---|---|---|---|---|
| A. Reuse an existing enemy-turn prediction API | No suitable complete API found. Intent preview alone is incomplete. | No API to invoke through current Scry. | Low only if a documented read-only API existed; none was identified. | Would be best if introduced by the game, but not currently available. |
| B. Reuse game damage calculation | Can provide hook-modified per-hit intent damage when called in-game with the correct target and current state. Does not resolve the move or the complete damage pipeline. | Current Scry can read the repeat getter, but cannot invoke the method or delegate. | The synchronous hook path has no general purity guarantee; full damage hooks definitely execute actions. | Narrow value for preview; still requires a trusted move description and separate resolution. |
| C. Limited independent simulator | Accurate only for explicitly verified action contracts and complete inputs. | Compatible with the current read-only snapshot boundary. | No live mutation if it operates only on copied data. | Lowest-risk available approach, but intentionally narrow and fail-closed. |

#### Recommendation

Keep the existing independent simulator and its uncertainty boundary. Do not add a Scry method-invocation facility and do not call game execution methods to discover outcomes.

The smallest useful future extension would be a **game-side, version-specific read-only prediction contract** that returns a structured DTO for a deliberately bounded set of enemy moves. Such a contract would need to:
1. Declare the current enemy action and all relevant targets without advancing the move state or RNG.
2. Return per-hit damage, hit count, and whether damage modifiers have already been applied.
3. Explicitly report unsupported secondary effects, damage-received hooks, summons, random branches, and death/combat-end behavior.
4. Operate on a proven isolated state or implement a strictly read-only projection. It must not invoke `MoveState.PerformMove`, `CreatureCmd.Damage`, `CreatureCmd.Kill`, or any hook that executes actions.
5. Be version-gated and tested against observed game outcomes before any DTO result can be treated as deterministic.

Until a contract like that exists and is verified, continue treating live enemy turns as uncertain/unsupported. Do not infer damage from labels, and do not reapply modifiers to any future game-provided value that is already modified.

Source references (decompiled community mirror at `64ed626b7ec9692bc54536b0123fc3cb580c28da`, not an official compatibility guarantee):
- [AttackIntent.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/MonsterMoves/Intents/AttackIntent.cs)
- [SingleAttackIntent.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/MonsterMoves/Intents/SingleAttackIntent.cs)
- [MultiAttackIntent.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/MonsterMoves/Intents/MultiAttackIntent.cs)
- [MoveState.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/MonsterMoves/MonsterMoveStateMachine/MoveState.cs)
- [MonsterModel.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Models/MonsterModel.cs)
- [CombatManager.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Combat/CombatManager.cs)
- [Creature.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Entities/Creatures/Creature.cs)
- [CreatureCmd.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Commands/CreatureCmd.cs)
- [Hook.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Hooks/Hook.cs)
- [DamageVar.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Localization/DynamicVars/DamageVar.cs)
- [CombatState.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Combat/CombatState.cs)
- [AbstractModel.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Models/AbstractModel.cs)

### Strength, Weak, and Vulnerable lifecycle

Source inspection confirms the following lifecycle rules:

- `StrengthPower` is a Counter power with negative values allowed. It contributes additively to powered attacks when its owner is the damage dealer. It has no `AfterTurnEnd` duration decrement, so this implementation does not tick Strength down.
- `WeakPower` and `VulnerablePower` are Counter powers. Their `AfterTurnEnd` overrides call `PowerCmd.TickDownDuration` only when the ending side is Enemy.
- `PowerCmd.TickDownDuration` first checks `SkipNextDurationTick`. If set, it clears the flag without decrementing. Otherwise it calls `Decrement`, which changes the power amount by -1. For these two powers, the current Amount is therefore the countdown value.
- The reader observes the displayed Weak/Vulnerable Amount, which is the countdown value, and now reads the public `SkipNextDurationTick` property as a separate lifecycle field. If that read fails, the flag remains unknown. This does not verify `ModifyPowerAmountReceived` hook behavior, so ordinary decrements still remain uncertain unless those hooks are explicitly verified.
- `PowerCmd.Apply` sets `SkipNextDurationTick = true` when it creates a new debuff on a Player-side creature. The existing-power path instead calls `ModifyAmount` and returns before that assignment. Reapplying Weak/Vulnerable therefore does not automatically grant another skipped tick; the existing flag is preserved. This distinction can be simulated only when the prior flag is already known from verified simulator history.
- A known true skip flag can be advanced safely by clearing it without decrementing. A false skip flag is not enough to prove the next amount: `PowerCmd.ModifyAmount` always calls `Hook.ModifyPowerAmountReceived` before applying the decrement. The live adapter does not claim that hook set is fully modeled, so ordinary decrements remain uncertain unless that hook behavior is explicitly verified.
- Applying or reapplying a power in the simulator does not fabricate a new duration or skip flag. The final amount can be affected by the game's power-application and amount-modification hooks; those lifecycle values remain unknown after a simulated application.

Source references:
- [PowerModel.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Models/PowerModel.cs)
- [PowerCmd.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Commands/PowerCmd.cs)
- [StrengthPower.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Models/Powers/StrengthPower.cs)
- [WeakPower.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Models/Powers/WeakPower.cs)
- [VulnerablePower.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536b0123fc3cb580c28da/Slay%20the%20Spire%202/src/Core/Models/Powers/VulnerablePower.cs)

### Remaining enemy-turn boundaries

- Live enemy attack damage is unknown because the reader cannot invoke the hook-aware damage method. Rendered labels remain diagnostic only.
- Live hit count can be observed through `Repeats`, but it is insufficient without structured damage and a verified MoveState action.
- Move-specific secondary effects, multiple-intent move behavior, summons, non-attack actions, DeathBlow, random branches, and enemy-specific action logic remain unsupported.
- Game execution checks combat-end conditions between enemies. The reader does not expose all state required to reproduce `IsEnding`, pending-loss handling, death cleanup, and hook-driven combat suppression. A lethal player hit therefore returns unsupported without a successor state.
- The game checks `_state.ContainsCreature(enemy)` before an enemy acts. `CreatureCmd.Kill` removes an enemy from `CombatState.Enemies` only when `Hook.ShouldCreatureBeRemovedFromCombatAfterDeath` allows it, and removal may be deferred while the monster is performing its move. The reader exposes current list membership, not the hook decision/history needed to reproduce every simulated removal. HP-zero entries are skipped in the arithmetic helper, but this is not yet a live-verified enemy-death transition.
- The simulator does not predict future intents, draw a new hand, or synthesize random outcomes.

### Transition and event safety

A deterministic transition is returned only after every required input, action, operation, and effect resolves. An uncertain or unsupported result has no successor-state field. `SearchActionSet` distinguishes complete actions from partial diagnostic lists, while `StateTransition` has explicit `uncertain` and `unsupported` variants with no state. Search helpers reject both partial action sets and failed transitions as expandable successors.

The event queue is intentionally small: deterministic FIFO dispatch, stable listener ordering, a finite event budget, and explicit failure when a listener throws or loops. No speculative listener collection for every relic or power is included.

The source used for these checks is a decompiled community mirror, not an official compatibility guarantee. Runtime labels and hooks must still be checked against each supported game build. The simulator is not connected to the existing advisor and this phase does not implement Beam Search.


## Phase 4: full internal-state simulation investigation

### Scope and source quality

This investigation permits reading hidden game state for hypothetical simulation. It does not relax the requirement that no hypothetical action may mutate the live game. The game implementation was inspected through the public decompiled source mirror at commit [64ed626b7ec9692bc54536ed0ae88722270c28da](https://github.com/Hexpion/Slay-the-spire-2/tree/64ed626b7ec9692bc54536ed0ae88722270c28da). This is source evidence for that mirror revision, not an official API or compatibility guarantee.

### Internal state inventory

The live game has a richer object graph than the current advisor snapshot:

- `CombatState` owns ally and enemy `Creature` collections, the encounter, round number, current side, escaped creatures, modifiers, multiplayer scaling, and an `_allCards` registry. It exposes `Creatures`, `Players`, `Enemies`, and hook-listener enumeration. See [CombatState.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Combat/CombatState.cs).
- `PlayerCombatState` owns ordered Hand, Draw, Discard, Exhaust, and Play `CardPile` instances, Energy, Stars, pets, and the OrbQueue. The pile lists contain actual mutable `CardModel` objects. See [PlayerCombatState.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Entities/Players/PlayerCombatState.cs) and [CardPile.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Entities/Cards/CardPile.cs).
- `Creature` holds HP, Block, powers, side, creature identity, and its player or monster relationship. `MonsterModel` owns a move state machine, `NextMove`, a per-monster `Rng`, and the run RNG set. See [Creature.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Entities/Creatures/Creature.cs) and [MonsterModel.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Models/MonsterModel.cs).
- `Player` owns its Deck, relic instances, potion slots, player RNG streams, PlayerCombatState, character, and RunState reference. Card instances carry upgrade level, energy cost state, enchantment and affliction objects, temporary costs, and owner/pile relationships. Powers and relics have mutable model fields beyond their displayed ID and amount. See [Player.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Entities/Players/Player.cs), [CardModel.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Models/CardModel.cs), [PowerModel.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Models/PowerModel.cs), [RelicModel.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Models/RelicModel.cs), and [PotionModel.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Models/PotionModel.cs).

The existing Scry reader already observes more than the independent simulator consumes. `readPileState` reads the ordered draw, hand, discard, and exhaust lists, including card ID, upgrade level, enchantment, affliction, X-cost, current/default energy cost, and permanent/deck-version marker. It reads relic IDs. `readEnemiesState` reads creature HP, max HP, Block, power IDs/amounts, intent runtime class, rendered label, and the public repeat count where present. The player snapshot reads energy, HP, max HP, Block, and powers. Relevant implementation: [readers.ts](../src/main/scry/readers.ts) and [models.ts](../src/main/scry/models.ts).

This means the following is accessible in principle through additional, version-specific Scry property/field reads, without invoking game methods:

| Internal value | Current reader status | Assessment |
|---|---|---|
| Complete ordered draw, hand, discard, exhaust piles | Already read as card identities and ordering | Accessible, subject to torn-read/completeness checks |
| Player HP, max HP, Block, Energy | Current player snapshot | Accessible |
| Player Stars and other combat resources | Not in current combat snapshot | Additional reads required |
| Enemy HP, max HP, Block, current powers | Current enemy snapshot | Accessible for current observed fields |
| Enemy move state machine and upcoming state | Only current intent class/label and attack repeats are read | Private state can be investigated, but a readable state is not an executable or complete move prediction |
| Power duration, tick flags, internal data | Current snapshot reads ID and Amount only | Additional per-power field reads and type-specific validation required |
| Relic instances and counters/state | Current reader reads relic IDs only | Additional reads required; a generic counter does not represent every relic's internal state |
| Potion slots and potion instance state | Not in current combat snapshot | Additional reads required |
| Card upgrades, costs, enchantments, afflictions | Several are already read | Additional reads required for other modifications and temporary state |
| Combat and monster RNG seeds/counters | Not in current snapshot | Additional reads required |
| Managers, hook subscribers, event delegates | Not currently read | Object references may be inspectable, but this does not isolate or safely clone them |

Scry's current wrapper is a memory/property reader. `ScryObject` delegates field access to the native object wrapper, and `GodotContext` exposes field reads. The connector does not expose a managed method invocation API or a safe delegate invocation boundary. Therefore hidden object reads are feasible, but reading a method, move delegate, hook, or event subscription does not provide a safe way to execute it. The reader runs in a separate utility process because native pointer faults can crash that process; that process boundary protects Reliquary, not the live game from mutation by a hypothetical in-process call.

### Clone and serialization findings

There is no whole-`CombatState` clone method in the inspected source. `CombatState.CloneCard` clones and registers one card only. `AbstractModel.MutableClone` starts with `MemberwiseClone`, then calls a model-specific `DeepCloneFields` and `AfterCloned`. Those methods are local model policies, not a graph traversal with reference remapping. See [AbstractModel.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Models/AbstractModel.cs).

Concrete clone behavior exposes live-reference hazards:

- `CardModel.DeepCloneFields` clones dynamic variables, energy-cost state, and enchantment/affliction models, but does not clear or remap its owner reference. `AfterCloned` resets presentation/event fields, not the owner graph. A clone of a mutable live card can therefore still point at the live Player and its live CombatState.
- `PowerModel.AfterCloned` clears its owner, but `Applier` and `Target` are creature references and are not cleared or remapped by the shown clone methods. A clone can retain live Creature references through those fields.
- `RelicModel.DeepCloneFields` clones dynamic variables. `AfterCloned` resets events and removed-state metadata, but does not clear or remap its owner Player reference.
- `PotionModel.AfterCloned` resets event/removal metadata, but does not clear or remap its owner Player reference.
- `MonsterModel` has per-instance RNG and move-state-machine fields, but its model clone path is not a clone of the Creature, CombatState, move machine, captured delegates, or run context.
- `Creature`, `Player`, `PlayerCombatState`, `CardPile`, `CombatManager`, and `RunState` do not expose a general deep-clone operation in the inspected source.

These are sufficient blockers for a safe POC. Even if each mutable model were cloned individually, their references would not be consistently redirected to cloned owners, creatures, cards, and managers. The `CombatState` constructor itself accepts existing Encounter, RunState, Modifiers, and MultiplayerScalingModel references. `AddPlayer` attaches the Player's existing Creature; it does not clone a Player. The `PlayerCombatState` constructor subscribes itself and its piles to `CombatManager.Instance.StateTracker`. Creating a second player combat state is therefore not a side-effect-free local operation.

There is a useful serialization facility, but it is not a restorable isolated runtime clone. `NetFullCombatState.FromRun` builds a multiplayer/checksum/rejoin DTO. It serializes creature HP/Block and power IDs/amounts; player energy/Stars, five pile contents, orb states, potion IDs, serialized relics, player RNG counters, and the run RNG set. Its `CardState` carries a serialized card, affliction ID/count, optional modified energy cost, and keywords. It does not serialize the object graph or provide a method that reconstructs a second runnable CombatState. The DTO omits, among other things, enemy move-state-machine state, arbitrary power lifecycle/internal fields, potion instance state, manager/event subscriptions, and the object-reference graph. See [NetFullCombatState.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Entities/Multiplayer/NetFullCombatState.cs).

The run save system can deserialize a run, and the multiplayer rejoin response pairs a serialized run with a `NetFullCombatState`. That is a recovery/network synchronization design, not a documented clone API. Reconstructing a second live RunState would still require safely constructing players, creatures, piles, powers, relics, potions, monster move state machines, hook listeners, and managers without attaching them to the live singleton context. No such isolated reconstruction path was found.

### Actual mechanics execution and global dependencies

The real game paths are not pure state transformations:

- Card play runs through `CardCmd.AutoPlay` and `CardModel.OnPlayWrapper`. It spends resources, calls card-specific `OnPlay`, moves cards between piles, invokes hooks, updates combat history, and checks hand/combat conditions. The path references `CombatManager.Instance`, `RunManager.Instance`, the action queue, choice context, and `NCombatRoom.Instance` for visuals and interaction.
- Pile operations subscribe/unsubscribe cards and piles through `CombatManager.Instance.StateTracker`. Shuffling consumes the supplied RNG and invokes `Hook.ModifyShuffleOrder`.
- Power application/removal invokes owner/power methods and global hook dispatch. Hook listener enumeration comes from the current CombatState, RunState, and mod subscribers.
- Potion use enqueues a game action and its wrapper waits on CombatManager, invokes hooks, uses combat scene nodes, records history, and checks the hand.
- Enemy turns run through the singleton CombatManager, execute each monster's current move delegate, update its move state machine and combat history, and use combat scene nodes.
- Damage and death paths include asynchronous hooks, action scheduling, visuals, history, and combat-end checks.

The `CombatManager` is a singleton with one current `_state`; `SetUpCombat` rejects setup when a state is already active. It owns a state tracker and history and coordinates turn transitions, action execution, checksum generation, and enemy turns. `PlayerCombatState` and combat piles register with that singleton tracker. `RunManager.Instance` owns the run/action executor/action queue synchronizers/checksum and replay services. Hooks enumerate models attached to the supplied state, but also include mod-provided combat-state subscribers. The game scene is referenced by `NCombatRoom.Instance`. These dependencies are not injectable per simulation branch in the inspected API.

Executing these methods against a copied subset is not safe. Some methods accept a CombatState argument, but they also consult singletons and shared services. A copied state passed into a live singleton manager is not an isolated sandbox. Calling a real card or enemy action against the live manager, even if the primary Creature/Card was cloned, could mutate live history, RNG, action queues, event subscriptions, run state, visuals, or live entities through retained references.

### RNG and reproducibility

The game uses multiple named RNG streams rather than one combat-only generator. `RunRngSet` owns independent streams for shuffle, combat card generation, potion generation, card selection, energy costs, targets, monster AI, niche generation, and other run systems. Players also own separate `PlayerRngSet` streams. Each `MonsterModel` has a per-monster `Rng` and a reference to the run RNG set. The source exposes seed and counter and serializes run/player RNG sets as seed plus per-stream counters. See [Rng.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Random/Rng.cs), [RunRngSet.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Runs/RunRngSet.cs), and [PlayerRngSet.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/64ed626b7ec9692bc54536ed0ae88722270c28da/Slay%20the%20Spire%202/src/Core/Random/PlayerRngSet.cs).

A new `Rng(seed, counter)` can reconstruct the stream position for the ordinary one-draw methods represented by the counter. However, the inspected implementation's counter increments once per public call, not once per underlying `System.Random` draw. Gaussian methods can consume multiple `NextDouble` calls per counter increment, and `NextGaussianInt` consumes random values without incrementing the counter. Replaying `Counter` calls with `_random.Next()` therefore cannot generally reproduce the exact internal PRNG state after every supported RNG method. The RNG serialization is useful for game synchronization, but it is not a proof of branch-identical RNG state for arbitrary mechanics. Exact cloning would need either a verified PRNG-state snapshot or a complete audit/replacement of all RNG consumption patterns, including per-monster RNGs and modded consumers.

Copying the draw pile alone is not enough. Shuffles and random card effects use named streams and may run hook-based shuffle modifications. Multiple hypothetical branches would need independent copies of every relevant stream, including monster-local streams, and an exact draw-count contract. The current source does not establish that guarantee for all RNG methods.

### Architecture comparison

| Criterion | A. Independent simulator with full observations | B. Hybrid state projection and verified game helpers | C. Full game-engine sandbox |
|---|---|---|---|
| Accuracy | High only for explicitly modeled mechanics; hidden state removes observation gaps | Potentially highest for helper methods proven pure and state-local | Theoretical highest if the entire runtime graph and services are isolated |
| Complexity | Moderate and bounded by supported mechanics | High, with explicit boundaries between projected state and engine helpers | Very high; requires cloning/rebinding the entire run/combat runtime |
| Performance | Predictable and cheap | Depends on projection and helper costs | Likely heavier due to duplicate models, hooks, action processing, and setup |
| Version compatibility | Rules and readers need updates, but failures can be contained | Tight coupling to private fields and exact game method signatures | Extremely tight coupling to internals, singleton layout, scene and action systems |
| Hidden state | Available if Scry reads are extended | Available in projection and internal helpers | Available |
| RNG reproducibility | Can use explicit branch-local RNG with documented semantics | Possible only for audited helpers and reproducible branch-local streams | Not established by current seed/counter serialization for every RNG method |
| Live mutation risk | Low if state is immutable/branch-cloned plain data | Medium to high unless every helper is proven pure and reference-safe | Unacceptable with current singleton and clone behavior |
| Arbitrary card/relic interactions | Requires reimplementation | Some supported game logic can be reused; global hooks remain blockers | In principle, but mod hooks and global dependencies must also be isolated |

**Recommendation: B as a long-term research direction, A as the production fallback today.** Extend the reader to capture complete hidden state where the data is stable and useful, then construct a plain-data, independently cloned simulation projection. Reuse only small game helpers that are proven pure, deterministic, and independent of global managers, scene nodes, live model references, and event dispatch. Do not invoke arbitrary card, relic, power, potion, or enemy execution methods. Keep the existing independent simulator as a fallback and reference implementation. C is not viable without a game-side sandbox API or a substantial refactor that makes run/combat managers, hooks, RNG, and action execution instance-scoped.

### Proof of concept decision

No POC was implemented and no hypothetical game action was executed. The clone paths demonstrably retain or do not remap live references, and player combat state construction subscribes to the singleton CombatManager tracker. The engine's execution methods also use global managers, action queues, hooks, and scene nodes. A test that modified a purported copy would not establish isolation because the object graph itself cannot currently be constructed and audited as independent. Attempting to do so would violate the live-game integrity requirement.

### Required blockers before any engine-backed POC

1. A game-side factory that creates a complete isolated RunState and CombatState graph with explicit reference remapping for players, creatures, cards, piles, powers, relics, potions, orbs, monsters, move state machines, modifiers, and encounter state.
2. Instance-scoped CombatManager, RunManager/action executor, history, state tracker, choice context, and hook dispatch. No singleton lookup may resolve to the live game context.
3. Explicit isolation of mod-provided hook subscribers and event listeners. Either clone them with supported contracts or disable and mark affected mechanics unsupported.
4. An exact RNG snapshot/restore contract covering run streams, player streams, monster-local streams, and all methods that consume random values.
5. A headless execution mode for card, potion, damage, death, pile, turn, and enemy actions that does not require live Godot scene nodes, animation waits, VFX, audio, or multiplayer synchronization.
6. Automated graph-identity checks and before/after fingerprints for all live entities, piles, powers, relics, potions, managers, events, and RNG streams. A branch must be created isolated from the start; restoring the live game after execution is not an acceptable substitute.


## Phase 5: expanded internal-state extraction

### Source and compatibility boundary

The reader changes in this phase are pinned to the same community decompile inspected in earlier phases, commit [64ed626b7ec9692bc54536b0123fc3cb580c28da](https://github.com/Hexpion/Slay-the-spire-2/tree/64ed626b7ec9692bc54536b0123fc3cb580c28da). Card enum/cost plausibility bounds in the Scry reader are documented against game build v0.113.1. This is not an official compatibility contract, and no live game session was available here to verify every field against the user's installed binary. Treat all private-field/property names as version-specific and keep per-field read failures nullable or incomplete.

### SpireNet host profiles: public and public-beta

The SpireNet v1.1 host source now has separate exact-source adapters for the two game branches:

- **Public / stable:** STS2 v0.111.1, commit \`cc1f9462\`, Windows x64 \`sts2.dll\` SHA-256 \`3fb1fa1bf0249087b706a5d0f062a60579e2f5b08df4ee477ddd6f2607f654d5\`. This build predates The Fool, Dread, and Blitz. Its adapter removes the Fool melody/pronoun reads and replaces Dread/Blitz-specific branches with the stable Standard-mode behavior.
- **Public-beta:** STS2 v0.115.0, commit \`5b7e59a8\`, Windows x64 \`sts2.dll\` SHA-256 \`395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0\`. Its adapter replaces the removed \`MelodyCmd.PlayedThisTurn\` calls with \`MelodyCmd.Walk(player, null).Held\`.

The build script selects the adapter from the installed \`release_info.json\`, then verifies the exact commit and DLL SHA-256 before building. Unknown versions and mismatched binaries remain fail-closed. The host assembly guard, the host replay preflight, Reliquary's typed-replay request, and the main-process replay gate all use the same selected version/commit pair.

**One packaged host is for one installed game branch.** Run \`npm run headless:prepare\` with the intended branch installed, then package Reliquary. Switching between public and public-beta requires running that build again against the new game installation and repackaging; a host compiled against one branch is not treated as compatible with the other.

The other API changes listed in SpireAdvisor's later v0.115 adaptation (\`ConductorsBaton._triggeredCompletions\`, \`YahPower\`, \`DamagePreviewTiming.Immediate\`, and \`ValueProp.IsAoe\`) are not referenced by the older SpireNet v1.1 source base used here, so they are not copied speculatively.

**Validation boundary:** CI downloads the exact SpireNet v1.1 source and checks that both branch-specific adapters and the typed-replay patches apply to their expected source anchors. CI also typechecks and builds the Reliquary app. It does not compile injected C# against either installed game assembly and does not run a live replay. \`npm run headless:prepare\` must be run on Windows with the selected matching game installation, .NET 9 SDK, and Python 3.10+; it verifies the DLL fingerprint, compiles the injected host, runs its boot/driver/shadow/observation self-tests, and stages the host in \`resources/SpireNet\`. The app installer only includes that host when this preparation step has populated the resources directory before packaging. Real combat replay/state matching still needs in-game validation.

### Newly captured state

- **Ordered card piles:** Scry now reads the model-owned `PlayerCombatState.DrawPile`, `Hand`, `DiscardPile`, `ExhaustPile`, and `PlayPile` `CardPile._cards` lists rather than reconstructing draw/discard/exhaust from UI pile containers. The arrays preserve list order. Each card includes a stringified live model address as `instanceId`, model ID, upgrade level, enchantment, affliction, permanent/deck-version marker, cycled flag, local cost, canonical cost, and tri-state X-cost semantics. The Scry helper can calculate local cost modifiers, but it does not invoke `CardEnergyCost.GetWithModifiers(CostModifiers.All)` and therefore cannot account for global combat cost hooks. The provider explicitly marks that value as not hook-complete; the independent adapter preserves it as `localCost` and leaves `currentCost` unknown unless a producer explicitly attests full hook coverage. Live Scry data does not make that attestation. No Scry wrapper or Godot object is sent to the renderer.
- **Pile completeness:** Draw and play now have independent count and composition availability, just like hand/discard/exhaust. A slot that fails to materialize is omitted from known identities while the native count remains separate, so the adapter computes an explicit unidentified count. The invariant remains `total = known identities + unidentified slots`. A complete ordered draw list is retained, including hidden identities.
- **Player resources and turn:** The snapshot includes current Energy, base `Player.MaxEnergy`, Stars from the combat state's stored `_stars`, HP, max HP, Block, current side, and combat round number. `MaxEnergy` is read from the Player property rather than `PlayerCombatState.MaxEnergy`, whose computed getter invokes a hook.
- **Powers:** Power IDs and amounts remain captured. The reader additionally captures the public `PowerModel.SkipNextDurationTick` property independently. A failed lifecycle-field read does not discard an otherwise readable power identity/amount. If the power list itself is partial, the model preserves the readable prefix as an `incomplete` observation and the simulator refuses to treat it as complete.
- **Relics:** The snapshot now includes each relic ID and the generic instance fields `Status`, `StackCount`, `IsWax`, and `IsMelted`. Each field is independently nullable. This is not a generic serialization of relic-specific private state or proof that the relic's hooks are simulated.
- **Potions:** Potion slots are read in slot order, preserving empty slots as `id: null` when the slot itself was readable. A failed slot read is represented as incomplete, not as an empty potion slot. Only potion IDs and slot occupancy are captured, not arbitrary potion-specific mutable state.
- **Enemies:** The reader preserves `CombatState.Enemies` order, checks the list version before and after reading, assigns each observed creature a stringified model-address identity, reads the model ID, HP, max HP, Block, powers, and the current `MonsterModel.NextMove.StateId`. A failed CurrentSide or combat-activity read remains unknown rather than defaulting to Player turn or inactive combat. It does not read or invoke the move's action delegate. Intent lists now distinguish a successfully read empty list, a missing list, and a partially read prefix. A partial enemy collection makes the whole enemy observation unavailable to search rather than implying omitted enemies do not exist.

The inspected source confirms `PlayerCombatState` owns the five named `CardPile` instances, `Creature.Monster.NextMove` is a `MoveState`, `MoveState.StateId` is its identifier, and `PowerModel.SkipNextDurationTick` is a public property backed by a private field. The reader uses only property/field reads. It does not call game methods, invoke delegates, execute enemy moves, or mutate the live game.

### Identity and ordering semantics

Card instance IDs are the string form of the live model address. They remain stable while that model object remains alive, including when it moves between piles, and are useful for distinguishing identical copies in one snapshot. They are not persistent IDs across process restarts or after an object is freed; address reuse is possible. If a card address is unavailable, its instance identity remains unknown and it cannot produce a play action. Enemy lists with missing or duplicate instance identities are marked incomplete rather than assigned synthetic IDs. Enemy IDs use the same strategy for the lifetime of the creature. Model IDs remain separate from instance IDs.

The game source's draw operation reads `DrawPile.Cards.FirstOrDefault()`, so the adapter preserves index zero as the next draw position for this source revision. The independent `drawUnknownCards` operation now draws those known identities in order only when the entire draw pile is complete. If the list is partial, count is unknown, or a draw would require an unmodeled reshuffle, it returns uncertainty/unsupported without creating a successor. Branches clone the ordered arrays before movement, so one branch cannot consume another branch's cards.

### Observation quality and remaining unavailable fields

| State | Current representation | Remaining limitation |
|---|---|---|
| Draw/hand/discard/exhaust/play identities | Ordered arrays plus count, unidentified slots, completeness | A torn list is incomplete; no inferred positions for omitted slots |
| Card identity and core metadata | String instance ID, model ID, upgrade, cost, X-cost, enchantment, affliction, permanent/cycled flags | Other card-specific private fields and arbitrary temporary modifications are not exhaustively captured |
| Player Energy/MaxEnergy/Stars/HP/Block/round/side | Numeric observations with unknown on failed read | Other character-specific resources may exist and are not generalized |
| Power identity/amount/skip-next flag | Per-field knowledge; partial list is explicitly incomplete | Generic duration is not inferable from Amount for arbitrary powers; custom power data and hook effects remain unmodeled |
| Relic ID/status/stack/wax/melted | Per-instance generic fields | Relic-specific private counters, delegates, and hook behavior are not captured |
| Potion slots and IDs | Ordered slot list, known-empty vs occupied vs unreadable | Potion-specific internal state and effect semantics remain unavailable |
| Enemy order/identity/model/HP/Block/powers/current move ID | Ordered creature list and per-field knowledge | Full move-state machine, transitions, delegate body, targets, secondary effects, and future move RNG are not captured |
| Enemy intents | Known, unknown, or incomplete observation | Labels are diagnostic only; damage-per-hit remains unreadable without invoking hook-aware game methods |
| Orbs and pets | Not captured in this phase | Additional wrappers and field verification are required before modeling |
| RNG | Explicitly `unknown: exact-state-unavailable` | No exact branch-reproducible PRNG snapshot has been established |

The RNG model deliberately remains unavailable. Run streams, player streams, and per-monster RNGs are separate. The previously inspected seed/counter serialization does not reconstruct every internal PRNG state because random methods do not all consume the same number of underlying draws per counter increment. The new state model does not copy seed/counter pairs or pretend they are exact. No simulation branch advances a game RNG.

### Simulator behavior and support boundary

The simulator can now consume a complete ordered hidden draw pile for the existing draw operation. This is an observation capability, not a claim that card draw effects, shuffle hooks, reshuffles, generated cards, or arbitrary card/relic interactions are implemented. The captured play pile is currently preserved in state and cloned, but the supported card-play transition has not been broadened to claim full Play-pile lifecycle semantics. Enemy `NextMove.StateId` is diagnostic metadata only; it does not authorize execution or prediction of that move.

The adapter keeps partial observations explicit. Unknown intent lists no longer become known-empty arrays. Known-empty intents require a successful read that returned an empty list. Partial intent and power reads retain their successfully observed prefix under an `incomplete` observation, which cannot be treated as complete by action generation or simulation. Relic fields that fail individually remain unknown even when the relic identity list is complete. Potion slot gaps are never converted into empty slots.

### Highest-value remaining state gaps

1. Exact RNG state for run, player, and monster streams, including every random-consuming method.
2. Verified per-hit enemy damage and complete next-move action semantics without invoking the move delegate.
3. Full card mutable state and per-card temporary modifiers.
4. Relic-specific counters/state and verified trigger coverage.
5. Potion-specific state and effects.
6. Orb queue and pet state, including ordering and ownership.
7. Turn-lifecycle and pile-movement semantics for the captured Play pile, reshuffles, and end-of-turn card retention.

State availability must remain separate from mechanical support. No mechanic becomes supported solely because its IDs, counters, or state fields are now readable. Unsupported hooks, effects, and transitions continue to withhold deterministic successors. The independent simulator remains isolated from Scry objects and live game references.



## Optional power lifecycle observation

Power-list completeness is determined by the list version, exact count, and each power's identity and amount. `SkipNextDurationTick` is an optional lifecycle observation: if Scry cannot read it for an individual power, the snapshot preserves `null` and does not misclassify the entire player power list as incomplete. The headless comparison checks that flag only when Scry observed a boolean. Unknown power IDs still remain unsupported by the simulator's verified mechanics registry; this change does not invent power behavior or weaken list completeness.

The reader logs the exact player/enemy power slot and failed member when identity, amount, list access, or list stability fails, so a future real power-list problem has an actionable diagnostic.


## v0.115 enemy identity correction

Enemy identity must come from `Creature.Monster.Id.Entry`, not `Creature.ModelId.Entry`. In the v0.115 game model, `Creature.ModelId` is a computed getter that returns `Monster.Id` for enemies (or the character ID for players). The native Scry memory reader reads fields and auto-property backing members; it does not execute that computed getter. The reader now follows the stored `Monster` reference and reads the inherited `AbstractModel.Id` value directly. Failures are reported once per enemy instance and cleared when identity becomes readable.

## v0.115 reader and diagnostics follow-up

The Scry power reader now reads PowerModel's `_amount` and `_skipNextDurationTick` backing fields because inherited getters are not reliably exposed on concrete subclasses such as RavenousPower. MonsterModel.NextMove falls back to its generated auto-property backing field when inherited property lookup fails. Power identity, amount, and complete-list checks remain strict.

Identical power-reader failures are logged once and emitted again only if the failure changes or the read recovers. Enemy-state rejection identifies the exact missing field. Local-player resolution falls back to the sole player only when exactly one player is present; multiplayer seat identity is never guessed.


## Embedded Run Intelligence and current-state replay refresh (0.10.49)

The live Combat Advisor embeds the Run Intelligence "Cards to look for" rankings below its empty combat-sequence state, reusing the same card-art rows, synergy/top-card grouping, scores, and hover/focus card preview. These remain deck recommendations, not claims that a card is currently playable.

SpireNet verification/search is keyed to the current ordered replay prefix and normalized live combat state. If a card play, draw, turn transition, or enemy update arrives while a branch search is running, the previous result is suppressed, the latest snapshot is queued, and a fresh isolated replay/search starts when the current request finishes. Card-play replay decode failures identify the specific unavailable network-action field. A nullable target ID remains valid for non-target card plays.


## Visual SpireNet sequences and transient reader messages (0.10.50)

When SpireNet has a verified recommendation, the former empty-sequence area now shows the full recommended order as card-art tiles, with numbered steps, upgrades, targets, alternatives and a hover/focus details preview. The text-only action/sequence/alternative labels are removed from the engine status header. The embedded Run Intelligence mini-panel and its Combat Advisor data props have been removed; the standalone Run Intelligence panel remains unchanged.

Scry memory-access failures explicitly classified as transient are now logged as informational retry messages rather than ordinary warnings. The native reader already retries these reads, preserves the most recent good core snapshot briefly, and resets its consecutive-error streak on a successful poll. Non-transient read failures remain warnings and continue to be recorded in telemetry.


The limited rule-based fallback remains available only in the stub/demo mode. Live combat no longer presents that estimate as a substitute sequence when SpireNet is preparing, rejected, or has no engine-backed recommendation. In those states the card area stays empty and the engine's exact replay or state-match detail remains visible.


## Complete legal actions, status-effect ranking and explicit targets (0.10.52)

SpireNet's combat handler builds legal plays by iterating the live hand and asking the game's own card legality methods. The same decision list includes targeted card plays, usable potions, potion discards, end-turn actions and card-selection prompts. The engine executes those actions using the pinned Slay the Spire 2 assemblies; Reliquary does not maintain a separate whitelist of cards for this search path.

The recommendation evaluator previously valued immediate damage, survival, block and retained potions, but did not value the resulting power/debuff stacks. This could undervalue zero-cost utility cards such as Neutralize even though they were legal and fully simulated. The search now scores effective enemy debuffs (including Weak), player/ally buffs and debuffs, and uses a much smaller potion-retention tie-breaker. It also evaluates every legal first action before spending its remaining bounded budget on deeper branches.

Recommendation steps are structured records rather than parsed text labels. Each step retains its action kind, selected card or potion, target name and side, self-target information, and card-selection context (for example, hand discard, deck removal, transform, upgrade or enchant). The overlay renders those as PLAY / USE POTION / DISCARD / REMOVE / UPGRADE / TRANSFORM / ENCHANT steps and shows explicit ENEMY, ALLY, SELF or area targets. Potion artwork is not inferred from card artwork; potion steps use their actual potion identity.
