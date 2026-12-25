# Silent replay choices and combat coverage (v0.115.0)

Combat Advisor retains separate legal selector rows for same-model copies.
SpireNet v2.2 can first merge candidates into classes. Its selection source
index addresses the resulting option list, and the selector resolves the next
member of that option. The index does not locate a card on the game screen.
The preview flags multiple matching options without claiming a position.
This applies after a verified replay. The original live nullable choice
result still needs a capture.

## Report and narrow change

A screenshot reported replay event 17 (`type=4`, `choiceId=0`, `choiceType=null`) after Survivor selected Defend. The earlier HookAction report motivated nullable/enum decoding in PR19. This patch distinguishes an unreadable result, its explicit `hasValue=false`, missing nullable `value`, and unreadable inner `type`; it does not invent an enum from the currently visible card. It also reads the actual `NetCombatCard` / `NetDeckCard` uint auto-property or its exact CLR backing name, checks the 16-bit serialized index, and applies the same validation to the card ID of a play action. The existing recognized scalar forms are reused; arbitrary wrappers, missing data and malformed values are rejected. No fallback to a hand slot, model ID, presumed card choice, or replay skip is used.

The active choice arm is read as a bounded .NET List, measuring size/version before/after a single backing-array walk. Missing/truncated/unstable lists cannot become an empty valid choice. A real stable empty list is valid for optional selection; zero is a valid instance or choice ID. The 4096-item limit is a reader safety bound, not a game rule. Other unsupported result arms remain unsupported. No host state-matching or decision validation is relaxed.

The Windows native wrapper and actual user's combat are not available in these tests. The native-wrapper-shaped fixtures exercise the production `readCombatReplay` and `CombatReplayAccumulator`, not a capture of live memory. If event 17 remains unreadable, its diagnostic now distinguishes the result member from its nullable envelope and inner type; no live fix is claimed.

## Exact game sources

Archived [v0.115.0 build 27301894](https://github.com/Flaaax/STS2-source/commit/838dbced3bf16b02201c549e485af8ba032b5f57):

- [Survivor](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Cards/Survivor.cs) grants block, invokes one hand discard selection, then discards.
- [CardSelectCmd](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Commands/CardSelectCmd.cs#L653-L733) uses `FromMutableCombatCards` for manual hand choices. Zero options or an automatic all-options selection do not emit a manual-choice event; don't synthesize one. Start-of-turn and ordinary card choices can use the same result arm.
- [CombatReplayEvent](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Multiplayer/Replay/CombatReplayEvent.cs) stores nullable `NetPlayerChoiceResult`; [result layout](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Multiplayer/NetPlayerChoiceResult.cs) and [enum](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Models/PlayerChoiceType.cs) specify canonical=1, combat=2, deck=3, mutable=4, player=5, index=6. Only the active union arm is meaningful.
- [NetCombatCard](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Multiplayer/NetCombatCard.cs) and [NetDeckCard](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Multiplayer/NetDeckCard.cs) use uint indices serialized with 16 bits. [NetCombatCardDb](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/GameActions/Multiplayer/NetCombatCardDb.cs) assigns distinct IDs to initial and newly generated instances; [PlayerChoiceResult](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/GameActions/PlayerChoiceResult.cs) explicitly notes the Survivor/generated Shiv timing case.

## Further live regression matrix (not proven by these reader fixtures)

| Scenario | Check |
| --- | --- |
| Survivor selecting one of two same-model Defends, or a generated Shiv | Preserve exact instance identity, zero ID, choice and resume ordering. |
| Acrobatics, Dagger Throw, Prepared+, Hidden Daggers | Draw or select multiple before discard; no guessed choice, preserve order. |
| Tools of the Trade / Gambling Chip / Gambler's Brew | Turn-start mandatory vs optional zero-to-many choices; the shared Gambling Chip relic only triggers at the first turn. Don't infer the reported Defect relic from this. |
| Sly Reflex, Tactician; Calculated Gamble, Storm of Steel, Master Planner | Discard hooks per card, draw, then autoplay Sly cards. `CardCmd.DiscardAndDraw` sequences these actions. |
| Blade Dance, Fan of Knives, Accuracy, Phantom Blades, Blade of Ink, Knife Trap | Generated instance IDs, dynamic Shiv targeting/keywords/damage, Inky enchantments, autoplay from exhaust. |
| Nightmare, Burst | Retain selected instance for later copies; repeated skills and nested choices. |
| Bullet Time, Pounce, Pinpoint, Up My Sleeve, Malaise, Skewer | Temporary/global energy modifiers, persistent reductions and energy-X. |
| Poison with Accelerant, Corrosive Wave, Envenom, Outbreak, Mirage, Snecko Skull | Poison ticks on affected side start, stack decline, damage/draw hooks and living-enemy poison totals. |
| Tingsha, Tough Bandages, Ring of the Snake, Ninja Scroll, Helical Dart, Twisted Funnel | Relic effects and phase ordering, randomized discard target, hand generation. |
| Grand Finale, Finisher, Murder, Well Laid Plans | Empty draw gate, history-sensitive damage, no hand flush. |

See the exact pinned game [Silent card pool](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/CardPools/SilentCardPool.cs), [discard command](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Commands/CardCmd.cs#L163-L205), [Tools of the Trade power](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Powers/ToolsOfTheTradePower.cs), [Gambling Chip](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Relics/GamblingChip.cs), [Shiv](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Cards/Shiv.cs), and [PoisonPower](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Powers/PoisonPower.cs).
