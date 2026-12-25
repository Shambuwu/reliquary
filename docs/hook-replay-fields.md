# HookAction replay fields (Regent report, 0.10.98)

A live screenshot on v0.10.97 reported “Retrying replay event 11 (type=2,
model=CombatReplayEvent) is incomplete or unsupported”. The visible hand
contained Strike, Defend, Falling Star, Slimed, Venerate and Defend; the card
identities do not establish which game hook was involved.

The archived v0.115.0 [CombatReplayEvent layout](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Multiplayer/Replay/CombatReplayEvent.cs)
and [writer](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Multiplayer/Replay/CombatReplayWriter.cs)
establish event 2's nullable unsigned player and hook IDs, and nullable
[GameActionType enum](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Entities/Multiplayer/GameActionType.cs).
The previous TypeScript casts did not decode native wrapper objects. The new
bounded normalization recognizes direct numeric primitives, Nullable<T>
hasValue/value and enum value__ via the existing native get() contract.
Zero is not null; explicit false wins over stale backing fields. A player
ID is lossless unsigned 64-bit decimal text, not an unsafe Number or
stringified object. Unsupported/missing values leave the replay incomplete.
Resume IDs and choice IDs use the same validated uint32 reader; the choice
result honors explicit nullable absence. No guessed card/choice, no skipping
event 11 and no host matcher relaxation.

A synthetic read/retry regression at absolute event 11 reproduces the precise
message against the old implementation; the settled wrapper now decodes and
the real accumulator retains the entire ordered prefix. Includes malformed
and absent fields, zero, nested enum, exact max-range owner, unknown enum,
resume and retry. Existing potion/choice fixtures also run. These are native
wrapper-shaped fixtures, not a capture of the user's live Regent game.
If live native memory does not expose a required field, the new message names
the missing field so the exact shape can be investigated. The separate
Survivor/Defect player-choice result issue still requires live validation.
