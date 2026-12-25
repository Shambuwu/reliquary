<p align="center">
  <img src="resources/icon.png" width="112" alt="Reliquary" />
</p>

<h1 align="center">Reliquary</h1>

<p align="center">
  A transparent, click-through <b>Slay the Spire 2</b> companion overlay —<br/>
  deck tracker, deck-conditioned draft advice, and incoming-attack forecasts.
</p>

<p align="center">
  <a href="https://github.com/Shambuwu/reliquary/releases/latest">
    <img alt="Download Reliquary for Windows"
         src="https://img.shields.io/badge/Download%20for%20Windows-b47bff?style=for-the-badge&logo=windows&logoColor=white" />
  </a>
</p>

<p align="center">
  <a href="https://github.com/Shambuwu/reliquary/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/Shambuwu/reliquary?color=b47bff&label=latest" /></a>
  <img alt="Electron" src="https://img.shields.io/badge/Electron-33-47848F?logo=electron&logoColor=white" />
  <img alt="React" src="https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white" />
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-b47bff" />
</p>

---

**Reliquary** reads live game state directly from Slay the Spire 2's process memory and paints
a HUD over the game — no log files, no manual input. It's modeled on the Untapped.gg Companion,
rebuilt from scratch on Electron + React.

<p align="center">
  <img src="docs/media/home.gif" alt="The Living Spire home screen — relic gems orbiting the spire's crown, each one a live health indicator" />
  <br/>
  <sub>The <b>Living Spire</b> home — the four orbiting relic gems <i>are</i> the status display:
  Game / Overlay / Advisor / Live data, green when healthy, with an aurora over the crown while
  a run is being watched.</sub>
</p>

## Features

- **Deck tracker** — draw-pile odds grouped by type (Attack / Skill / Power / Other), with
  per-group draw-% and card counts. Collapsible, and draggable to reposition — and with the
  **Movable deck tracker** setting on, you can place it anywhere and drag its corner to set the
  space it may use; the cards arrange themselves to fit.
- **Draft advice** — a shared 0–100 heuristic rating for card rewards, choose-a-card,
  shops and the run watchlist, alongside community tier, pick rate, run-win impact and
  the evidence available for your deck. An unavailable observation is not a zero.
  The centered Skip panel gives qualitative card-rating guidance only when the
  current character, owned deck, relic IDs and complete reward are freshly readable
  and settled. It never presents an independently calculated Skip outcome. During a
  held or partial read, global ratings remain available but contextual guidance is
  withheld until the current evidence recovers. Run Intelligence keeps valid
  community-only or coach-only recommendations visible and labels incomplete
  network responses while retrying with backoff; an actual empty result is not
  a network failure.
- **Attack forecast** — total incoming damage and hit count from enemy intents, in combat.
- **The Codex** — a full in-app compendium of every card, relic, and potion, powered by
  Spire Codex community data (1M+ runs). Four views per kind — art grid, reading list,
  S–F tier list, and a sortable metrics table — filtered by search, type, rarity, keyword,
  and colour, sliced by cohort (Solo/2P/…/A10) and character, with pinning, comparisons,
  and keyword tooltips throughout.
- **SpireNet combat engine** — a dedicated dashboard tab explains the local simulation engine,
  checks the exact installed game build, shows host and worker status, and installs or repairs
  the game-specific host directly from Reliquary. Game assemblies and localization stay on
  your PC; Reliquary prepares the isolated host locally and starts workers automatically for
  complete live combat replays. Supported builds are shown in the tab.
- **Combat Advisor** — when a live state and its replay are verified against the local host,
  displays SpireNet policy suggestions and bounded action previews. Each preview identifies
  its stopping reason or hidden steps; planned End Turn does not simulate the enemy phase.
  A rejected or incomplete state deliberately withholds advice rather than guessing.
  **2–4-player co-op beta (v0.115.0)** uses the game's own MCR replay to
  reconstruct both players' observed actions and compare original combat checksums.
  It attempts immediate, settled card-effect comparisons for **your player only**
  as host or guest. This is not a multiplayer pretrained policy, does not advise
  teammates, does not simulate their future decisions, and withholds unresolved
  or random outcomes. Potions and full-turn previews are not supported in this beta.
  Repair SpireNet after installing this build. Actual game validation is still required.
  See [multiplayer replay boundaries](docs/multiplayer-replay-boundary.md).
