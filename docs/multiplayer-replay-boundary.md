# Offline multiplayer replay boundary

**0.10.118 beta (2–4 players):** the implementation now uses upstream SpireNet v2.2's
real MCR replay facility (including its multi-player event injection) in a
separate prefix mode. The earlier saved-lobby prototype described below was
superseded, not enabled. The prefix mode compares the original un-anonymized
checksum digests from the live MCR, then the native team/local projection.
For validated local card actions it reruns the prefix and applies one local
card in a separate headless replay. Only a settled same-turn result with
unchanged tracked run/player/monster/chaotic RNG is shown. No additional
human choice, teammate input, model win probability or full-turn outcome
is inferred. Tests are source and simulator contracts, not actual live co-op
certification. The beta now admits exactly 2–4 consistently observed players.


Run `npm run scry:replay:selfcheck`. The fixture exercises the production reader
and replay router with a synchronous simulator double. It never contacts a game.
The only exported operation consumes a complete prefix. A mismatch invalidates
the entire simulator instance, even if earlier messages have already executed.
Never reuse that instance. Prefix exhaustion does not authorize advice.

## Required host integration

* SpireNet v2.2 (192d5c65), RunDriver.cs around 538 restores saved solo runs.
  Around 705 the multiplayer branch instead uses CreateForNewRun, buffered
  HeadlessHostNetService and SetUpTest. The patched ShadowServe.cs calls
  ShadowReplayMapping.NextRelevantEvent, which requires a single local player.
  Keep that guard until a separate saved multiplayer driver is verified.
* Game 838dbced, Core/Runs/RunManager.cs. SetUpTest calls InitializeNewRun.
  SetUpSavedMultiplayer requires LoadRunLobby and calls IncrementNumReloads
  with saving enabled. SetUpReplay constructs NetReplayGameService. None accepts
  both an isolated headless host service and saved initialization without writes.
  A dedicated sandbox restore must preserve saved times, players, lobby,
  synchronizers and InitializeSavedRun semantics before Launch. Bind all five
  ShadowReplayBootstrap counters to the same checkpoint before entering the room.
  Verify the actual ordered restored players and live local identity. Prefer
  unchanged IDs. Synthetic IDs require verified translation of every save reference.
* MultiSeatRun.Client(seat) wraps nonzero seats. Map exact, unique host rows to
  simulator-only handles. Implement sendAction with VirtualClient.SendAction
  (potion use needs SendPotionUse queue semantics), sendChoice with SendChoice.
  Seat zero follows the host action path regardless of the human's seat.
  HeadlessHostNetService.Receive supplies the sender. Observe automatic events
  emitted by the engine including hook and resume messages. CombatReplayWriter
  records only actionId for resume. Never infer a player from the previous event.
  A missing prompt answer stops replay. No peer policy is called.
* The TypeScript port has no live transport. It needs a driver-side projection
  of legal rows, prompts and actual emitted events, plus independent state,
  checksum and RNG parity. Seat-specific inference support and local-only
  action admission remain separate requirements. No IDs belong in logs.

The separate C# `FindCombatActionForSeat` maps historical restored-owner
events to original sealed rows, with exact canonical unsigned IDs, no
cross-seat card/slot/EndTurn reuse, explicit potion player/creature targeting,
and rejection of duplicate matching rows. `CreateSelectionForSeat` binds a
recorded choice and every subsequent selection frame to its original acting
seat/deck. These functions are intentionally not part of the solo request
path; actual checkpoint and remote transport validation is still required.

### Host-only local checkpoint admission (pinned v0.115.0)

The actual game [RunSaveManager.cs](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Saves/Managers/RunSaveManager.cs)
declares distinct single-player and multiplayer filenames and writes a run
save only for the single-player or host network role. A guest has no
authoritative current multiplayer file; do not reuse their stale host save.
The [network role enum](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Multiplayer/Game/NetGameType.cs)
is read independently; absent or ambiguous role is not a host.

Private reader evidence now double-samples the exact checkpoint and live
rosters, local identity, role, replay fence, and ordered per-seat HP, block,
energy and stars. Evidence leaves the reader only as a private in-memory
headless input, not a journal, renderer or telemetry payload. Host save
lookup checks the exact timestamp and ordered UInt64 roster from original
JSON numeric tokens, refuses duplicate matches, and never opens a single
player file in multiplayer. Tests cover reversed lists, same timestamp with
different IDs, stale metrics, missing file/guest, conflicting targets and
unchanged source bytes.

`prepareMultiplayerHostCheckpoint` joins that evidence to the exact matched
save, full accumulated event prefix and local state, then prepares the
unmodified checkpoint bytes and required seat-bound metrics. The restore
matcher checks both players' observed metrics in addition to the complete
local projection. This is a prerequisite, not proof of a launch or full
team hidden state: the experimental restore still needs real engine replay
and an admissible local policy. The guest path will need an independently
authoritative in-memory checkpoint source (not a fabricated local save).

### Guest checkpoint from the game's replay object

The pinned game's generated serializer metadata, reachable from
`SerializableRun`, describes 42 object shapes and 215 fields. The reader
now uses this exact field graph for a bounded, double-read gameplay
projection directly from CombatReplayWriter's authored checkpoint; it does
not snapshot mutable RunState or synthesize a fresh run. The projection
preserves the original UInt64 values (including RNG state) as exact JSON
number tokens, list order, typed dictionary keys, model identities, and
recognized history localization values. Native errors, missing fields,
unknown type/shape and torn reads refuse the projection. Map drawings are
presentation-only and deliberately excluded; unsupported non-null converter
values, including daily time, refuse the projection. The guest path never
reads a local host/solo file. It prepares the same two-seat restore plan with
an explicit native-checkpoint origin, keeping the data private and ephemeral.

The game's [CombatReplay.cs](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Multiplayer/Replay/CombatReplay.cs)
carries the checksum list. The private roster reader now also takes two
consistent samples of its ordered checksum IDs and values, requires the
actual count and initial counter, and never collects the full raw checksum
state or publishes IDs outside the headless process. Since original player
IDs are preserved, these recorded digests can be compared to the game's
own generated digest in the isolated replayer; this has not yet been
validated against an actual live combat.
