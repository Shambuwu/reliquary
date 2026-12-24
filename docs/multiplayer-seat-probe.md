# Multiplayer seat probe

The Windows reader can sample multiplayer seat evidence on the pinned STS2
v0.115.0 build (release commit prefix `5b7e59a8`). Set
`SPECTRA_SEAT_PROBE=1` before launching a build with this patch. Samples go
to the local Logs tab with the `[seat-probe]` prefix. The flag is off by
default. The probe emits at most eight samples per active replay and 32 per
reader process, at least 750 ms apart. Each covers the latest 16 ordered
events at most; this is a window, so samples may overlap or omit events.

The [pinned game source](https://github.com/Flaaax/STS2-source/tree/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core)
defines the checkpoint roster in `Saves/SerializableRun.cs` and its ulong
identity in `Saves/Runs/SerializablePlayer.cs`. Live and checkpoint roster
identities must agree exactly, with unique members and a unique
`LocalContext.NetId`. The regular reader uses the same lossless UInt64
decoding for `Entities/Players/Player.cs` and `Context/LocalContext.cs`.
If the bridge presents an already rounded number, ownership stays
unresolved. Sole-player fallback requires an explicitly absent local ID
and a stable one-player roster. A second native read checks list order, revisions,
sizes, the replay/checkpoint fence and the local identity. Output uses
zero-based checkpoint ordinals only. `liveOrder` lists those ordinals in
live roster order. An unmatched or unreadable event identity is unknown.
An unavailable or malformed sample carries status only. A sample describes
already observed events and has no effect on the existing solo gate,
host, or recommendations.

## Consenting two-player Windows validation

With both players' consent, each player can fully quit Reliquary, launch
the patched build with `SPECTRA_SEAT_PROBE=1` in its launch environment,
and enter a fresh co-op combat. Use the Logs tab on each machine to check
that each machine reports its own different `localSeat`, and that it maps
a known action by each player to that player's ordinal. Where available,
perform one explicit player-target action and one player-target choice.
Confirm targets, increasing event indices within each sample, and that
Combat Advisor remains unavailable for multiplayer. Unset the flag and
relaunch to confirm the probe is silent. Keep the Logs local. Native
Windows observations and host/guest ordering still require this test.

A future advisor must advise only the uniquely identified local player,
use other players' observed actions as context, and stop predictions at
any remote human choice.

The production reader now uses lossless UInt64 NetIds (including the precise auto-property backing field when needed); unsafe rounded values, duplicate/incomplete rosters and known conflicts cannot select a player. The sole-player fallback does not authorize multiplayer advice. Synthetic tests include adjacent SteamID64 values which collide as ordinary JavaScript numbers, the outer failure of the nullable local ID, and a whitelist-only log projection. Live host/guest validation is still required.