- **Living Spire home** — the companion window opens on a living title scene: four relic gems
  orbit the spire's crown carrying Game / Overlay / Advisor / Live-data health, and one line
  under the title names what is happening (and what to do next, when something is needed).
- **Settings that stay out of the way** — overlay toggles, a plain-words health readout, a
  version picker for updates, and — folded under *Technical details* — a game-state inspector
  and a streaming log viewer for when something breaks.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/overlay-combat.png" alt="Deck tracker and attack forecast" /></td>
    <td width="50%"><img src="docs/screenshots/overlay-reward.png" alt="Deck-conditioned draft advice" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Deck tracker + attack forecast, in combat</sub></td>
    <td align="center"><sub>Deck-conditioned draft advice on a card reward</sub></td>
  </tr>
</table>

> The overlay shots use the built-in demo data (`SPECTRA_STUB`), hence the "stub data" badge.

## The Codex

Every number in the game, browsable: the same community data that powers the in-game draft
advice, as a compendium you can read between runs. One toolbar drives all four views —
grid, list, tier list, and table — and one cohort selection (bracket + character) governs
every score shown.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/codex-tier.png" alt="Codex — S–F tier list built from community win rates" /></td>
    <td width="50%"><img src="docs/screenshots/codex-table.png" alt="Codex — sortable metrics table with per-act pick rates" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Tier list — S–F bands from Codex Scores, full card art, click any entry to read it</sub></td>
    <td align="center"><sub>Metrics table — score, elo, win/pick rates, per-act pick rates; every column sortable and explained</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/codex-list.png" alt="Codex — list view with reading pane and recently viewed" /></td>
    <td width="50%"><img src="docs/screenshots/codex-relics-table.png" alt="Codex — relics metrics table" /></td>
  </tr>
  <tr>
    <td align="center"><sub>List view — framed card thumbs, tier chips, a reading pane, and your recently viewed entries</sub></td>
    <td align="center"><sub>Relics get the same treatment — columns without data for a kind simply aren't drawn</sub></td>
  </tr>
</table>

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/media/home.png" alt="Home — connected, watching a run" /></td>
    <td width="50%"><img src="docs/media/settings.png" alt="Settings — overlay toggles" /></td>
  </tr>
  <tr>
    <td align="center"><sub>Home, connected — all four gems green, aurora over the crown</sub></td>
    <td align="center"><sub>Settings — per-overlay toggles, including the movable deck tracker</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/media/settings-updates.png" alt="Settings — status readout and the version picker" /></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><sub>Status in plain words, and the version picker — updates only ever happen when you ask</sub></td>
  </tr>
</table>

## How it works

- **Game state** comes from process memory via a vendored native module (`untapped-scry`),
  read on a ~150 ms poll loop and diffed so the UI only updates on real change.
- **Card metadata** (names, types, costs, art) is fetched from the Untapped CDN.
- **Advice & stats** come from the Spire Codex API (`/api/cards`,
  `/api/runs/metrics/cards`, `POST /api/draft-advice`). Aggregate data refreshes on bounded
  status checks and a local age ceiling; replaced data invalidates dependent advice.
  The Codex tab caches catalogs and per-cohort metrics for cards, relics, and potions on disk
  and revalidates active views without hidden-view polling. See [freshness details](docs/codex-aggregate-refresh.md).
- Two windows share one React bundle via hash routing: a transparent, click-through,
  always-on-top **overlay** pinned to the game window, and a normal **dashboard**.

## Requirements

