# Combat Advisor revision-key profile and safety

The original main-process `currentHeadlessRevisionKey` rebuilt the live
projection, serialized the entire accumulated ordered replay prefix together
with the header and live state, and then walked every UTF-16 code unit in
a JavaScript FNV-1a loop. This happened again on ordinary polls and at
asynchronous decision/checkpoint/inference guards, even if the accumulator
had already retained the same immutable prefix.

The revised local key is not an engine proof. It hashes the exact ordered
replay JSON with SHA-256, records accumulator-owned frozen prefixes in a
weak map, and copies the unclosed-array hash state only on a validated
append. The accumulator supplies a weak predecessor reference and a
length from its existing validated append path; no retained chain of old
event arrays. If the predecessor or its digest is no longer available,
or the prefix is reset/replaced, the full JSON is hashed. An unowned
mutable array always takes the full path. New accepted events and nested
choice lists are frozen, while a normal unchanged delta keeps the exact
old array. Existing replay-token, absolute index and completeness checks
are unchanged. Equal content from a fresh reset produces the same digest;
a corrected same-length reset with different payload produces a new key.

The small signature still recomputes the actual current live projection,
replay metadata and raw token/count on every guard. Reproduced that the
previous key could stay equal after a complete replay became incomplete
without changing payload/count, or after the matched save's bytes changed.
The key now includes readiness, checkpoint metadata, exact save content
digest and current raw run identity. A changed input therefore invalidates
an old asynchronous verification/inference result. Exact host comparison,
branch actions, policy and the two-distinct-poll stability gate still
decide whether advice can be shown; a digest is not a substitute for them.

## Synthetic profile (cloud Node v24.24.0, not Windows FPS)

Run `npm run combat:selfcheck -- --profile-revision`. The benchmark uses
the production live projection and accumulator with synthetic equal
payloads, and compares the old full JSON/FNV key to the new key. Median
of three 100-call batches with freshly built live projections and the
same prefix, plus median of nine proven changed-prefix appends (append
and baseline clone outside timing). The old mutable and new immutable
prefix contain exactly the same event values. These are measurements of
the **revision-key work only**, not host replay/decision time, total CPU,
game frame rate or real native memory throughput.

| Stored events | JSON bytes | Previous steady ms/key | New steady ms/key | Previous append ms/key | New append ms/key |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 50 | 23,781 | 0.218 | 0.048 | 0.319 | 0.079 |
| 500 | 239,191 | 1.582 | 0.026 | 1.088 | 0.084 |
| 2,500 | 1,201,701 | 7.876 | 0.021 | 18.407 | 0.174 |
| 10,000 | 4,816,711 | 32.797 | 0.032 | 54.714 | 0.195 |

A first or reset prefix remains a full operation: in this run 10,000
events had approximately 64 ms old/71 ms new first-key time; steady and
append gains do not imply a faster cold reset. Cloud timings vary, and
the large synthetic prefixes are stress fixtures, not a claim about a
typical live fight. Actual Windows/game performance remains to be measured.

The deterministic self-check covers once-per-prefix serialization,
identical/different same-length resets, incremental append vs full fallback,
empty and multi-event prefixes with escaped Unicode, mutable-array fallback,
readiness and matched-save changes, raw identity/live-hand/read-failure
invalidation and preserved projection verification. No telemetry, host
patch or new external data source was added.
