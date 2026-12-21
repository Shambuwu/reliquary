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


## Phase 2 state-model foundations

Power amount is not a duration. The model now carries duration and
`skipNextDurationTick` separately, but the live adapter marks both unknown
because the current reader observes power IDs and amounts only. The game source
shows that Weak and Vulnerable tick duration on the Enemy side in
`AfterTurnEnd`; other powers may use different side/owner rules. No lifecycle
tick or expiration is simulated in this increment.

The game source distinguishes per-hit damage from total damage. A
`SingleAttackIntent` reports its one modified hit; a `MultiAttackIntent`
reports modified damage per hit and a repeat count. The current reader
transports only the intent model class and rendered label, not these structured
values. The new state model retains both raw fields and marks structured hit
data unknown. It must not infer damage from ambiguous/localized labels or
apply player damage modifiers a second time.

Player turn end has two phases before the side switch. Enemy turns execute in
enemy-list order, with combat-end checks after each enemy. These source facts
constrain the later enemy-turn simulator; no enemy-turn transition is added in
this increment. Unknown card identities remain unidentified slots and are not
playable actions.


## Phase 2 mechanics verification and conservative boundaries

The initial simulation operations are deliberately narrower than the existing
planner. Pile accounting retains the provider's observed total even when it
contradicts materialized identities, allowing the validator to report the
invariant violation rather than masking it. Unknown hand slots never produce
card-play actions; known card actions can coexist with an uncertainty diagnostic
for unidentified slots.

The decompiled game source shows that `PowerCmd.Apply` runs amount-given and
amount-received hooks and marks `SkipNextDurationTick` for debuffs applied to
the player. Existing powers are changed through `ModifyAmount`, which also
runs hooks. The current snapshot exposes neither these hook sources nor
duration-tick metadata. Accordingly, the model preserves duration and
skip-next-tick as unknown, reapplication invalidates stale lifecycle facts, and
power applications are rejected when player-side relic/power hooks are unknown
or outside the modeled subset.

Enemy attack intent code also distinguishes one-hit damage from total
multi-hit damage. The game applies `Hook.ModifyDamage` while calculating each
hit. The current Scry reader transports only the runtime intent class and
rendered label, not the structured per-hit damage or repeat count. The new
state model therefore stores raw intent observations while keeping structured
attack data unknown. No incoming enemy attack should be simulated from the
label alone; an enemy-turn transition must return uncertain until verified
per-hit data is present.

The independent simulator now has an isolated action executor and an enemy-turn
boundary. A card-play transition is deterministic only when the generated
legal-action set is complete and every operation/effect resolves without
unsupported hooks. If the hand is partial, the simulator returns uncertain even
when a known card appears in the partial action subset. End turn returns
uncertain with the current reader because enemy per-hit attack data is not
transported. The enemy-turn boundary also refuses to invent new intents or
power-duration ticks.

The existing planner section above describes its own legacy incoming-intent
parser. That parser is not an authoritative feed for the new simulator. The
new simulator requires structured per-hit damage and repeat count data, which
the current Scry reader does not provide. Do not equate numeric intent text with
verified damage semantics.

The source mirror used for these checks is a decompiled community mirror, not
an official compatibility guarantee. The simulator remains isolated from
`combatPlanner.ts`, `combatRules.ts`, and the overlay, and this work does not
connect it to the existing planner or introduce a Beam Search implementation.
