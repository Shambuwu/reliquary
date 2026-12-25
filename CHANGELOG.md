## 0.10.128

- Prevent native polling and detection from overlapping PSS capture and teardown.
- Stream numeric capture phases directly to the local trial report.
- Actual game performance remains unverified.

## 0.10.127

- Add opt-in, 20-second local co-op baseline, snapshot-only and root-only trials. Suppress advice during tests and preserve user settings.
- Export a bounded numeric local report through the test controls.
- Preserve guest checkpoint cooldown across transient reads and defer native graph work while the simulator is busy.
- Performance remains unverified in the live game.

# Development changelog

This records development changes, not published releases. For downloadable releases and their release notes, see [GitHub Releases](https://github.com/Shambuwu/reliquary/releases).

## 0.10.126 — low-load multiplayer CA and visual parity (test candidate)

- Live co-op reported severe game freezes during CA calculation. The previous path could replay the entire combat prefix up to nine times for one decision, in two simultaneously running host processes; co-op now uses one isolated worker, at most root plus two sequential measured branches, a five-second branch launch window including root and twelve-second per-request timeout. Require a settled player-side decision, stagger attempts, lower priority of our own Windows host and set .NET's processor-count hint to one (not a hard OS CPU cap). Suppress new PSS snapshots during active host calculation and release retained solo host/model resources before co-op starts.
- Turning CA off previously stopped fallback snapshots but not the main computation. The setting now gates all new advisor work, disposes outstanding host/model processes, and skips co-op proof reads when disabled. Late events from disposed or timed-out worker generations cannot reject or contaminate a newer request. Solo calculation strategy otherwise unchanged.
- Use the familiar illustrated card tiles for measured local co-op options, explicitly separate options rather than a full-turn sequence, with actual coverage and energy/damage/block effects. Highlights compare measured options only, not a model or teammate prediction. No claim that two cards exhaust all possibilities.
- Tested serial bounded comparison, stale-state cutoff, disabled and busy launch wiring, and visual partial coverage. Real Windows-game performance still needs verification; if the game freezes, disable CA and close Reliquary. No host-engine changes, no new repair if .119+ is installed.

## 0.10.125 — co-op snapshot projection and recovery (test candidate)

- An already immutable private Windows snapshot graph no longer runs the full checkpoint projection twice. Exact parsing, type checks, size/depth limits and host/checksum consistency gates remain; actual live Scry native memory still requires two independent matching reads. A local synthetic 40-floor, three-history-seat, 35-card fixture (147,952-byte projected JSON, 25 paired samples) measured medians 41.67 ms double versus 21.48 ms single projection, p95 121.36 versus 68.16 ms, byte-identical result. This is projection CPU only, not a live game/PSS or model latency benchmark.
- Two transient snapshot failures used to block the rest of the encounter even if later events/metrics changed. Allow the next stable observation to retry only after the existing global cooldown; an unchanged observation is still bounded to one retry. Immutable checkpoint failure and capture timeout remain encounter-wide blockers, retain their categorical reason through temporary reader reset. Keep all original event/header/metric/owner fences and local-only advice.
- No new host change, same .119+ Repair prerequisite. Live co-op behavior and disconnect resolution remain unverified.

## 0.10.124 — event-history localization serialization parity (test candidate)

- Live .123 reached `EventOptionHistoryEntry.Variables` and failed on a localization variable. Match the pinned game's `LocStringVariablesJsonConverter.Write` and `SerializableDynamicVar.FromDynamicVar`: preserve exact strings, booleans, decimals, exact base DynamicVar, and StringVar (including subclasses); omit explicit nulls and fully observed unsupported CLR types, including non-string DynamicVar subclasses, exactly as the game's JSON serializer does. Unknown native/unreadable supported types still fail closed; duplicate keys, including omitted ones, reject.
- The Windows fixture uses value-type event history, an exact decimal, base DynamicVar, StringVar and its subclass, null StringVar value and intentionally omitted typed variables. Projection must preserve supported values and omit exactly the unsupported entries. Existing co-op snapshot cooldown and local-only action constraints remain. No host-engine changes, no new repair if .119+ is installed. No claim of live co-op parity or disconnect resolution.

## 0.10.123 — co-op history projection and snapshot load guard (test candidate)

- Live .122 reached the checkpoint but failed on `AncientChoiceHistoryEntry.TextKey`. The pinned game computes it as `Title.LocEntryKey.Split(".")[^2]`; derive from the captured title instead of seeking a nonexistent CLR field. Native and PSS fixtures now use the computed source shape.
- The owner also reported game disconnects. Their cause is not yet isolated. Reduce snapshot load: a stable decision for one second, global eight-second start spacing, minimum five-second successful completion spacing, twenty-second failure cooldown and at most one retry for transient failures. Immutable checkpoint failure and capture timeout stop retries for the encounter. Release the clone before encoding/pipe delivery. No claim that these measures resolve actual co-op network disconnects; test with the CA off first if problems persist.
- No new host change or Repair SpireNet if .119+ is installed. Actual game test remains required.

## 0.10.122 — exact Windows co-op snapshot reader (test candidate)

- The live three-player test confirmed the old bridge cannot establish the exact local player ID. Add an asynchronous, Windows-only typed ClrMD PSS snapshot sidecar tied to the independently observed actual game process, v0.115.0 replay address/header and event count. Read the game's private original MCR checkpoint graph and complete supported typed action/choice prefix losslessly, including UInt64 IDs and RNG words. No inferred rounded IDs, process writes, game suspension, mod or teammate advice.
- Cross-check the game-selected local Player object and every team member's live object identity/HP/block/energy/stars in two native reads, plus original checksum counters. Require same native replay fence, exact ordered roster and full local state, then reuse the existing isolated MCR prefix verification and immediate local-card comparison. Refuse torn/unsupported/changed state. Save the immutable checkpoint graph once per verified encounter; later events read a new bounded snapshot without rebuilding that graph when its address/roster/header agree. At most one asynchronous snapshot on a stable player-side decision, only while CA is enabled, with timeout and retry throttle.
- Private exact replay is not included in journal RawSnapshot or emitted to the renderer. The latter sees only co-op replay header/count/status and local advice; typed scalar/field failure stages contain no raw values. Known snapshot source provenance required even for a host checkpoint. An unrelated optional item read does not invalidate independent combat data.
- The previous Windows PSS synthetic proof passed, and this candidate adds production bridge to real Windows synthetic process to existing TS checkpoint/event decoder/admission integration tests. Actual game runtime, DAC availability, Windows snapshot performance and live 2–4-player parity still require player validation; no claim of a fully certified live co-op advisor.
- Bundle the framework-dependent open-source bridge in resources at build time (pinned NuGet lock); launch through the existing managed .NET 9 installed by SpireNet. No host-engine changes: no Repair SpireNet needed if the 0.10.119+ host/runtime is already installed. No public bundled installer.

## 0.10.121 — campfire reader recovery (test candidate)

- A live owner-provided log showed repeated `NRestSiteRoom.Options: No such property`, followed by 20-failure connection restarts and 40-failure game redetection. The game's Options getters delegate to the local rest-site synchronizer and are not stored members. Read the actual local buttons created in `_choicesContainer`, their exact `_option` models, known source-backed class IDs, and game-maintained enabled/unclickable/executing flags. Ignore unknown, duplicated, disabled, hidden, and unsupported teammate-targeted Mend choices instead of inventing a rating.
- Item/offer-only read failures now mark that field unavailable without restarting a healthy core deck/combat connection or repeatedly logging the same warning. Core read failures still trigger the original 20/40 recovery thresholds.
- Source-shaped regression reproduces the missing computed getters, duplicate/rebuilt nodes, disabled/hidden options, and 120 consecutive item-only failures. Real campfire retest pending. No new SpireNet host change.
- Separate Windows-only research fixture tests a Microsoft ClrMD PSS snapshot against its own synthetic process using pinned NuGet dependencies. It verifies exact UInt64, nullable player-choice fields and RNG dictionary values without accessing the game. It is not part of the production reader or installer and cannot be interpreted as a working multiplayer Combat Advisor. The owner confirmed 0.10.120 still waits for an exact local player ID.

## 0.10.120 — co-op local-deck identification (test candidate)

- A live three-player Steam session reported missing deck synergy/top cards and a waiting checkpoint message, even in a new fight. The game's own NTopBar initializes its private player reference from LocalContext.GetMe. Use that exact object, twice matched to the stable current roster, as an independent local-deck identity when native numeric IDs cannot be represented losslessly. Never select by character, list index or rounded ID; reject known conflicting exact identities, foreign/duplicate pointers and torn reads. Existing solo behavior remains unchanged.
- Replay can also use this local object when its exact UInt64 ID is available but the nullable LocalContext read is missing. All exact recorded roster/identity, checkpoint and original checksum requirements remain enforced for actual co-op combat comparison. A deck-reading fix does not establish a working co-op simulator.
- Show a safe categorical waiting reason (local/team ID, replay header, network role, team metrics, checksum, state settling), rather than the same generic message for all failures. No raw identifiers, pointers, values or checkpoint data appear in the renderer. No new host change or Repair SpireNet if already repaired for 0.10.119.
- Source-shaped regressions cover rounded IDs, adjacent Steam IDs, identical-character 2–4-player teams, exact local-ID fallback, mismatches and foreign/torn player references. Windows/live game verification still needed.

## 0.10.119 — multiplayer host/guest role compatibility (test candidate)

- The pinned game's host and client service classes expose a computed Type getter, not a stored field. Recognize their exact native CLR class identities when that getter is unavailable; an observed contradictory value or unknown service remains unverified. Read the exact NetService auto-property backing field only when needed.
- Regression fixtures cover absent getters, conflicting roles, unknown classes, backing-field access and host/guest for three and four players. Retains the 2–4-player isolated MCR prefix and immediate local-action beta. Repair SpireNet if not already repaired for the 0.10.117+ beta host; real live verification remains required.

## 0.10.118 — three- and four-player co-op beta (test candidate)

- Extend the exact original MCR replay, guest native checkpoint and host save admission to 2–4 players. Verify the complete ordered roster, full per-seat metrics, reward/choice counters and original combat checksums for every recorded participant. Retain the local player identity even for identical characters and guest seat 2 or 3.
- Only the local player's legal card rows are compared; all other players' historical inputs are replay context. Ally HP/block changes are aggregated for the immediate local action, without suggesting another player's moves.
- Tests for 2-, 3- and 4-player native checkpoints, source-shaped compiled C# replay contracts and local-only result routing. Still an experimental same-turn deterministic comparison; no pretrained multi-player model, potions, human follow-up choices or live game certification. Repair SpireNet after installation.

## 0.10.117 — two-player Combat Advisor beta (test candidate)

- Implement a separate, isolated game MCR prefix replayer for the exact v0.115.0 profile. Historical actions, hooks, resumes and choices are reconstructed as the game's actual network event types. Before comparing cards, the original game-generated checksums, both players' seat-bound metrics and full local observed state must match.
- Host mode uses only a matching ordered-roster multiplayer save. Guest mode attempts the gameplay checkpoint directly from the native MCR's authored SerializableRun, with strict source-derived field metadata and lossless 64-bit numbers. Presentation map drawings are excluded. Incomplete/unsupported data is refused; no guest disk-save fallback.
- Compare immediate effects of only the local player's legal card plays in an isolated replay, stopping before any unresolved choice or turn change. Show measured damage, block, HP and energy effects as a clearly labeled co-op beta; no multiplayer pretrained probabilities, teammate advice, potion comparisons or full-turn prediction. Unsettled/random branches are omitted. Initial scope: two players.
- Separate private co-op host workers suppress game stderr and do not send checkpoint data to logs, journal, renderer or telemetry. No live game writes or automated plays. Stale state invalidates comparisons.
- **Repair SpireNet after installation**. Source-shaped compiled .NET contracts and native/transport/UI regression fixtures are included; the actual game-backed host must still be validated on the user's installation. The public workflow remains source-only.

## 0.10.116 — multiplayer identity foundation and choice diagnostics (test candidate)

- Resolve the local player through an exact unsigned 64-bit identity, including distinct IDs that would round to the same JavaScript number. Require a unique match in a stable, complete roster; never choose a contradictory or ambiguous seat. The one-player fallback remains limited to explicit absence of the local identity.
- When the fresh native roster reports more than one player, show **Multiplayer unsupported** and clear old recommendations before trying the single-seat host. Multiplayer combat advice is not enabled yet. The future advisor will only recommend actions for the locally identified player; remote human decisions stop previews.
- Add a default-off, bounded, privacy-safe local seat probe for the exact v0.115 profile. It compares live and checkpoint roster order and logs only anonymized seat ordinals and bounded observed event metadata; no raw IDs, addresses, save data or telemetry. [Opt-in live validation](docs/multiplayer-seat-probe.md) still requires consenting two-player host and guest runs.
- Distinguish the recurring Survivor/Skill Potion `choiceType=null` replay decoder failure by a fixed diagnostic label on the outer choice struct, nullable value or type field. Fixtures reproduce the reported failure and preserve the strict pause/recovery behavior. This is diagnostic only: a live screenshot of the new exact error is needed to establish its root cause. No guessed choice type.
- Public CI remains source-check/build only. The installer, if privately built, is not a public release; no new host patch or repair beyond 0.10.115.

## 0.10.115 — local energy-cost lifetime decision identity (test candidate)

- Record exact host base energy cost and the engine's ordered local modifiers, including signed amounts, algorithm type, expiration flags (combat, turn, play, or turn/play), and reduce-only flag. Distinguish same-cost states whose discount may expire differently after a play or turn.
- This is host-only continuation identity, not independent native expiration verification. Existing local current-cost matching (including the Entomancer mismatch safeguard) is unchanged; do not infer modifiers from displayed cost.
- Reward/shop compact stats now distinguish frequency (%) from historical run win-rate difference (percentage points), explicitly label unavailable Act clear-rate evidence and the actual sample denominator. No change to recommendation scoring or Skip thresholds.
- Correct the shop card badge centre and bottom anchor to use the measured slot rectangle instead of treating its top-left as a centre. Shop hover animation and precise card-art alignment still require live verification. Skip positioning is unchanged.
- A verified surviving same-turn card or potion preview now identifies Fairy in a Bottle consumption from the observed belt change. No calculated revival HP, unverified terminal outcome or automatic manual-use advice.
- Identify verified card-selection confirmation and the explicit empty option as Confirm selection and Choose no cards, respectively, including Gambler’s Brew. Actual choice order and action fingerprints are unchanged.
- Retain distinct legal selection rows even for same-model copies, and flag matching choices without using the selector index as a screen position. No changes to host legality or policy probabilities.
- Combat Advisor diagnostics distinguish replay-read retries, verified mismatch, proven missing host observations requiring repair, and other paused/unavailable states. Preserve existing error details and show known game version and replay event count; no new uploads or weakened verification.
- Journal storage: prevent a pending asynchronous write from resurrecting a deleted run or overwriting a newer synchronous shutdown save. Serialize async writes/scans/deletes, preserve newer saves, keep persisted catalog rows aligned with committed run bytes and abandon superseded atomic commits. Deterministic temporary-file regressions and independent review; actual Windows/Electron shutdown and power loss remain unverified.
- Public GitHub CI continues running source tests and the application build, but installer packaging and artifact/release publication are restricted to private repositories pending verification of third-party distribution rights. This candidate will not produce a public setup.exe.
- Source-pinned generated host checks and compiled serializer fixture tests for equal-cost state identity, zero/empty, order, base and reduce-only. **Repair SpireNet** after installation. Native game and potion outcomes remain unverified.

## 0.10.114 — distinguish modified card alternatives (test candidate)

- Equal-cost same-model copies with different observed enchantments or afflictions remain distinct in displayed Combat Advisor alternatives, including modifier IDs, integer amounts (including zero), and normal/disabled enchantment status. Unavailable or malformed modifier data keeps rows separate and is labelled unknown; matching grouping fields can still group copies. Other mutable card-local differences are not covered by this display change.
- Show actual structured modifier labels without inventing combat effects or a visual hand position. No changes to legal actions, policy ranking, or strict state verification.
- Source-pinned host serialization checks and production ranking/renderer fixture regressions. **Repair SpireNet** after installation to supply the new action metadata. Live game behavior remains unverified.

## 0.10.113 — distinct card costs and potion slots (test candidate)

- The previous action grouping could collapse a discounted Rocket Punch into a same-name normal-cost copy. Include exact resolved non-X PlayCard energy cost and actual potion inventory slot in the displayed alternative identity. Same-name, same-cost copies still group, and other mutable differences remain an open verification task.
- Show actual current cost, X, or unknown; same-potion copies show their actual inventory slot. Never use a context-dependent card source index as a visual position.
- Source-pinned host serialization, production ranking/renderer fixture tests and explicit missing/invalid-value regressions. **Repair SpireNet** after installing this host-patch build. No live native action/geometry certification.

## 0.10.112 — Foul Potion HP and projected defeat warnings (test candidate)

- Foul Potion can damage the player despite its AllEnemies target. Use actual verified branch HP before/after rather than estimating damage from the potion description. Preserve the observed HP even if the following policy inference fails; an unavailable/unverified outcome says it can harm the player and is unknown.
- A verified wiped branch receives an explicit projected-defeat warning and an AVOID tile/line rather than a NOW instruction. This labels the policy preview; it does not invent a safer alternative or claim that all outcomes were compared.
- Production planner/renderer fixture tests cover survived HP loss, victory, defeat, unknown/unverified results, and failed continuation. No new host patch or live game completion claim; no additional SpireNet repair if the 0.10.111 host was already repaired.

## 0.10.111 — Genetic Algorithm mutable block parity (test candidate)

- Compare the separate source-defined integer current and accumulated Block fields of each Genetic Algorithm combat instance, preserving valid zero accumulated Block. Include the actual engine fields in its decision snapshot; an older installed host must not silently ignore the expectation. Duplicate cards are compared in pile order.
- Stable native pair observation; incomplete/invalid/changing values pause verification and name the affected pile/card slot. Never infer one field from the other or change the game's card effect.
- Source-pinned reader and decision-proof regressions, plus compiled production host fixtures. Live capture is not yet verified. **Repair SpireNet** after installing this host-patch build.

## 0.10.110 — Juggling attack-counter verification (test candidate)

- The pinned v0.115 Juggling power tracks attacks separately from its stack amount. Compare the observed integer on each exact power instance and include the actual host value in the decision snapshot. Identical visible stacks are no longer sufficient to verify a state where the next attack may create a clone.
- Preserve real zero; reject unreadable, malformed or changing native observations and missing/different host values. Older installed hosts cannot silently ignore the expectation. This does not independently prove transient `cardToClone` or nested-action state.
- Source-backed reader, live projection, decision proof and compiled matcher/snapshot fixture coverage. Actual native game capture remains unverified. **Repair SpireNet** after installing this host-patch build.

## 0.10.109 — Combat Advisor revision identity (test candidate)

- The main-process revision guard used to serialize and hash the full accumulated replay on each poll and async result check. Cache the exact immutable prefix digest and extend its hash state only for a proven append; reset/replacement or collected predecessor still hashes the entire payload. Weak references avoid retaining discarded replay history.
- Reproduce an old equal-key case when replay-readiness or matched save content changed. Include readiness, checkpoint identity, save bytes and current live identity in the guard, so obsolete asynchronous results cannot reuse the same revision. Preserve all exact host comparisons and legality checks.
- Synthetic key-only profile and deterministic cache/equality/rejection regressions: [revision-key profile](docs/headless-revision-profile.md). Actual live-game performance not yet measured; no change to simulation/SpireNet host or score calculation.

## 0.10.108 — trustworthy journal identity and offer evidence (test candidate)

- Retain exact unsigned 64-bit player identities from the two run-history JSON paths. A normal JavaScript number rounded adjacent Steam IDs together, which could attribute a teammate's cards or floor stats to the wrong player. Contradictory known local identity, malformed/duplicate roster IDs and duplicate JSON identity/outcome properties rejected in independent review no longer fall back to a guess. Carry the separate schema 11 custom-game flag, preserving unknown rather than assuming standard.
- Read failures and incomplete reward/deck observations no longer create stable journal offers or expire them as definite skips. Require fresh complete reward holders and owned deck, capture actual act/floor, mark interrupted inference unknown, process the first new-room deck gain before closing the earlier reward, and avoid arbitrary selection when multiple offered cards are gained.
- Journal review and the route ledger distinguish uncertain/unresolved/ambiguous outcomes from inferred no-gain. Do not spend draft-advice requests or produce skipped-card findings for an unobserved decision. Existing confirmed deck gains remain recorded.
- Source-pinned RunHistory v11→v12 migration assessment found a ModelId rename, not a new layout, but the history ingestion gate remains at 11 until an actual v0.115 history file is inspected. Active-run schema 22 is separate. [Evidence, limitations and tests](docs/journal-history-evidence.md). No game-save writes, no new uploads, no score-model or SpireNet host change.

## 0.10.107 — Codex freshness and active compendium (test candidate)

- A changed modern Spire Codex aggregate could match the old version-0 cache, and the ready provider stopped checking status. Refresh at bounded intervals based on the observed source cursor/count, with an age ceiling and strict incomplete/rebuilding/change checks. An actual local snapshot replacement invalidates dependent card, Skip, watchlist and Smith evidence; old callbacks cannot repopulate it.
- Revalidate active Compendium metrics on a shared bounded signal; retain usable cache through rebuilding or failed status, preserve numerical legacy versions, and do not confuse new run submissions with a new card catalog. Active renderer views age and check periodically without hidden-view polling; old IPC replies cannot undo a fresher push.
- Preserve the existing score formula. [Research notes and regression coverage](docs/codex-aggregate-refresh.md). No new host changes; live game/map verification remains separate. Follow-on candidate to the exact 0.10.106 integration, not a main merge or published release.

## 0.10.106 — Astra review fix and opt-in map observations (test candidate)

- Independent Astra review reproduced a screen-change debounce defect: merchant polls with matching card IDs could settle a new reward early. Separate stability per screen while retaining the context-keyed score cache, and withhold cached contextual advice until three fresh polls; community-only ratings remain available during recovery. Added regression tests also cover stale cached context after incomplete reads.
- Add a default-off, version-gated, local-only map observation probe to collect the native evidence needed for future route anchors. Check map identity, dictionary key/value coordinates, counts/revisions and repeated raw geometry; no estimated centre, route rendering or inferred playable frontier. Bounded samples and local Logs-only output bypass telemetry. See [map probe instructions](docs/map-route-core.md#optional-live-observation-probe-010106-candidate-not-an-overlay).
- No new SpireNet host change. Fixture tests and CI builds do not prove native live map alignment; the route overlay is still unimplemented.

## 0.10.105 — combined integration (draft test candidate)

Combines the cumulative 0.10.97–0.10.104 test line (PRs #13, #19–25) with the five separately tested audit PRs #14–18. This is a draft integration test, not a merge into main or a published release.

- Runtime: suppress redundant advisor IPC publications without suppressing replay verification, and preserve same-length corrected replay resets (#14).
- Current-act route solver foundation: source-pinned validated directed graph, ordered history and two explicit room-preference objectives; no fabricated win odds. The offline solver is tested; the live map drawing and native anchors are **not implemented** (#15).
- Respect persisted diagnostics opt-out before startup and in-flight/queued requests, with accurate privacy disclosures (#16).
- Default Run Intelligence placement uses measured deck-tracker geometry without overriding manual layout (#17).
- Compendium refresh ownership, disk ordering, interrupted HTTP stream settlement and shared cooldowns complement the watchlist recovery in 0.10.104 (#18).
- Preserve all cumulative combat, recommendation, reader, journal, path, consent and HUD/HTTP test groups in one tree. Independent review, exact Windows CI and live native verification are required; do not infer them from local fixtures. There are no additional SpireNet host changes beyond 0.10.102, so Repair SpireNet only if that host update has not already been repaired.

## 0.10.104 — Run Intelligence recovery (test candidate)

- A failed watchlist request previously settled the current deck key as empty indefinitely. Distinguish a valid empty result or explicit no nearby evidence from null/rejected/malformed/partially failed requests. Retry only the active fresh context after 60s, then 120s/240s, capped at five minutes, respecting the shared endpoint cooldown. Keep usable partial evidence visible with a retry label; old responses cannot settle a new key.
- Render valid community-only and coach-only watchlist scores (including zero) without requiring a fabricated baseline or pairwise lift; malformed numeric rows remain excluded. No changes to the rating formula or SpireNet host. Regression tests exercise actual client parsing, provider polling/settlement and static production renderer output. The independently proposed interrupted HTTP-stream patch remains in PR #18 and is not included here.

## 0.10.103 — fresh recommendation evidence (test candidate)

- On a held, missing or incomplete character, deck, relic or offer read, retain the tracker data where appropriate but withhold contextual card/Skip guidance. Watchlist and Smith recommendations require current authoritative deck and relic IDs. A complete reward must settle across three fresh consecutive matching polls; matching cached data may be reused after recovery.
- Fence the owned deck list by revision and live size before trusting it, including same-size mutations; genuine empty lists and duplicate cards remain valid. No change to rating formula or simulated combat host.
- Add native-reader and provider regressions, and run all four journal self-checks and the installation-inspection self-check in Windows CI (including 608 passing journal assertions locally). This is a fixture-backed test candidate, not native live-game validation. No new SpireNet repair is required if the 0.10.102 host is already repaired.

## 0.10.102 — Fool, potion replay and card replay-count parity (test candidate)

- Fool: independently compare the exact ordered arrow slot states; clear replay-only label for unavailable access and incomplete-state rejection. Melody and Impaled history/counters are not independently observed.
- Audit all 63 ordinary and 4 special/event/token potion models at the supported source pin; correct potion target decoding of source-backed nullable combat/player IDs. Missing or malformed values reject, explicit absence and valid zero are preserved. No legal-target or host replay bypass.
- Verify separate observed base and temporary card replay counts for every class and ordered combat pile, including Soldiers Stew and Transfigure cases. Unknown native observations are not zero, and actual total plays remain the engine's responsibility.
- Root decision independently corroborates observed class-specific values to prevent older hosts silently ignoring added fields; missing observation prompts repair and mismatches withhold advice. Additional Rocket Punch relative-discount fixtures reflect exact v0.115 behavior.
- This candidate updates host code: **SpireNet → Repair SpireNet** after installation. Fixture validation is not live game verification or a claim that every potion/class mechanic is fully certified.

## 0.10.101 — cross-class combat parity (test candidate)

- Ironclad: independently compare the three observed relic hook flags for Demon Tongue, Ruined Helmet and Red Skull, preserving actual false and distinguishing unknown values.
- Necrobinder: compare the local owner's Osty state, distinguishing absent, dead, alive and unobserved. Reject inconsistent ownership and partial reads; label genuinely unavailable access as replay-only.
- Defect: compare observed orb capacity and exact occupied order, including duplicates and real zero; reject torn observations, label unavailable observations, and check that the host reports the matching queue. Engine-only Dark/Glass charge contributes to the decision signature.
- Add an Attack Potion event-1 selection regression for the source-defined index choice, including skip, retry and later generated card play. The existing 0.10.100 reader passes the specific verified representation; live choice-wrapper recovery is not yet demonstrated.
- Source-pinned class audit and test matrices document remaining mechanics. These tests are not full live-game certifications. This candidate changes host code: **SpireNet → Repair SpireNet** after installation.

## 0.10.100 — Silent player-choice replay (test candidate)

- Harden player-choice envelope/type diagnostics and combat/deck instance indexes, preserving zero and ordered multi-selection. An incomplete or unstable choice pauses replay rather than inventing a selection or skipping an event.
- Regression fixtures exercise a Survivor-style event-17 retry, optional empty and multi-card choices, malformed payloads and list mutation. The actual live game decoder remains to be verified; see [Silent combat coverage](docs/silent-combat-coverage.md).
- Retains the 0.10.99 Regent host changes; repair SpireNet if not already repaired since that update.

## 0.10.99 — Regent star and Forge parity (test candidate)

- Show live Regent stars and actual engine-observed before/after star balances for verified policy previews; no estimated star cost or imagined result.
- Add source-backed optional local-star, last-stars-spent and Sovereign Blade mutable damage/repeats observations to the live matcher and Regent decision snapshots. Missing optional observations remain unknown, not zero. Host patch changes require **SpireNet → Repair SpireNet** after updating to this candidate.
- Document the exact v0.115 Regent high-risk card and relic regression backlog. Synthetic decoder, projection and host contract tests are not a live game verification.

## 0.10.98 — nullable replay hook fields (test candidate)

- Normalize exact CLR scalar values from replay event 2 (HookAction), including nullable unsigned IDs and boxed action enums. Preserve zero and full 64-bit player identity. A truly incomplete or malformed event still pauses, with the unreadable field named.
- Source-confirmed v0.115 shapes and a synthetic event-11 reproduction pass the production read/retry path, without changing the strict host verifier. Live Regent replay still needs confirmation. This build retains the 0.10.97 Skip UI.

## 0.10.97 — clearer Skip choice guidance (review candidate)

- The centered Skip badge leads with “Consider Skip”, “Consider [card]”, or “Uncertain” instead of a block of historical statistics. Guidance uses existing card rating bands, not an independently measured Skip outcome.
- Directional guidance requires a stable, completely readable offer, a settled rating and measured deck context for every offered card. Hidden/missing cards, invalid bounds, sparse evidence, pending or replaced evidence batches suppress that guidance. Early-run weak ratings explicitly note that build starters can matter.
- Historical frequency and evidence remain in the descriptive metadata; the click-through overlay remains unchanged. This is a qualitative heuristic, not a win probability or live-validated Skip evaluation.

## 0.10.96 — main integration candidate

The previous development line (`spirenet-policy-integration`, 0.10.87) adds the local SpireNet host, supported-build verification, managed setup/repair, replay verification, combat policy previews and dashboard integration. This candidate brings that development line and the following reliability and recommendation changes into main. Main previously carried 0.10.22.

### Changes since 0.10.87

- **0.10.88:** Read actual enchantment and affliction backing fields, including Tainted and stacked/disabled modifiers. Keep incomplete pile reads fail-closed. [Details](docs/card-modifier-readability.md)
- **0.10.89:** Unify recommendation evidence across reward, shop, choose-a-card and watchlist. Preserve true zero and missing data, expose source coverage, and prevent stale watchlist responses from replacing offer ratings. [Details](docs/recommendation-evidence.md)
- **0.10.90:** Reject invalid and offscreen card badge rectangles instead of clamping them onto unrelated content. [Details](docs/card-badge-bounds.md)
- **0.10.91:** Withhold the unsupported inverse-card-score Skip verdict. Card ratings and historical context remain available. [Details](docs/skip-abstention.md)
- **0.10.92:** Show each Combat Advisor preview's stop reason, hidden steps and unsimulated End Turn; do not present unequal previews as comparable outcomes. [Details](docs/combat-preview-coverage.md)
- **0.10.93:** Single legible badge score, explicit zero/unknown, signed small run-win deltas and clearer metrics. No anchor-coordinate change. [Details](docs/badge-readability.md)
- **0.10.94:** Align local card-cost modifiers in live memory and host comparison/serialization, preserving strict rejection of true mismatches. **After installing, run SpireNet → Repair SpireNet** to rebuild an existing local host with these patches. [Details](docs/card-cost-parity.md)
- **0.10.95:** Centre compact Skip context beneath the actual button bounds; show card-rating coverage and historical skip frequency without a fictitious Skip utility. [Details](docs/skip-context-anchor.md)
- **0.10.96:** Exclude incomplete coach-score composites from the shared blend so a missing support signal cannot artificially depress a measured baseline; preserve genuine zero and negative evidence. This is not a calibrated early-run or future-build-starter bonus. [Details](docs/context-evidence-coverage.md)

### Known limitations and validation

The recommendation heuristics are not win probabilities. Act-clear impact and independently evaluated Skip utility require additional validated outcome data. Exact game-render anchoring, DPI/clipping/animation behavior, prospective build-starter valuation and equal-horizon game-backed combat search remain open.

Windows CI runs automated reader, replay, recommendation, combat, SpireNet host, typecheck, build and installer checks. The full game-backed beta smoke test only runs when the required archive secrets are configured. A green build does not establish a successful live game session. See the [README](README.md) for development checks and the setup command.

Merging this candidate into main is not publishing a GitHub Release or creating a version tag.
