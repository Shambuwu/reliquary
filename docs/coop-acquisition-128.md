# Acquisition isolation

Base 4de2e216c69766eb101c247e02ebbe0508deb4ec.

The supplied reports show smooth baseline and capture-only freeze. The latter
starts no simulator. Its last poll contains snapshot-start, while Electron
remains responsive. This excludes simulator branches as a necessary trigger.
It does not identify the blocking instruction: .127 batches all helper phases
until the final JSON reply.

Confirmed overlap: native polls every 250ms and detection every 2s continue
while the ClrMD PSS target is alive. Native guest graph traversal is synchronous.
The connection retains runtime objects. Dropping references in disconnect does
not prove disposal of native handles; this patch does not claim to detach them.
The correction prevents new native reads throughout the helper lifetime.
A kill request does not release the exclusion; only close does. Reader IPC
remains responsive. Fresh native roster/metrics/replay fences still gate use.
A synthetic four-second capture test proves zero intervening native polls and
resumption after close, including cancellation.

PSS creation, copy-on-write and memory pressure remain possible causes of game
stalls. The immutable checkpoint is already cached. A changed prefix still
needs lossless events and current state proof. Stale snapshot reuse cannot
supply these. A verified lossless native event transport would be needed to
remove repeated clones; it is not established by the available binary/fixtures.
No unsuspended CLR attachment, OS protection change or inferred data is used.

Direct whitelisted numeric stderr frames now mark PSS entry/return, CLR ready,
graph completion and PSS disposal. Unknown text is discarded. Markers reach
the existing optional local report independently of final JSON/native polls.
Poll silence during capture is intentional after this change. Windows synthetic
CI should verify phase ordering and cleanup before considering a user build.
No additional user trial is requested here.

No real game was available. Library read tools were absent, so the original
reports could not be reopened; analysis uses the supplied values. No live FPS
improvement, native lock cause or disconnect fix is claimed.
