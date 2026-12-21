# Combat advisor: authoritative headless backend

## Live checkpoint inputs already available in Reliquary

The live game already maintains a `CombatReplayWriter` in normal play. Reliquary reads its private `_replay` object through the existing Scry connection. It does not need to install a second game mod or ask the live game to write a file.

The existing read path is:

1. `models.ts` wraps `RunManager.CombatReplayWriter._replay`, its `SerializableRun` checkpoint and the replay event records.
2. `readers.ts` reads the replay header and bounded event deltas. It checks the replay token, event-list version and absolute event indexes so a torn list read is retried rather than accepted.
3. `readerProcess.ts` sends the raw replay delta through the existing isolated reader protocol.
4. `provider.ts` accumulates the ordered event stream and associates the current run save.
5. `currentRunSaveReader.ts` reads the game's current run save from the matching normal or modded profile. The save is associated with the replay by the run start timestamp and checkpoint metadata.

The shared renderer contract is `Sts2CombatReplayState`. Its `complete` flag is only true after the full event prefix has been read in order and the required header is present. This is a read-only input path and does not mutate live game state.

The reader currently decodes card plays, potion actions, end-turn / undo actions, potion discards, enemy-turn readiness, hook actions, action resumptions and several player-choice payloads. An unrecognized action, unreadable event or unsupported choice must keep the replay incomplete. The mutable-card choice payload is not yet represented by the public transport and is deliberately not treated as complete.

## Reconstruction constraints

A replay is not automatically a valid current-combat checkpoint.

- The game's replay checkpoint is captured at map-point entry, before the room/encounter has necessarily been created.
- Event-triggered combats may depend on an event option that the replay does not record. A replay which enters an event but does not start the combat is not a successful reconstruction.
- Single-player checksum tracking is disabled by the game. Do not rely on the replay's checksum list as a universal state-verification mechanism.
- Replay completeness proves that the recorded event prefix was read without gaps. It does not prove that a headless replay has reached the same state as the live game.
- The current save reader matches the replay and save using run-start time and checkpoint metadata. The headless host must still validate the restored run and compare its decision boundary with the live Scry snapshot.
- Card-selection choices require matching their result payload to the host's actual `CARD_SELECT` candidates. If a candidate cannot be matched uniquely, stop rather than choosing an arbitrary card.
- RNG, enemy move state, player and enemy powers, relic counters, potion slots, pile order, resource values, turn phase and pending action/hook state must all agree at the target decision. A partial match is not a usable state.

The only accepted outcomes for reconstruction should be an exact verified decision state or a structured rejection reason. Never repair mismatches with guesses.

## Headless engine

The chosen engine is the MIT-licensed SpireNet v1.1 host, because it executes the unmodified Slay the Spire 2 assembly in TestMode and already contains combat handlers, a deterministic engine pump, virtual time, network guards, replay tools, an observation encoder and a cross-platform shadow worker.

The initial source profile is pinned to:
- STS2 v0.113.1;
- game commit `d09d48e5`;
- `sts2.dll` SHA-256 `62ecbe91093e1fa862de4329aac865209dcb297804caf0f0520d92d8c0b4a9c3`.

Build from PowerShell:

    .\scripts\build-headless-host.ps1 -GameDir "C:\Program Files (x86)\Steam\steamapps\common\Slay the Spire 2"

The script downloads SpireNet tag `v1.1`, checks the installed assembly fingerprint and release metadata, applies a narrowly asserted correction to the v1.1 replay preflight (which otherwise still expects v0.113.0/`16ac0fe3`), prepares the game references, builds the host, exports the vocabulary/catalog and verifies the immutable distribution.

This repository does not include game binaries. The host build therefore requires the user's exact game installation and .NET 9 SDK. The bootstrap is not proof that the current installed game is v0.113.1; it deliberately refuses any other fingerprint.

## Shadow worker integration still required

SpireNet's `--shadow-serve` is the planned branch-execution interface. It restores a `SerializableRun` in a separate process, replays a prefix to a target decision, verifies the encoded state, executes a candidate and emits subsequent observations. It runs on Windows as well as Linux. Separate worker processes provide practical branch isolation on Windows.

The current SpireNet shadow protocol replays integer decision indexes and normally re-randomizes hidden state for fair-play search. The pinned build script now copies Reliquary's typed MCR mapping source into `SpireHost.Search`, copies the replay bootstrap into `SpireHost.Driver`, registers the one-shot lifecycle in `HostSession`, and patches `ShadowServe` with an `exact_replay` request flag that skips the fair-play resampler. Normal search behavior remains unchanged when the flag is absent or false.

The typed mapping source translates card actions using model ID, combat-card index and target NetId; potion and end-turn actions using their typed fields; and player choices against the host's actual candidate list. However, the current shadow worker still consumes `replay_actions` as integer policy indexes. The typed mapping is compile-included but is not yet called by the worker's replay loop, and the MCR event stream is not yet accepted by the worker protocol. Hook and resume events therefore are not yet coordinated through Reliquary's event cursor. Exact mode is a necessary host primitive, not proof that a live MCR prefix can already be reconstructed.

The worker must expose structured states and errors, and must be tested for repeatability and isolation: run the same prefix multiple times, compare decision-state observations, branch two different actions, and verify that neither branch changes the live game or its peer worker. Until those checks pass, the TypeScript simulator remains an explicitly limited fallback and must not label a result globally optimal.

## Current implementation status

| Capability | Status |
|---|---|
| Read the live in-memory MCR replay | Implemented in Scry |
| Accumulate ordered replay deltas | Implemented in provider |
| Match the checkpoint to current run save | Implemented, metadata-level match |
| Mark incomplete/unsupported replay input | Implemented; unsupported player-choice payloads still need transport work |
| Build the pinned SpireNet host | Script now injects the replay bootstrap, typed mapping source and exact-replay resampler switch; not run in this environment |
| Replay Reliquary MCR events in SpireNet shadow worker | Typed mapper source added and compiled by the host build script, but not yet wired to the worker protocol |
| Verify exact restored decision state against live snapshot | SpireNet hash check exists; Reliquary live-snapshot comparison and MCR-driven target state are not integrated |
| Branch candidate actions with independent workers | SpireNet infrastructure exists; Reliquary orchestration not integrated |
| Planner and overlay using authoritative successor states | Not implemented |

The next engineering target is the replay-to-shadow-worker adapter and exact-mode worker. Do not extend the independent TypeScript rules engine to duplicate the full game.
