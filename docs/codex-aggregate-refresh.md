# Codex aggregate refresh: source evidence and limitations

Reliquary debounces card-offer requests and holds an aggregate vocabulary/metrics
snapshot. A long-running ready provider previously stopped checking status, and
a changed unversioned aggregate could hit the same local `apiVersion=0` cache.
Even when a new full table eventually loaded, the advice, Skip, watchlist and
Smith caches could retain old evidence under that version.

Read-only public status observation on 2026-12-24:
`GET https://spire-codex.com/api/runs/snapshot-status` returned
`building: false, built_at: null, data_through: "2026-12-24 00:20:27.553000", total_runs: 3452920`.
No deck, run or other personal data was sent. The upstream implementation at
[Spire Codex source 956c6f14, snapshot_status](https://github.com/ptrlrd/spire-codex/blob/956c6f14abf5a286af66824bfe446c34ff057855/backend/app/services/run_entity_stats.py#L2332-L2364)
uses the lake entity-store/cube cursor as a fallback; the
[route](https://github.com/ptrlrd/spire-codex/blob/956c6f14abf5a286af66824bfe446c34ff057855/backend/app/routers/runs.py#L1520-L1530)
is no-store. This cursor and count are **change signals**, not proof of an
atomic revision of every endpoint, and the published build is not necessarily
the exact same source commit.

Ready-state checks are bounded to one cheap status cycle per 30 minutes;
unchanged modern status still has a 12-hour local age ceiling. A change triggers
a batch of existing aggregate requests with a second status check before
publication. A rebuilding, malformed, observed changing or incomplete snapshot
retains the earlier evidence rather than overwriting it with empty tables.
Legacy numeric versions remain supported. An actual replacement increments a
local generation, not a fictional API version. The provider retains the
authoritative owned deck/relics but invalidates matching advice, Skip, watchlist
and Smith evidence/debounce; delayed callbacks from an older generation are
discarded. This does not invent an Act win rate or change score arithmetic.
The Compendium uses the same signal parser and a five-minute shared status
check only while an active view asks for data. A modern run-data cursor is
not a catalog patch version, so catalogs retain their seven-day TTL/legacy
numeric-version gating; metrics retain the 30-minute ceiling and revalidate
early on a changed signal. No interval polling for inactive or unfocused Codex views, and no fabricated API version. A known rebuild prevents
caching warming metrics shells; status failure is throttled without forgetting the last observed change, and
a valid nonempty response may still be served without a version. Disk entries record
the observed change signal. Reject overlapping metric fetches if a different
signal is observed while they are pending; this is not an atomic snapshot
guarantee. The React query hook checks active visible views every five minutes
and preserves an already received fresher IPC push over an older read reply.


The production-entrypoint regression exercises changed unversioned metrics,
bounded unchanged checks, current generation and stale callbacks, incomplete or
changing status, rebuilding and offline cache. Simulator/game validation and
Windows packaging are distinct from these Node fixture checks.

Compendium regression fixtures additionally cover legacy refresh ownership,
modern cursor changes before normal expiry, unchanged cursor/no table fetch,
catalog/aggregate distinction, disk reload, rebuilding, malformed or failed
status, delayed metrics, active renderer query options and push ordering.
