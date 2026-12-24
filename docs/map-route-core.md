# Current-act path planner (foundation, not a released overlay)

## Product intent

When the map opens between battles, draw a recommended route and optionally a
second route that optimizes a visibly different objective. A gold line should
lead through the chosen rooms, an alternative dashed line should be muted, and
a compact summary should show counts (e.g. 3 fights, 1 elite, 2 rests, 1 shop).
No clicks are intercepted. Route guidance disappears on travel, map close,
unknown/stale game state, or unverified geometry. A manual mode can select the
same route objective differently without redrawing the game.

## Implemented offline core

- Decode the saved map of the **current act only**, including the distinct
  start, boss and optional second boss. Directed edges are actual serialized
  child coordinates. Reject invalid, missing, duplicate, backwards, dangling or
  unreachable nodes and invalid ordered visited paths; do not infer a path
  from the appearance of adjacent coordinates.
- `parseMatchedCurrentAct` is a boundary for a _future_ live adapter: requires
  matching start time, act, exact v0.115 active-run schema 22, explicit standard
  solo mode, complete live relic list excluding Winged Boots, current visited
  coordinate and the actually legal next-node frontier. It never uses the save's old HP,
  hidden encounter attributes, future act maps, or seed prediction.
- Exact dynamic programming over the validated directed acyclic graph optimizes
  **explicit room-count preferences**. Safer: avoid elites first, prefer rests,
  fewer normal fights/unknown events, then treasure/shop. Rewards: favor elite
  and normal fight opportunities, treasure, rests/shop and fewer unknowns.
  These are preferences, not fitted survival or win probabilities. Counts
  exclude the already visited current room. Ties are deterministic.
- Tests use synthetic fixtures rather than claiming captured beta game data;
  include 128 independent exhaustive comparisons, identity/frontier mismatch,
  malformed/partial inputs, current-room advancement and a second boss.
  Run `npm run path:selfcheck`.

## Evidence and implementation gates

- The [active run migration registry](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Saves/Migrations/IMigrationSubtypes.cs#L58-L85)
  establishes schema 22 for active saves in this build. The [run serialization](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Saves/SerializableRun.cs)
  and [standard-mode save parser](https://github.com/namsy8471/SlayTheSpire2TierOverlay/blob/83b2396551d51349eca20ac556cb73a7191922e9/rust/crates/ov-gamestate/src/save/parser.rs#L60-L100)
  establish explicit mode/custom/modifier fields. This is not a claim about
  the separate post-run history-file schema. The [Winged Boots rule](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Relics/WingedBoots.cs)
  permits next-row free travel while charges remain; even when current routes
  coincide, future routes may differ. Abstain on any owned Winged Boots in this
  initial solver; later extend solver state with remaining charges.

- The public [0.115.0 build archive source index](https://github.com/Flaaax/STS2-source/commit/838dbced3bf16b02201c549e485af8ba032b5f57) identifies the same game generation. Its [saved map fields](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Saves/Runs/SerializableActMap.cs), [map point fields](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Saves/Runs/SerializableMapPoint.cs), [standard map graph](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Map/StandardActMap.cs) and [run state](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Runs/RunState.cs) corroborate the graph, terminal edges and visited ordering. Independent [public save-reader shape](https://github.com/ernop/sts2-mods/blob/289366f8067485d9cfc32876408779c32558f3cf/scripts/save2dump.py#L1-L11) corroborates the saved map and room types. This implementation uses only structural facts and an independent algorithm.
- Current [map renderer source](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Nodes/Screens/Map/NMapScreen.cs) and [map travel rules](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Map/MapTravel.cs) show why graph coordinates are not pixel coordinates and why the visible travelable state must be verified. Free-travel modifiers/relics (including Winged Boots) require additional modeling; do not recommend a standard-edge route while those can alter legal travel.
- Reuse the existing matched, read-only `CurrentRunSaveReader`, but add a separate map-open lifecycle with current live floor, verified mode/coordinate/frontier and generation fence; avoid repeated disk I/O or retaining full save JSON beyond the existing local matching path. Do not send maps or save content to remote services.
- Current `NMapScreen` native wrapper exposes open/travel flags only. The exact v0.115 game source and [independent FlatMap](https://github.com/ernop/sts2-mods/blob/289366f8067485d9cfc32876408779c32558f3cf/flatmap/FlatMapMod.cs) establish dictionary, travelable state, coordinate and pivot behavior, but native Scry access/read shapes and actual DPI, scroll, animation and clipping need recordable live fixtures. Confirm those against a real map before drawing over the game. A mini route overview can be a separate safe phase; no guessed anchors and no actionable live plan until mode and frontier are proven.
- Later evaluate cohort/patch-matched encounter statistics, actual live health, deck and rest/shop needs. Spire Codex [developer reference](https://spire-codex.com/developers) exposes encounter aggregates; verify denominators, cohort accuracy, terms and calibration before using them. Never treat a population average as a personal survival estimate. Keep visible unknown nodes unknown.

## Research benchmarks

- [BetterMapTools](https://github.com/customjack/sts2_BetterMapTools): selectable objectives and presets.
- [RouteSuggest](https://github.com/jiegec/STS2RouteSuggest/blob/master/README.md): safe/aggressive line comparison (older game version).
- [Spire Codex Mod](https://spire-codex.com/mod): danger-informed maps and encounter statistics.

No third-party source implementation or artwork is imported. This foundation is
intentionally not attached to any live overlay yet; Windows/game verification is
required before claiming route rendering works.


## Optional live observation probe (0.10.106 candidate, not an overlay)

To obtain the missing native bridge evidence, the experimental **opt-in** probe
reads only the current open map under the exact supported v0.115.0 / 5b7e59a8 build. It is
off by default. It runs in the isolated Scry reader and is limited to one
attempt per 2.5 seconds and eight changed observations per map opening. A
failed/held read or travel animation does not restart this sampling budget. It uses exact source
members `NMapScreen._mapPointDictionary`, `NMapPoint.Point.coord`,
`NMapPoint._state`, `RunState._visitedMapCoords` and the existing Godot Control
read methods. It compares dictionary keys/point coordinates, live counts,
versions, state/geometry on two samples and run/map identity. It deliberately
does not infer a pivot, anchor centre, clickable legal frontier, mode or
unobserved travel modifier from the native values.

For a developer run on Windows (close any already-running instance first):

```powershell
$env:SPECTRA_MAP_PROBE = '1'
npm run dev
```

For a packaged test install, close Reliquary and launch its existing executable
from the same PowerShell session after setting the variable. Open an ordinary
single-player map, wait a few seconds without moving it, scroll and stop, then
open/take another turn on the map. The local **Logs** tab will contain
`[map-probe]` entries if the supported build and native fields are readable.
A sample reports raw local/global positions, sizes, logical UI size (not physical desktop bounds), local visibility, exact
current map coordinates and source state enum. Capture the full map screenshot
alongside a matching stationary sample for geometry comparison, and share only
the specific map-probe line if you choose. An unavailable stage (including an unknown build) is honest
evidence of a missing native access or unstable read; it is not an empty map.

The probe does not write game memory, issue actions, read future acts, supply
a recommendation, or send observations to remote services. Its dedicated log
route bypasses the telemetry breadcrumb path (tested with the production log
writer), and its data is not part of journal/raw recommendation snapshots.
Turn it off by closing Reliquary and launching normally, or remove the
environment variable in the shell. Synthetic Scry fixtures are useful for
contract regressions, not proof of actual game positions, DPI, scroll or pivot.
Do not enable real route overlay until those are verified on the live game.
