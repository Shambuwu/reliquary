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

## Implemented shadow worker path

SpireNet's `--shadow-serve` is now patched by `scripts/patch-spirenet-shadow-replay.ps1` during the pinned host build. The patch preserves SpireNet's existing integer-index/fair-play path when `exact_replay` is absent or false. Reliquary's exact path uses the live MCR event stream instead.

The injected path has these stages:

1. **Request validation.** `ShadowServe` requires `exact_replay=true`, an explicitly complete event array whose length matches `replay_event_count`, a matched save checkpoint, the pinned game version/commit, the initialized model-ID hash, and a complete expected live-state projection. Integer `replay_actions` cannot be mixed with typed `replay_events`.
2. **Replay bootstrap.** The one-shot `ShadowReplayBootstrapLifecycle` is registered in `HostSession`. It restores the MCR action, hook, choice and reward counters after the saved run is set up and before the run launches. The request-scoped header is cleared on completion and failure.
3. **Typed event replay.** The patched ShadowServe policy loop calls `ShadowReplayMapping` at each host decision. It maps card plays by model ID, live combat-card index and target; potion use/discard and end-turn/undo actions by their typed fields; and player choices against the host's actual `CARD_SELECT` candidates. It never creates an action outside the current legal-action list. Hook/resume events and the enemy-turn readiness marker are left to the actual game engine. Unknown or unsupported event types reject the replay.
4. **Decision-boundary verification.** When the complete MCR prefix is consumed, the driver captures a private `ShadowDecisionSnapshot`. `ShadowLiveStateMatcher` compares the restored game's round/side, player resources and powers, enemy identity/move/HP/Block/powers, ordered card piles and mutable card fields, relic counters/statuses, and potion slots against the complete Scry projection. Missing fields or mismatches reject the result. RNG streams are restored through deterministic checkpoint replay but are not independently observable through the Scry contract.
5. **Engine-backed branching.** The coordinator uses the returned legal-action list and stable action fingerprints. Each branch request replays the same checkpoint and MCR prefix, validates every indexed action against the fingerprint at that decision, executes it through the real game engine, and returns the next decision snapshot or a terminal combat result.

The typed choice adapter currently supports canonical-card, combat-card, deck-card and raw-index choices. Mutable-card choices are not decoded by the live Scry transport, and player-target choices are not supported by this single-seat adapter. Those cases fail closed. Do not treat a complete event prefix as sufficient evidence by itself: only a successful live-state comparison authorizes search.

## Application orchestration and planner

The main process connects the live reader, current-run save matcher, SpireNet process pool and overlay:

- It only submits a request after the accumulated replay and raw Scry poll refer to the same replay token/event count, the pinned game profile matches, the single-player checkpoint metadata matches the current save, and every required live state field/list is complete.
- [Revision-key profiling](headless-revision-profile.md): cache exact immutable replay prefixes, hash only new appended events when possible, and invalidate pending results on changed readiness or checkpoint content without relaxing any host proof.
- The initial `decision` request reconstructs the live decision boundary. A result is accepted only when the worker reports `status=decision`, `ok=true`, a successful live-state match and a decision snapshot.
- `CombatSearchPlanner.ts` then runs a bounded beam search over the host's real legal actions and successor snapshots. Defaults are a 9-second wall-clock budget, 112 visited nodes, beam width 10 and maximum depth 7. Search termination and confidence are surfaced; an approximate recommendation is not represented as a proof of optimality.
- The process pool serializes requests per worker and sends different branches to independent host processes. This avoids concurrent use of one process's game singletons. It is an architectural isolation boundary, not a substitute for empirical repeatability/branch-isolation tests.
- The overlay displays the SpireNet verification/search status, matched-field count, event count, recommendation, alternatives, explored depth and whether the search reached its configured budget. The legacy TypeScript rules planner remains a separately labelled limited estimate, not the authoritative evaluator when the SpireNet result is available.

The host pool is currently enabled on Windows when the packaged `resources/SpireNet/SpireHost.exe` and vocabulary are present. Other platforms report the headless engine as unavailable rather than falling back to an unverified executable.

## Build and validation boundary

Run the pinned build locally against the installed game:

    npm run headless:prepare -- --GameDir "C:\Program Files (x86)\Steam\steamapps\common\Slay the Spire 2"

The active build script validates `release_info.json`, the exact `sts2.dll` SHA-256, .NET 9 and Python before downloading SpireNet v1.1. It applies the version-specific replay patch, injects Reliquary's replay adapter, builds the host, runs the upstream boot/driver/shadow/observation self-tests, exports the vocabulary, builds the immutable distribution and verifies the packaged executable.

The GitHub workflow's SpireNet patch compatibility step downloads the pinned upstream source and runs the exact-source patch self-check. It does **not** compile the injected C# against the installed game assembly. The regular Reliquary typecheck/build/installer steps do not compile that injected host code either.

## Current implementation status

| Capability | Status |
|---|---|
| Read the live in-memory MCR replay | Implemented in Scry |
| Accumulate and validate the ordered replay event prefix | Implemented in the reader/provider; unsupported events remain incomplete |
| Associate replay with current-run save | Implemented as a metadata-level checkpoint match |
| Pin STS2 v0.113.1 and the full assembly fingerprint | Enforced by the local host build script |
| Inject replay bootstrap, typed event mapping and exact-replay behavior | Implemented in the SpireNet source patch |
| Consume typed MCR events in the ShadowServe decision loop | Implemented in the patch; host compilation/runtime still need local validation |
| Compare the reconstructed decision state with Scry | Implemented with fail-closed field/list comparisons; not yet validated against a live installation |
| Capture real legal actions and successor decision states | Implemented in the patched host source; not yet validated against a live installation |
| Execute candidate branches in separate host processes | Implemented in the coordinator/host pool; independent-branch behavior still needs empirical testing |
| Connect engine-backed search results to the overlay | Implemented in the main-process orchestration and overlay UI |
| Compile and run the pinned host against the installed game | Not verified in this environment |
| Validate actual combat traces and recommendation quality in gameplay | Not tested |

A green Reliquary app CI run is not evidence that the injected C# compiles or that live reconstruction works. Keep the PR in draft until the exact installed-game fingerprint passes, the host build and upstream self-tests complete, and real combat traces confirm reconstruction and independent branch behavior. Do not enable the headless integration on a different game build based only on its displayed version label.
