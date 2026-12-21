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

The adapter deliberately omits draw-pile identities and order, even though the legacy Scry transport may contain them for the existing Deck Tracker. It keeps draw count separately. Partially materialized hand, discard, and exhaust piles preserve every known identity plus an unidentified-slot count. Unidentified hand slots never generate `PlayCard` actions. The action generator may show known-card actions as a partial diagnostic set, but marks that set uncertain; the simulator and search contract refuse to expand it.

A draw creates only an unidentified hand slot. It never samples or invents a card identity. Unknown draw counts and unmodeled reshuffles stop the transition.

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
- The reader observes the displayed Weak/Vulnerable Amount, which is the countdown value, but deliberately does **not** read `SkipNextDurationTick`. That flag is internal lifecycle state, not player-visible information. Live Scry snapshots therefore leave it unknown.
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
