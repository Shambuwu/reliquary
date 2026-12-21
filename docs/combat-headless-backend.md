# Combat advisor: authoritative headless backend

## Live replay bridge

The first integration point is the game's own CombatReplayWriter, not a second TypeScript action recorder.

headless/replay-bridge is a small Slay the Spire 2 mod. It attaches after RunManager.InitializeShared has constructed the normal game systems, observes the public ActionExecutor.AfterActionExecuted and PlayerChoiceSynchronizer.PlayerChoiceReceived events, and asks the game's existing writer to flush replays/latest.mcr.

The bridge does not add, cancel, reorder, or change game actions. It writes the game's own replay file and a sibling JSON sidecar containing:
- game version and commit from ReleaseInfoManager;
- flush generation and reason;
- replay file length and modification time;
- whether the action executor and action queues were idle at the captured boundary;
- an explicit notice that event-triggered fights cannot be reconstructed from the combat replay alone.

The .mcr is overwritten by the game writer on the next flush. Consumers must read the .mcr and sidecar as a matched pair, verify the recorded file length and modification time, and retry if either changes during the read. The sidecar is metadata, not proof that the replay reaches the current live decision.

## Build and install

The initial bridge profile is pinned to the same game assembly as SpireNet v1.1:
- STS2 v0.113.1;
- game commit d09d48e5;
- sts2.dll SHA-256 62ecbe91093e1fa862de4329aac865209dcb297804caf0f0520d92d8c0b4a9c3.

Build from PowerShell:

    .\scripts\build-replay-bridge.ps1 -GameDir "C:\Program Files (x86)\Steam\steamapps\common\Slay the Spire 2"

Add -Install to copy the built assembly and manifest into the game's mods\reliquary_replay_bridge directory. Mod loading is an explicit user-controlled game setting. The game uses a separate modded profile/save root, which Reliquary already discovers when scanning run history.

The script refuses a different or unknown sts2.dll; it does not guess compatibility from release_info.json.

## Reconstruction constraints

The bridge creates a rolling file copy of the in-memory replay. It does not make the game replay a complete snapshot of every possible combat:
- the replay checkpoint is taken at map-point entry, before room creation/encounter rolls;
- an event that starts a combat is not recorded as a replay choice, so event-triggered combats require a different reconstruction path;
- single-player checksum tracking is disabled by the game, so checksum data may be absent;
- a flush after an action is a copy of the writer state at that callback. The bridge publishes an isQuiescent flag; consumers must refuse to treat a non-quiescent replay prefix as a decision state.

A headless worker must validate the replay's version, commit, model-id hash, checkpoint, and ordered event prefix. Before exposing a reconstructed state to search, it must compare the host's decision boundary with the live Scry snapshot. On mismatch, stale sidecar, unsupported room type, replay gap, or failed replay action, the state must be rejected rather than repaired heuristically.

## SpireNet host bootstrap

The headless host is built from the MIT-licensed SpireNet v1.1 source for the pinned game profile. Its replay preflight currently contains a v0.113.0/16ac0fe3 literal despite the boot profile being pinned to v0.113.1/d09d48e5; the bootstrap must patch and assert that exact replay preflight before build. The host still independently SHA-pins sts2.dll at process startup.
