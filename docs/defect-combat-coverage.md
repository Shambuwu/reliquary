# Defect Combat Advisor compatibility — v0.115.0 source audit

## Ordered orb queue

The exact [Defect card pool](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/CardPools/DefectCardPool.cs)
contains 91 cards; v0.115 Defect has three base orb slots. The actual engine
already models orb actions. Before this change, the live-state matcher compared
piles, energy, stars, HP, powers, relics and potions, not the current orb
capacity or occupied slots. Different queues could therefore falsely satisfy
that specific projection.

The pinned source declares
[PlayerCombatState.OrbQueue](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Players/PlayerCombatState.cs)
and [OrbQueue.Capacity and private _orbs list](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Orbs/OrbQueue.cs).
[OrbCmd](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Commands/OrbCmd.cs)
clamps slots to ten, evokes the first orb when channeling into a full queue,
and can remove slots from the back. Zero capacity is legitimate (Bulk Up).
The reader uses the native Scry `get()` API, auto-property/backing-field names,
and `_orbs` list count/version plus capacity before/after fences. Occupied IDs
stay ordered (including duplicates); empty slots are implied by capacity.

- Complete, source-backed native reads are sent to the host and compared
  exactly. The root decision must also contain the matching queue proof;
  **Repair SpireNet** if the old host omits it.
- A genuinely unavailable native getter/list shape retains the existing
  replay-only advisor and visibly labels the orb queue as independently
  unobserved, until a real game validates the native layout. No zero/default
  orb values are synthesized. A torn, malformed, missing slot, or changed
  capacity after materialization is rejected until a stable poll.
- The [upstream SpireNet v2.2 state signature](https://github.com/YuuLuo/SpireNet/blob/v2.2/host/SpireHost.Core/Sim/StateSignature.cs)
  already hashes orb capacity and IDs. It omits mutable orb quantities:
  [DarkOrb._evokeVal](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Orbs/DarkOrb.cs)
  increases on passive activation; [GlassOrb._passiveVal](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Orbs/GlassOrb.cs)
  decays after each passive, down to real zero. The host decision JSON now
  includes those exact **host-only** base values so repeated-state signatures
  distinguish different charges. Native decimal wrappers are not yet
  validated; mutable orb charges are not claimed independently observed.
  Focus-modified display values are not substituted.
- Non-Defect readers are unchanged. Other characters can legitimately gain
  orbs (OrbCmd.Channel adds a slot for zero-base characters); global orb
  parity is a separate follow-up, not a claim that other classes lack orbs.

## Targeted regression backlog

All examples refer to the same pinned source, not a claim of a currently
reproduced failure. Actual host legal actions and strict replay remain in
control; do not special-case or skip events.

| Mechanic | Source-confirmed interactions to test |
| --- | --- |
| Orb capacity/order | Cracked Core, Runic Capacitor, Capacitor, Modded, Bulk Up; 0/3/10 slots, duplicate IDs, full/overflow, reorder, slots removed from back. Barrage hit count is occupied orbs; Synchronize counts different orb types. |
| Orb charges and Focus | Darkness, Shadow Shield, Consuming Shadow, Refract, Loop, Dualcast, Quadcast, Multi-Cast; Dark grows and evokes weakest target, Glass decays and hits all enemies, Plasma start-turn gain, Frost/Lightning end-turn; Focus, Hyperbeam, Biased Cognition, temporary Focus hooks. |
| Local energy cost and generated cards | Rocket Punch's AfterCardGeneratedForCombat discounts it until played; Modded grows cost; Adaptive Strike creates 0-cost copy in discard, White Noise and Creative AI generate powers, Turbo/Gunk Up/Fight Through add statuses; Trash to Treasure/Smokestack trigger generation hooks, Compact transforms statuses into Fuel. Preserve duplicates and identity, never match by visible hand index only. |
| Mutable card values | Claw._extraDamageFromClawPlays (decimal) buffs all Claw copies and re-applies on upgrade; GeneticAlgorithm._currentBlock and _increasedBlock (integers) grow. Genetic Algorithm now compares both exact integer observations per ordered instance (0.10.111); Claw’s decimal remains unobserved. See below. |
| Turn/power/history | FTL checks finished card plays, Echo Form counts first-in-series starts, Feral counts zero-cost attacks, Iteration checks statuses drawn, Helix Drill counts energy spent before current play, Voltaic counts prior Lightning channels. Same powers/piles alone do not prove all history-dependent effects. |
| Relic hooks | Metronome counts _orbsChanneled and _isActivating (triggers on 7; not generic StackCount); Emotion Chip checks prior unblocked damage; Gold-Plated Cables repeats passive triggers, Power Cell chooses random matching zero-cost cards before turn start. |
| Ordered choices | Hologram selects a discard-pile card, Scavenge exhausts a hand card, exact combat-card IDs not hand ordinals. Shared Toasty Mittens AfterPlayerTurnStart selects one hand card to exhaust then grants Strength; Gambling Chip first-turn optional multi-card discard/draw. Test optional empty, multiple identical cards and decisions created before the first normal combat action. |

The source-grounded mock exercises the production native reader and expected
projection, then the Windows self-check compiles the corresponding actual
host matcher and serializer against the same fixture contract. Local native
game/Windows host testing remains necessary, especially capacity changes and
auto-property/decimal-wrapper accessibility in the real v0.115 process.


## Genetic Algorithm block parity (0.10.111)

The exact [v0.115 card source](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Cards/GeneticAlgorithm.cs)
and [previous source pin](https://github.com/hongyipan152/STS2SourceCode/blob/d3db818409984371aa5582b94c55877ee2f72e3e/src/Core/Models/Cards/GeneticAlgorithm.cs)
define separate saved integers `_currentBlock` (initial 1) and `_increasedBlock`
(initial 0), exposed by public properties. On play, the card gains its current
Block, then increases both itself and its deck version (when present) by the
actual Increase variable, normally 3 or 4 after upgrade. The getter/setter
relationship is not used to derive one field from the other.

The original projection omitted both values, making otherwise identical card
instances with different Block values indistinguishable. The reader now samples
the pair twice, compares exact integers per ordered instance in every combat
pile, and rejects missing, malformed or changing native observations with a
card-slot diagnostic. The host compares actual typed properties and includes
both in decision-state identity; unknown native or host values are not
coerced, and an older host missing the observed fields prompts Repair.
Production fixture checks include duplicate order, valid zero, mismatch,
corrupt/missing fields, wrong host runtime type and changed snapshot identity.
Compiled C# fixtures are required on Windows CI; local Linux without .NET skips
them. No live native capture, actual combat desync or full Defect parity is
claimed. After installation, **Repair SpireNet**.
