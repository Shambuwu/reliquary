# Necrobinder Combat Advisor compatibility — v0.115.0 source audit

The exact game source used for this analysis is [v0.115.0, commit 838dbced](https://github.com/Flaaax/STS2-source/commit/838dbced3bf16b02201c549e485af8ba032b5f57). The engine models combat actions; this change adds independent observations rather than simulating Osty in the overlay.

## Local pet observation

[Player](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Players/Player.cs) exposes its owned pet through combat state. [PlayerCombatState](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Players/PlayerCombatState.cs) retains `_pets` on death; [Creature](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Creatures/Creature.cs) carries owner, HP, max HP, Block and powers. [OstyCmd](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Commands/OstyCmd.cs) reuses the owner's existing pet or revives it, so zero HP is not absence. The new reader validates the local list and owner, and the host compares its own `player.Osty` rather than the first matching creature in the room. A precise unavailable accessor before any successful observation is labeled replay-only; a contradictory owner, missing/null entry or unstable list rejects verification. No guessed HP, ownership or prevention of incoming damage. Native fixtures verify observed absence, death, living pet, unreadable and inconsistent shapes; compiled host fixture is required on Windows CI. No live-game validation is claimed.

## Remaining regression matrix

| Mechanic | Source-backed cases to verify |
| --- | --- |
| Summon/ownership | Bound Phylactery, Bodyguard, Reanimate, Sacrifice (max HP), Unleash (current HP), Poke/Fetch/Flatten; first summon vs same-pet revival; multiplayer Legion of Bone and same-name pets. |
| Damage redirection | DieForYouPower reflects an alive owned pet and only qualifying attacks; do not subtract pet HP heuristically from attack forecasts. |
| Doom | Threshold equality/below/above HP, End of Days batch, Neurosurge self-Doom, Countdown random target, No Escape; verify side-turn timing and death effects. |
| Choice and transformation | Dredge multi-discard, Graveblast, Cleanse draw then exhaust, Seance multi-transform; exact duplicated instances and nullable continuation events. |
| Mutable card state | Transfigure changes selected card local cost and replay count; X-cost retains its X type. `_baseReplayCount` and `_extraReplayThisTurn` native int coverage and Sculpting Strike's lazily stored local Ethereal keyword remain open. |
| Generation and hooks | Soul generation into draw pile and history-sensitive Soul Storm, Death March, Flatten, Fetch, Banshee's Cry, Borrowed Time global cost hook, Melancholy, Necro Mastery and Soulbound reentrancy. |

Repair SpireNet for the updated host and validate against the exact supported game build before treating those cases as fixed.
