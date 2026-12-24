# Co-op performance review of 0.10.126

Source f573b86402a9e66703d330c4ab47139f40232213.
This patch is an investigation candidate, not a claim of restored game FPS.

Confirmed by production-code regression: GuestCheckpointGate forgets its
cooldown and completed checkpoint when context temporarily disappears.
Replay reset also clears the cooldown. Native guest projection traverses the
graph twice, synchronously, and is outside the co-op host busy gate.
The patch retains the rate limit across resets, retains completion across
missing context, and suppresses new native projection while the host is busy.
The normal replay/roster/state validation still decides whether data is usable.

Remaining measured-evidence gap:
* Program.cs CreateSnapshotAndAttach executes even with includeCheckpoint=false.
  Cached checkpoint JSON avoids serialization, not creation of a process clone.
  The clone lives through CLR/module lookup and graph traversal, then is disposed
  before encoding. Existing captureMs combines these stages.
* SnapshotBridge starts a fresh bridge/runtime each time. Its cooldown is bounded,
  but full process snapshots can still produce CPU/memory/copy-on-write pressure.
  Host priority and DOTNET_PROCESSOR_COUNT do not constrain this separate process.
* MultiplayerAdvisor performs one root and up to two serial full replays.
  Its five-second budget controls starts, not cancellation of an in-flight request.
  Host requests can last twelve seconds. A changed live revision suppresses output,
  but the active request continues until completion/timeout.
* Reader polls are spaced 250ms after completion. Native checkpoint work delays
  the reader's IPC handling. Electron deduplicates publication, but private JSON
  decoding, revision hashing and request serialization still consume CPU.
These are source facts, not proven explanations of the user's game freeze.

Smallest useful local measurement before another performance release:
one short synthetic Windows run and one optional game trial, with numeric
timestamps only for bridge start, PSS creation return, CLR ready, graph complete,
PSS disposal complete, host request start/end, reader poll duration and main
event-loop delay. Correlate with game frame-time spikes and per-process CPU,
working/private bytes and hard faults using Windows performance tools.
Compare CA off, capture-only (host requests disabled), and one root replay
without branches. Stop at the first reproduced freeze. No save, roster, pointer,
card data or full process dump needs to leave the machine.

Reuse must preserve checkpoint bytes, ordered identities, RNG/counters and exact
observed prefix. A mutable host after a hypothetical card cannot serve another
candidate or a later live turn without rollback/state parity. Keep a restored
root only if an isolated reversible branch mechanism is proven. Never simulate
unobserved teammate decisions. Cache immutable checkpoint decoding independently
of live event, checksum and local-state fences.
