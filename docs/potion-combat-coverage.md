# Potion combat coverage — v0.115.0

This is a source inventory and regression backlog, not a certificate that all potion outcomes work in the live game. Pin: [v0.115.0 build 27301894](https://github.com/Flaaax/STS2-source/commit/838dbced3bf16b02201c549e485af8ba032b5f57), Reliquary PR22 base `de19276850cd5bf29b4e7e6cc6fc293c9dc9d326`.

## Catalog boundaries

[ModelDb](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/ModelDb.cs) aggregates all character/shared pools. [PotionFactory.GetPotionOptions](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Factories/PotionFactory.cs) limits random drops to unlocked character/shared options. The normal reward pool is **63** (45 shared + 3 per 6 classes); three event potions and one token make **67 non-mock, non-deprecated models**. ModelDb additionally includes the historical `DeprecatedPotion` placeholder and test-only `MockDiscardAndAddShivsPotion` (69 total across these pools). These two are excluded from playable coverage.

- [Shared pool](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/PotionPools/SharedPotionPool.cs)
- Class potion pools delegate to [Ironclad4](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Timeline/Epochs/Ironclad4Epoch.cs), [Silent4](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Timeline/Epochs/Silent4Epoch.cs), [Defect4](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Timeline/Epochs/Defect4Epoch.cs), [Regent4](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Timeline/Epochs/Regent4Epoch.cs), [Necrobinder4](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Timeline/Epochs/Necrobinder4Epoch.cs) and [Fool4](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Timeline/Epochs/Fool4Epoch.cs).
- [Event](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/PotionPools/EventPotionPool.cs), [token](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/PotionPools/TokenPotionPool.cs), [deprecated](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/PotionPools/DeprecatedPotionPool.cs), [mock](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/PotionPools/MockPotionPool.cs) pools.

Every potion effect below was checked against its class in [pinned potion sources](https://github.com/Flaaax/STS2-source/tree/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Potions). Names are the source class names, not guessed localization. Amounts are canonical, before game hooks. Unless marked otherwise, usage is CombatOnly and target is AnyPlayer. Flags identify *tests to run*, not independent proof of outcomes.

**Regression categories:** P = ordinary player/enemy power, HP, block or energy; T = deferred hooks/end or next turn, temporary lifecycle; C = actual selected combat-card identities; I = indexed generated option; G = card generation/upgrade/identity; R = RNG/shuffle; K = local cost lifetime; X = nested automatic play/exhaust/discard/replay; S = class-specific state; B = belt/automatic consumption. Multiple categories may apply.

### Shared (45)

| Source model | Canonical effect | Target / regression |
|---|---|---|
| AttackPotion | Choose 1 of 3 distinct unlocked attacks or skip; chosen card free this turn, add to hand | I/G/R/K |
| BeetleJuice | Shrink 4 (30% damage reduction) | AnyEnemy; P/T |
| BlessingOfTheForge | Upgrade each upgradable card in hand | G |
| BlockPotion | Gain 12 unpowered block | P |
| BottledPotential | Move hand into draw pile, shuffle, draw 5 | R/G |
| Clarity | Draw 1, plus extra hand draw on next 3 turns | G/T |
| ColorlessPotion | Choose 1 of 3 unlocked colorless cards or skip; free this turn, add to hand | I/G/R/K |
| CureAll | Gain 1 energy, draw 2 | P/G |
| DexterityPotion | Gain 2 Dexterity | P |
| DistilledChaos | Autoplay top 3 draw-pile cards; no forced exhaust | X/R |
| DropletOfPrecognition | Select 1 draw-pile card to hand | C/G |
| Duplicator | Apply DuplicationPower 1 | X/T |
| EnergyPotion | Gain 2 energy | P |
| EntropicBrew | Fill open potion slots with random out-of-combat potion generation | Anytime; R/B |
| ExplosiveAmpoule | Deal 10 unpowered damage to all enemies | AllEnemies; P |
| FairyInABottle | Automatic death prevention, heal 30% max HP (at least 1), consumes itself | Automatic/Self; B/T |
| FirePotion | Deal 20 unpowered damage | AnyEnemy; P |
| FlexPotion | Temporary Strength 5 | P/T |
| Fortifier | Gain block equal to twice current block | P |
| FruitJuice | Gain 5 max HP | Anytime; P |
| FyshOil | Gain 1 Strength and 1 Dexterity | P |
| GamblersBrew | Select 0–all hand cards, discard then draw that many | C/X/G |
| GigantificationPotion | Triple next eligible powered attack damage | P/T/X |
| HeartOfIron | Apply Plating 7 | P/T |
| LiquidBronze | Apply Thorns 3 | P/T |
| LiquidMemories | Select 1 discard-pile card, free this turn, add to hand | C/K/G |
| LuckyTonic | Apply Buffer 1 | P/T |
| MazalethsGift | Apply Ritual 1 | P/T |
| OrobicAcid | Generate unlocked random attack, skill, power; free this turn | G/R/K |
| PotionOfBinding | Weak 1 and Vulnerable 1 to all hittable enemies | AllEnemies; P/T |
| PowderedDemise | Apply Demise 9 (unblockable damage at owner side end) | AnyEnemy; P/T |
| PowerPotion | Choose 1 of 3 unlocked powers or skip; free this turn, add to hand | I/G/R/K |
| RadiantTincture | Gain 1 energy and Radiance 3 (+1 energy after each next reset) | P/T |
| RegenPotion | Regen 5 | P/T |
| ShacklingPotion | Apply Shackling 7 (temporary enemy Strength loss) | AllEnemies; P/T |
| ShipInABottle | Gain 10 block now and next turn | P/T |
| SkillPotion | Choose 1 of 3 unlocked skills or skip; free this turn, add to hand | I/G/R/K |
| SneckoOil | Draw 7, randomize eligible non-X nonnegative energy costs 0–3 this turn or until played | G/R/K |
| SpeedPotion | Temporary Dexterity 5 | P/T |
| StableSerum | Retain hand for 2 turns | T |
| StrengthPotion | Gain 2 Strength | P |
| SwiftPotion | Draw 3 | G/R |
| TouchOfInsanity | Select 1 hand card with energy/star cost; free this combat | C/K |
| VulnerablePotion | Apply Vulnerable 3 | AnyEnemy; P/T |
| WeakPotion | Apply Weak 3 | AnyEnemy; P/T |

### Class (18)

| Class / source model | Canonical effect | Target / regression |
|---|---|---|
| Ironclad / BloodPotion | Heal 20% max HP | Anytime; P |
| Ironclad / SoldiersStew | Increment BaseReplayCount of every combat card with Strike tag | X/S |
| Ironclad / Ashwater | Select 0–all hand cards to exhaust | C/X |
| Silent / PoisonPotion | Apply Poison 6 | AnyEnemy; P/T |
| Silent / GhostInAJar | Apply Intangible 1 | P/T |
| Silent / CunningPotion | Create 3 upgraded Shivs in hand | G/X |
| Defect / FocusPotion | Focus 2 | P/S |
| Defect / EssenceOfDarkness | Channel Dark Orbs equal to queue capacity, including overflow evocations | S/X |
| Defect / PotionOfCapacity | Add 2 orb slots | S |
| Regent / StarPotion | Gain 3 stars | S |
| Regent / CosmicConcoction | Generate 3 distinct random upgraded unlocked colorless cards | G/R |
| Regent / KingsCourage | Forge 15 | S/G |
| Necrobinder / PotionOfDoom | Apply Doom 33 | AnyEnemy; P/T/S |
| Necrobinder / PotOfGhouls | Create 2 Souls in hand | G/S |
| Necrobinder / BoneBrew | Summon 15 | S |
| Fool / PrecisionPotion | Apply Aim 21 | P/T/S |
| Fool / BottledSong | Generate one unlocked random card per Wah/Cho/Ki tag if available, free this turn | G/R/K/S |
| Fool / CrystallineEuphoria | Create 3 Joy, fill remaining hand space with Sadness | G/S |

### Event and token (4)

| Source model | Canonical effect | Target / regression |
|---|---|---|
| Ambergris | Heal 50% max HP; in combat grant ExtraTurnPower 1 | Anytime; P/T |
| FoulPotion | In combat, deal 12 unpowered damage to *all non-pet creatures*, including the player, despite AllEnemies targeting; outside combat custom merchant/fake-merchant behavior | Anytime; AllEnemies in combat, TargetedNoCreature outside; P/T/B |
| GlowwaterPotion | Exhaust all current hand cards, then draw 10 | X/G |
| PotionShapedRock | Deal 15 unpowered damage | AnyEnemy; P |

## What is actually verified

PR22 compares ordered potion IDs (including empty slots), HP/block/resources, all ordered card piles and card identity/upgrade/cost/modifier observations, powers/amount/skip-duration flags, relic state and class-specific observations where available. Host legal actions carry the real slot, potion ID, target type/creature, and strict target matching rejects a different enemy, a mismatched player or ambiguous slot. RNG is recreated from checkpoint and actions, not independently read from native memory. Individual power hooks and deferred outcomes are game-engine behavior, not hand-coded potion damage estimates.

The existing PR22 Attack Potion fixture exercises the actual native reader contract and ordered replay accumulator on generated Index option/skip and retries. The current patch extends this to nullable potion target IDs (see below). Fixtures are synthetic and do not replay all 67 real potion outcomes, establish the game's live native wrapper shape, or validate multiplayer (the shadow host is scoped to the supported single-player replay).

[CardSelectCmd](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Commands/CardSelectCmd.cs) manually serializes generated option `FromIndex` (line 110, type 6, skip -1), pile cards `FromMutableCombatCards` (line 343, type 2), and hand cards `FromMutableCombatCards` (line 695, type 2; discard delegates to hand). Do not infer the choice union arm from the potion ID. Empty and one-card selection can auto-resolve with no manual choice. The actual generated option order is important; reordered draw UI must use combat identity, not visual index.

## Nullable potion targets — source-contract regression and fix

[NetUsePotionAction](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/GameActions/NetUsePotionAction.cs) serializes independent `uint? targetId` and `ulong? targetPlayerId`. [UsePotionAction](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/GameActions/UsePotionAction.cs) can populate both for a player, only creature ID for an enemy, or neither for a nontargeted effect; `PotionModel.EnqueueManualUse` may resolve a valid nonexplicit self target. CLR values may be unboxed, null, or represented by explicit `hasValue/value` members (the same recognized nullable contract as the choice decoder).

The real PR22 `readCombatReplay` fixture failed at event 0 for an explicitly absent nullable wrapper. New reader logic accepts only explicit null or exact false wrapper as absent; an explicit true wrapper must contain a valid primitive. Missing, undefined, malformed, overflow, unsafe Number for ulong, or unreadable fields are incomplete and do not advance the replay cursor; decimal-string/bigint unsigned 64-bit player IDs retain full precision and zero is preserved. Diagnostic names the exact field. Existing host target matching is unchanged; transport does not infer a target from the potion's ID or type. Tests cover no-target, enemy-target, self-target, wrapped true/false, zero, ulong maximum, malformed/unknown types, and retry after an incomplete event with no fabricated action. These tests are evidence for the source-defined wrapper contract, not evidence that the game currently emits a boxed nullable in live Windows memory. The original, separately reported Attack Potion event 1 choice result needs a live reproduction if it persists.

## Prioritized remaining live tests and parity gaps

1. **SoldiersStew exact replay count.** [SoldiersStew.cs](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Potions/SoldiersStew.cs) increments each actual Strike-tag card's `BaseReplayCount`. [CardModel](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/CardModel.cs) holds exact `_baseReplayCount` (permanent combat) and `_extraReplayThisTurn` (temporary), then combines them with enchantment via `GetEnchantedReplayCount`. PR22 had neither field in native card observation/host comparison/snapshot: equal identity, energy and upgrade are insufficient. Verify exact private integer getter, compare each ordered instance independently, test 0/1/repeated increment, temporary turn reset, replay-enchanted Strike and newly added copies.
2. **Choice families:** Attack/Colorless/Power/Skill for each class and 0,1,2,-1; duplicate-instance Droplet/Liquid and multi-select/zero Gambler's/Ashwater; Touch of Insanity eligibility including Regent star costs. Retry incomplete choice; never reinterpret an Index as a combat-card ID or vice versa.
3. **Costs and RNG:** Snecko Oil random 0–3, non-X/nonnegative predicate, this-turn-or-played expiry; generated free-this-turn both energy and stars; Touch lifetime whole combat; Bottled Potential reshuffle, Orobic/Concoction/Bottled Song generated IDs, Entropic Brew's belt mutation and different RNG stream; validate actual outcomes, not just slots/ID.

   The repaired host records the engine's base energy cost and its ordered local modifiers in decision identity, including amount, type, expiration flags and reduce-only behavior. This distinguishes equal current costs with different pending cleanup on play or turn end. Scry still independently compares the observed current local cost. Native expiration parity and potion-specific live outcomes remain unverified. The source contracts [CardEnergyCost](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Cards/CardEnergyCost.cs), [LocalCostModifier](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Cards/LocalCostModifier.cs) and [expiration flags](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Cards/LocalCostModifierExpiration.cs) match the relevant fields in the prior supported source pin. A host upgrade through **Repair SpireNet** is required for the new decision identity.
4. **Nested and deferred effects:** Distilled Chaos can trigger a selection or nested generated cards without direct user card action; Duplicator, Gigantification, Cunning/Shiv, Glowwater/Ashwater exhaust and Gambler discard can cause hooks. Track Clarity next-N draws (one per turn, not N on the next turn), Radiance energy renewal, retain, temporary stat removal, Demise, regeneration, poison, plating, ritual, intangible and Ambergris extra turn. Ordinary power counters are checked; nested engine hooks need end-to-end live evidence.
5. **Class state:** Dark channel with full queue and Focus interaction (not merely orb IDs), capacity; Forge/Sovereign Blade damage mutations; stars actual gain; Bone Brew first summon/resummon and Osty-aware target; Doom; Fool Aim/arrow consumption and melody plus Joy/Sadness generated order. Verify against each corresponding class-specific parity contract.
6. **Belt and target edge cases:** automatic Fairy is excluded from manual use in SpireNet v2.2. A verified surviving same-turn preview after a card play or potion use shows Fairy consumption when an occupied Fairy slot becomes empty and the belt contains fewer Fairies. This labels the observed inventory change without inferring revival HP. End Turn is not simulated in this preview; live enemy-turn revival and actual death prevention still need verification. Other cases include Foul Potion self damage and pet exclusion, AoE not treated as an enemy-selected target, duplicate potion IDs in separate slots, discard then Entropic replacement, in-combat Anytime versus out-of-combat checkpoint. Fruit Juice/Blood/Ambergris need actual max-HP/heal comparisons and respect native hooks.

No recommendation should claim a verified outcome merely because these source mechanics were cataloged or the decoder tests passed.

## Foul Potion and verified HP outcome (0.10.112)

The exact [v0.115 FoulPotion source](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Potions/FoulPotion.cs)
declares AllEnemies in combat but applies its engine damage command to all
non-pet creatures, including the potion owner's creature. Outside combat only
the separate merchant/fake-merchant path applies. Canonical damage is 12
unpowered; it is **not** a prediction of realized HP loss through hooks or Block.

The native replay still verifies the actual potion slot and target; no change
to the game or simulator. The preview consumes only HP reported by a
verified branch response (same-turn next decision or verified terminal combat
outcome) and retains the actual value if later policy inference fails.
Unavailable, unverified or non-same-turn observable outcomes remain unknown.
A verified wiped preview is labeled AVOID / Projected defeat, not NOW, including
an alternative line or a defeat past the visible first three steps. Policy
probabilities remain ranked as before; neither a partial alternative nor an
unverified outcome is claimed to be safe.

Production planner and static renderer tests use source-shaped engine response
fixtures, not fabricated damage arithmetic. The live potion throw and
merchant targeting remain untested. No new host changes beyond 0.10.111.

### Gambler's Brew optional multi-card selection

The [v0.115 potion source](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Potions/GamblersBrew.cs) chooses zero or more cards and then calls DiscardAndDraw using the selected list and its count. The [v2.2 host CardSelection frame](https://github.com/YuuLuo/spirenet/blob/v2.2/host/SpireHost.Driver.Combat/CardSelection.cs) exposes Skip only for its permitted empty choice, and ConfirmSelection for an eligible nonempty list requiring confirmation. Production policy preview now labels these actions Choose no cards and Confirm selection on CardSelect decisions, not on unrelated decision kinds. Exact choice row/fingerprint order, replay verification, and the legal action set are unchanged. A supplied-host-response regression verifies two selected cards followed by confirmation, and a separate empty path, plus opening-only labels. Live game confirmation, all-card selection, and resulting discard/draw remain unverified.
