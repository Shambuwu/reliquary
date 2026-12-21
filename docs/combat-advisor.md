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

### Verified enemy intent damage

The current reader obtains each intent's runtime model class and `getIntentLabelText()`. The decompiled source mirror shows:

- `SingleAttackIntent.GetIntentLabel` uses `GetSingleDamage` as its displayed damage.
- `MultiAttackIntent.GetIntentLabel` uses the same `GetSingleDamage` per hit and supplies `Repeats` separately. The displayed per-hit value is not total damage.
- `AttackIntent.GetSingleDamage` invokes `Hook.ModifyDamage` for the local player and truncates the result to a non-negative integer. Therefore the recognized display value already includes the game damage hooks and must not receive another Strength/Weak/Vulnerable adjustment.
- `DeathBlowIntent` inherits single-attack display calculation, but its special move execution is not implemented here and remains unsupported.

The simulator accepts only `SingleAttackIntent` with a strict numeric label or `MultiAttackIntent` with a strict per-hit × repeat label. It strips formatting markup, not arbitrary localized prose. Unknown types, malformed labels, multi-intent compound actions, and DeathBlow execution are unsupported. The state adapter still marks the structured attack field unknown because it is not transported directly; the parser uses only the source-verified runtime class and its corresponding rendered label.

Source references: [AttackIntent.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/MonsterMoves/Intents/AttackIntent.cs), [SingleAttackIntent.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/MonsterMoves/Intents/SingleAttackIntent.cs), [MultiAttackIntent.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/MonsterMoves/Intents/MultiAttackIntent.cs), and [DeathBlowIntent.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/MonsterMoves/Intents/DeathBlowIntent.cs).

### Power lifecycle and unsupported mechanics

Power amount is not assumed to be duration. The model stores `duration` and `skipNextDurationTick` independently. The current reader captures only power ID and amount, so both lifecycle fields remain unknown for a live snapshot. Weak/Vulnerable expiration is simulated only when both values are known and consistent with the observed amount. A player-applied debuff can have `SkipNextDurationTick` set; the simulator honors that flag only when it is explicitly known. Applying or reapplying a supported power currently leaves lifecycle fields unknown because amount-given/received hooks and the final duration are not modeled.

Source references: [PowerCmd.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/Commands/PowerCmd.cs), [WeakPower.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/Models/Powers/WeakPower.cs), and [VulnerablePower.cs](https://github.com/Hexpion/Slay-the-spire-2/blob/main/Slay%20the%20Spire%202/src/Core/Models/Powers/VulnerablePower.cs).

Other explicit boundaries:

- Nonempty or unknown relic lists are not treated as inert; effects with unmodeled relic hooks are unsupported or uncertain.
- Cards with unknown or non-null enchantment/affliction data, X-cost cards, unsupported card IDs, and unknown card costs cannot create playable actions.
- Unknown powers or powers outside Strength, Weak, and Vulnerable stop affected transitions.
- End turn discards only a fully identified hand whose card definitions and unmodified discard behavior are supported. It resolves the currently displayed enemy attack and then stops at `awaiting-observation`. It does not create future intents, draw a new hand, or reset energy.
- Multi-enemy attack ordering is currently uncertain because the correspondence between `room.getEnemyNCreatures()` order and the game's execution order has not been verified. This is intentionally not approximated.
- Player death cleanup, non-attack enemy actions, DeathBlow execution, compound enemy moves, unknown enemy intent formats, reshuffles, random outcomes, and unsupported card/power/relic triggers are not simulated.

### Transition and event safety

A deterministic transition is returned only after every required input, action, operation, and effect resolves. An uncertain or unsupported result has no successor-state field. `SearchActionSet` distinguishes complete actions from partial diagnostic lists, while `StateTransition` has explicit `uncertain` and `unsupported` variants with no state. Search helpers reject both partial action sets and failed transitions as expandable successors.

The event queue is intentionally small: deterministic FIFO dispatch, stable listener ordering, a finite event budget, and explicit failure when a listener throws or loops. No speculative listener collection for every relic or power is included.

The source used for these checks is a decompiled community mirror, not an official compatibility guarantee. Runtime labels and hooks must still be checked against each supported game build. The simulator is not connected to the existing advisor and this phase does not implement Beam Search.
