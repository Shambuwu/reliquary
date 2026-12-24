# Journal history and offer provenance (v0.115 audit)

## Historical save schema 12

Pinned source: [STS2 v0.115.0 source 838dbced](https://github.com/Flaaax/STS2-source/commit/838dbced3bf16b02201c549e485af8ba032b5f57).
The game's [RunHistoryV11ToV12](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/MegaCrit/Sts2/Core/Saves/Migrations/RunHistories/RunHistoryV11ToV12.cs)
uses [v114Renames](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Saves/Migrations/Shared/SharedMigrationHelper.cs#L24-L66);
the one mapping is `CARD.RAPID_SHOT` to `CARD.TWIN_SHOT`, applied to
string values. The supported history parser already treats model IDs as opaque
strings. This source evidence identifies no structural change in that migration,
but is not a real newly written schema-12 history file. A single documented
public Spire Codex run-list request for v0.115 returned HTTP 403; it was not
retried or bypassed. No real file from the new game build was available.
Preserve the existing `MAX_SAVE_SCHEMA=11` gate until an actual schema-12
history can be inspected. Refusal remains indexed under the old cap and
will be revisited when the cap is raised. Active `SerializableRun` schema 22
is a different format, not permission to ingest this completed-run history.

Source [RunHistory](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Runs/RunHistory.cs),
[RunHistoryPlayer](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Runs/RunHistoryPlayer.cs)
and [PlayerMapPointHistoryEntry](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Runs/PlayerMapPointHistoryEntry.cs)
define roster and per-floor identifiers as UInt64. A regression with two
adjacent decimal SteamID64-like numbers reproduced the same rounded JS
number for both distinct players; the production parser now preserves exact
numeric tokens only at those schema-defined paths. Known local directory
mismatch or duplicated/invalid IDs cannot turn into a character guess. The
independent review found that repeated literal or Unicode-escaped JSON identity
keys could still be silently overwritten; reject conflicting root identity,
outcome, mode and roster/floor identity properties as well.
The [v10→v11 migration](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/MegaCrit/Sts2/Core/Saves/Migrations/RunHistories/RunHistoryV10ToV11.cs)
also separates the custom flag from the standard mode value. Preserve the
raw mode and explicit custom flag; a missing flag is unknown. The parser
and journal never write or rename the game's files. Old already-merged
journal summaries are not silently reattributed or rewritten.

## Reward evidence and the prospective Act 1 question

[CardChoiceHistoryEntry](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Runs/History/CardChoiceHistoryEntry.cs)
stores the card and picked flag. Each player's floor history contains a
flat list of those rows, not a distinct offer-group ID. Multiple offers
or event choices in one room are possible, so history rows alone cannot
be treated as a randomized same-offer trial. The actual history map
points, not the predeclared act route, establish the acts reached.

The live recorder has the actual observed reward holders, offer sources,
owned deck, game act/floor, character/player count and game version, with
selection inferred from deck gains. The corrected recorder requires
three consecutive fresh matching observations, a complete owned deck and
complete visible reward holders for card rewards. It records count, act,
floor and fresh context. Held/partial fields are not evidence; a read
gap marks an open window uncertain, and cannot expire it as a definite
skip. Multiple gains matching a single offer or a run end are not
arbitrarily assigned to one chosen card. Room crossing considers the
first new-room deck gain before closing the earlier choice.

The journal's review and renderer use a shared outcome classifier.
Unresolved, gap/ambiguous, unknown or invalid picks do not become
skipped-card findings or draft-advice replays. A healthy no-gain deadline
is still an inference, not an observed skip-button click. Existing
persisted reviews are not automatically rerun or charged a new network
budget; the user can re-review them if wanted.

This makes future observational data cleaner, **not sufficient for a
community Act 1 win-rate estimate**. Cohorts must require a compatible
patch, actual starting and pre-choice context (including relics), full
offer, choice confidence, ascension, mode/custom flag, player count,
early deaths, abandoned-run handling and actual Act 1 completion. One
player's local journal has insufficient representative coverage for
general card strengths. No new uploads or telemetry; no synthetic
numerical build-starter boost. See [early-act evidence](early-act-evidence.md).

## Journal storage concurrency (0.10.115 test candidate)

During integration, the storage self-check twice failed in its debounce/delete section. A controlled temporary-file barrier reproduced an in-flight older write recreating a deleted run and reverting a newer synchronous quit save. Independent review additionally reproduced a queued delete erasing a later save, scan dropping an unwritten run, stale catalog/run reads rewinding a synchronous save and a catalog row describing 44 rooms while its associated committed file described 1.

Async flush, delete and directory scan now queue in order. A newer synchronous quit save includes pending and newly dirty runs and invalidates older atomic commits before their rename. The in-memory row can reflect pending edits, while the persisted catalog is based on the last committed projection. A later save overrides a queued stale deletion; failed writes retain dirty work for retry. The tests coordinate actual filesystem operations in temporary directories, rather than relying on a fixed debounce sleep. The independent review's transient/failed rename, failed delete, and concurrent flush checks are included. No real user Journal files were changed, and actual Windows locking, power loss and Electron shutdown remain unverified.
