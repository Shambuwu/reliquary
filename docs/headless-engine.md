# Headless combat engine

Reliquary pins [SpireNet](https://github.com/YuuLuo/spirenet) at v1.1
(commit \`ce90d109918d49ebfbe28785263a87fa56c891d8\`). This upstream revision
contains the production C# headless host, actual-game combat handlers, strict
network isolation, the observation encoder, and the cross-platform
\`--shadow-serve\` worker.

The pin is intentional. SpireNet v1.1 requires Slay the Spire 2 v0.113.1:

- \`sts2.dll\` SHA-256:
  \`62ecbe91093e1fa862de4329aac865209dcb297804caf0f0520d92d8c0b4a9c3\`
- release commit: \`d09d48e5\`
- .NET 9 SDK

Do not replace this pin with SpireNet main without updating and validating the
game compatibility profile. Reliquary's live game version must be fingerprinted
with \`npm run sts2:inspect -- --game-dir "<install directory>"\`.

## Build on Windows

Clone Reliquary with submodules:

\`\`\`powershell
git clone --recurse-submodules https://github.com/Shambuwu/reliquary.git
cd reliquary
npm ci
npm run sts2:inspect -- --game-dir "C:\\path\\to\\Slay the Spire 2"
npm run headless:prepare -- "C:\\path\\to\\Slay the Spire 2"
\`\`\`

The build script verifies the installed release metadata and the full SHA-256
fingerprint of `sts2.dll`, downloads the pinned SpireNet v1.1 source, applies
Reliquary's fail-closed replay adapter patch, prepares a local copy of the game
assemblies, creates the compile-time publicized assembly, applies the
v0.113.1 replay-preflight correction, builds SpireHost, exports the matching
card vocabulary, creates an immutable dist, verifies it, and copies the
verified dist into `resources/SpireNet` for packaging with Reliquary.

The `headless:prepare` npm command invokes this build. It reads
`STS2_GAME_DIR` when set, otherwise it checks the standard Steam install
location. The build requires the .NET 9 SDK and Python 3.10+.

The game binaries and localization bundle are prepared from the user's local
installation and are not committed to Reliquary. The script refuses an
unrecognized game binary rather than guessing compatibility.

## Worker protocol

The upstream \`SpireHost.exe --shadow-serve\` process accepts a 4-byte
little-endian length-prefixed UTF-8 JSON request. A \`shadow_run\` request
contains a serialized \`SerializableRun\`, the action-index prefix to replay,
and expected decision identity/hash fields. While a rollout is active, the
host emits length-prefixed frames: tag 1 is a binary OBS frame; Reliquary must
reply with a 4-byte little-endian action index. Tag 2 completes the request
with JSON status and an optional final OBS frame. The worker is cross-platform
and does not rely on Linux process fork.

This is the engine integration boundary, not yet a claim that Reliquary can
produce a verified \`save_json\` plus replay-index prefix from every live combat.
Normal map fights and event-triggered fights must be distinguished. Until a
snapshot hash matches, the host result must not be surfaced as an optimal
recommendation. The live replay reader and exact action-prefix reconstruction
are the next integration step.


## Reliquary host profile sidecar

The immutable SpireNet distribution directory contains only files recorded by its `dist.json` manifest. Reliquary's local `reliquary-profile.json` is written beside that directory, not beside `SpireHost.exe`; SpireNet verifies the complete directory on every process startup and intentionally rejects unmanifested files. The app reads the adjacent sidecar first and accepts the legacy in-directory location only for upgrades from older Reliquary builds.