- Windows 10/11
- Slay the Spire 2
- Node.js 20+ for building from source (not needed by the packaged overlay)

## Getting started

### Install (just want to use it)

Grab the installer from the
[latest release](https://github.com/Shambuwu/reliquary/releases/latest) —
`Reliquary-<version>-KZS-Edition-setup.exe` — and run it. It installs for the current user with no prompts
and no elevation, which is also what lets updates apply silently later. The standard overlay
is bundled. The optional SpireNet combat engine additionally needs a supported local game build
and its managed setup. Launch Reliquary, then start Slay the Spire 2 (either order works).

Windows SmartScreen will warn on first run because the installer is unsigned: choose
**More info → Run anyway**. When a new version ships, Reliquary
[offers it to you](#updates) — nothing installs unless you ask.

### Set up or repair the Combat Advisor

Open the **SpireNet** tab and use its setup action for your supported installed game build.
The dashboard reports the verified profile, host status and replay matching. After updating
from a build with older host patches to development build 0.10.94 or later, select
**Repair SpireNet** and let it finish so the locally compiled host uses updated
card-cost and class-specific comparisons. Repair again after any newer host-patch build, including the 0.10.110 Juggling, 0.10.111 Genetic Algorithm, and 0.10.113 distinct-action cost, 0.10.114 distinct card modifier, and 0.10.115 local cost lifetime test candidates. An app update alone does not replace an already-installed host. If matching fails,
report the exact mismatch and supported game profile; see [combat diagnostics](docs/combat-preview-coverage.md)
and [local card-cost parity](docs/card-cost-parity.md).
Class-specific audit coverage and remaining test cases: [Regent](docs/regent-combat-coverage.md),
[Silent](docs/silent-combat-coverage.md), [Ironclad](docs/ironclad-combat-coverage.md),
[Necrobinder](docs/necrobinder-combat-coverage.md), [Defect](docs/defect-combat-coverage.md),
[Fool](docs/fool-combat-coverage.md).
[All potion coverage](docs/potion-combat-coverage.md) inventories the 67 non-deprecated, non-mock potion models;
[card replay-count parity](docs/card-replay-count-parity.md) documents independent base and temporary counters.
[Attack Potion replay coverage](docs/attack-potion-replay.md) documents a targeted choice-event fixture.

### Build from source (development)

```bash
npm ci
npm run dev          # launches the dashboard + overlay (electron-vite)
```

Try it without the game, using built-in demo data:

```powershell
$env:SPECTRA_STUB = 1; npm run dev
```

Build a Windows installer (NSIS → `release/`):

```bash
npm ci
npm run dist
```

Regenerate the app icon (`build/icon.ico` + `resources/icon.png`):

```bash
npm run icon
```

## Tests and development builds

```bash
npm run recommendation:selfcheck
npm run path:selfcheck
npm run telemetry:selfcheck
npm run combat:selfcheck
# Optional synthetic revision-key profile: npm run combat:selfcheck -- --profile-revision
npm run scry:reader:selfcheck
npm run spirenet:selfcheck
npm run journal:selfcheck
npm run journal:selfcheck:recorder
npm run journal:selfcheck:analysis
npm run journal:selfcheck:savescribe
npm run sts2:inspect:selfcheck
npm run typecheck
npm run build
```

Windows CI also runs the SpireNet host/patch and installer checks and publishes a CI artifact.
The local journal distinguishes observed choices from uncertain offer inference; see
[journal history evidence](docs/journal-history-evidence.md) for the read-only save gate and cohort limitations.
The full game-backed beta smoke test requires the configured archive secrets; otherwise it is
explicitly skipped. Automated fixtures are not a live game test. CI artifacts from pull requests
are test builds, not published releases; the release download above always points to the latest
published release. See the [development changelog](CHANGELOG.md).

**Known limits:** current ratings are uncalibrated heuristics. The data source does not establish
an independent Skip utility, the actual Act-clear effect of a card, or prospective build-starter
value. Incomplete coach evidence is excluded, while true zeros and supported negative context
remain meaningful. Card badge positioning is based on available game-memory geometry; exact
native transforms, clipping and animation attachment still need live validation. See
[score evidence](docs/recommendation-evidence.md), [context evidence](docs/context-evidence-coverage.md)
and [Skip anchoring](docs/skip-context-anchor.md).
The [current-act route planner](docs/map-route-core.md) is a validated offline foundation; the
live map overlay, geometry and frontier verification are not implemented yet.

## The native module

Reliquary reads game memory through small vendored native modules in `vendor/`
(`untapped-scry` — the memory reader — and `untapped-node-native` — Win32 window helpers).
They're bundled into the packaged app (electron-builder `extraResources`), so the installer
works out of the box with no extra setup. If the module ever fails to load, the app still
launches: the dashboard runs, `SPECTRA_STUB` demo mode works, and the overlay waits for the game.

## Hotkeys

| Shortcut | Action |
| --- | --- |
| `Ctrl + Shift + H` | Hide / show all overlays |

## Tech stack

Electron 33 · React 18 · TypeScript · styled-components · electron-vite · electron-builder ·
PostHog (diagnostics).

## Updates

Updates are **user-driven**: Reliquary checks GitHub Releases on its own, but it only ever
*announces* — nothing downloads and nothing installs unless you ask. When a new version exists,
Home says so and offers an **Update** button ("Not now" is remembered per version, so it won't
nag until something newer ships).

**Settings → Updates** has a version picker listing every published release — pick any of them,
newer *or older*, and Reliquary fetches that exact installer, so rolling back from a bad release
is the same one click as updating. Downloads are verified against the release's sha512 before
anything runs, and installing is silent — no wizard, no elevation prompt — kicked off only by
the **Restart to install** button once a download is staged.

Set `SPECTRA_NO_UPDATE=1` to disable update checks entirely.

## Diagnostics

Reliquary reads another process's memory and paints a click-through window over a game. When
that breaks it usually breaks *silently* — no error, just an overlay that stopped showing
numbers. So the app reports crashes and degraded states (game not found, native module missing,
Codex rate-limited, a panel that failed to render) to PostHog, with breadcrumbs and recent log
lines attached so the cause is reconstructable.

**What diagnostics send:** a random install ID, device/app context, usage events, error messages,
stack traces, and recent breadcrumbs/log snippets. Logs can include card or encounter IDs.
Reports are enabled by default, and PostHog receives normal network connection metadata.
Sensitive named fields and common home-directory paths are scrubbed, but this is not a guarantee
that arbitrary diagnostic text contains no personal or gameplay details.

Turn diagnostic reports off with `SPECTRA_TELEMETRY=0`, or with the **Diagnostic reports**
switch in Settings. It stops new reports and revokes queued sends; requests already transmitted
cannot be recalled. **Settings → Technical details** shows reporter status.

Separately, online deck advice sends character, deck, relic and offered-card identifiers to the
Spire Codex API to calculate recommendations. The diagnostics switch does not disable that service.
Reliquary also reads local game saves for run history and matching combat checkpoints, without
writing to the game's saves.

Builds ship with a PostHog *project* key baked in, so reporting works out of the box. That key is
write-only — it can send events and nothing else, grants no read access, and is extractable from
any built binary regardless of where it is stored, so there is nothing gained by hiding it.

To point a build at a different project, or to omit the baked-in reporting key:

```bash
POSTHOG_KEY=phc_yourkey npm run dist   # your own project
POSTHOG_DISABLED=1 npm run dist       # no built-in reporting key
```

## Disclaimer

Reliquary is an **unofficial**, personal/educational project. It is not affiliated with or
endorsed by MegaCrit (Slay the Spire) or Untapped.gg. Reading game memory and using third-party
APIs may conflict with a game's or a service's terms of use — use at your own risk.

## Acknowledgements

Reliquary is only possible thanks to the data behind it:

- 💜 **[Spire Codex](https://spire-codex.com)** — for the card stats and deck-conditioned
  draft-advice API that powers every recommendation Reliquary makes. Thank you!
- **[Untapped.gg](https://untapped.gg)** — for the Slay the Spire 2 card-metadata CDN, and for
  the Companion overlay that inspired this project.
- **[MegaCrit](https://www.megacrit.com)** — for making Slay the Spire 2.

## License

[MIT](LICENSE) © KZS for this fork's modifications. The upstream copyright notice is retained
in [LICENSE](LICENSE). The vendored native module and third-party assets or APIs remain the
property of their respective owners.

### Co-op live-read update (0.10.120)

Local deck identity now uses the game-owned top-bar player reference when exact numeric IDs cannot be read. Exact multiplayer replay proof is still required for Combat Advisor comparisons; unsupported or incomplete states remain paused. No new SpireNet repair is needed if the 0.10.119 host is already repaired.

### Campfire reader stability (0.10.121)

Read the game-created local campfire buttons rather than computed options getters. An unavailable item/offer read no longer triggers a full reader restart. Exact co-op player IDs remain a separate unresolved replay requirement.

### Exact co-op snapshot beta (0.10.126)

The Windows companion can fall back to a read-only, lossless PSS snapshot when the older reader cannot supply exact multiplayer IDs or MCR events. It uses the managed .NET runtime installed by SpireNet; the setup includes the framework-dependent bridge. Only the local player's deterministic, verified immediate card effects are compared. The reader derives Ancient choice history keys from the captured title and stops repeated snapshots on immutable failures, with a global cooldown. Event-history variables follow the pinned game's JSON converter, retaining supported exact values and omitting only demonstrated unsupported types. A private immutable snapshot is projected once, and transient failures can recover on a newer stable observation after cooldown. Co-op uses a single lower-priority replay worker and at most two sequential local card comparisons; the illustrated options are not a full-turn sequence. CA off stops the calculation workers. If co-op disconnects or freezes occur, disable Combat Advisor and close Reliquary to isolate the issue. Actual co-op gameplay and performance are still beta; see [lossless snapshot boundary](docs/multiplayer-lossless-snapshot.md).

### 0.10.127 — private co-op freeze test

This build adds an optional local test. It does not claim to fix game freezes.

1. Start Reliquary and join co-op combat. Press **Ctrl+Shift+F9**.
2. Choose **Baseline**, then **Capture only**, then **One root replay**, one at a time.
   Each test stops after 20 seconds. Remain at the same settled combat decision
   where practical. Do not continue to another test after a freeze.
3. At the first freeze, press **Ctrl+Shift+F10**. F9 also stops a running test.
4. F9 → **Open local report** opens the location of `coop-trial.json`.
   Copy this short file manually if you choose to share it. Each test replaces
   the previous report, so copy it before starting another test.
5. Restart Reliquary after testing to resume your unchanged settings.

Tests suppress advice, and stop Reliquary's reader and simulator at completion.
A root test runs at most one replay and no candidate branches. Capture-only
starts no simulator. The report contains relative timing samples and a mode
label. CPU and RSS describe Electron's main process only. Snapshot phase
durations are cumulative within the sidecar, and reach the report on a later
reader poll. Missing phases mean that stage was not observed, not zero cost.
Game FPS, hard faults and game-process CPU are not measured. For optional
visual corroboration, enable Windows Game Bar's FPS widget before the test and
note the approximate time of a visible freeze. There is no automatic frame
correlation, upload or telemetry for this report. If Reliquary itself becomes
unresponsive, close it through Windows Task Manager.

### 0.10.128 co-op acquisition isolation

Native game polling and process detection pause while the PSS helper is alive, including teardown. They resume after close. Fresh live-state matching remains required. Fixed numeric phase markers now reach the local trial report immediately. This corrects overlapping acquisition; actual game freeze resolution is unverified. Existing F9/F10 controls remain. Poll silence during capture is intentional.
