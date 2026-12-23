# P0 recommendation evidence consistency — 0.10.89

This change addresses the reported P0 audit against 0.10.85 (`72b6d10`), checked
against the current integration branch plus PR #3. The original DOCX could not
be materialized in this workspace (Library directory-reservation failure); the
specific P0 findings supplied with the task were independently checked in code.

## Confirmed defects

- Reward panels used `baseline + 12 * log2(lift)`; watchlist and Skip used a
  multiplicative correction. Baseline 65 at 2× became 77 or 100 by surface.
- Missing `coach_score` was parsed as zero. Baseline 70 with such a row became
  46 through the 65/35 blend. With no baseline, coach-only 100 became 35.
- Nearby-winner support or draft take-rate could masquerade as a missing quality
  baseline. Neither measures the same quantity as the community Codex score.
- A watchlist result replaced offer-specific badge scores after loading. The
  badge, panel score and baseline rows could then disagree.

## Shared contract

`src/shared/recommendationScore.ts` is the only additive-card formula. It keeps
the existing watchlist multiplicative policy, existing lift bounds (0.25–4),
0–100 clamp and 65/35 community/coach ratio. This is a consistency correction,
not new calibration or a claim that those coefficients are statistically fit.

A finite community score in [0,100] is the baseline. A valid pairwise ratio
adjusts that baseline; without pair evidence it stays unchanged. A finite coach
score is the other score-bearing component. Weights are normalized over those
available components only. Zero is valid evidence; null, missing, nonfinite and
out-of-range scores are unavailable. A ratio alone, take rate or winner support
never creates a quality score. With no score-bearing evidence, score is null.

The result retains baseline, pairwise score, actual lift, coach score, normalized
weights and the available-source list. Coverage is the number of available
source types, not a sample size, probability or confidence interval. Confidence
is explicitly **uncalibrated** even with 3/3 sources. Existing confidence for
historical win-rate samples remains a separate concept. Tooltips and watchlist
details expose this distinction. Pick/buy rate, run-win delta and samples are
preserved rather than recalculated or relabeled.

Reward/choose-card/shop use one settled pair/coach batch. The same batch feeds
the existing Skip comparison; it no longer makes an independent coach request.
The badge is written once from current-offer evidence, never from watchlist
cache contents. Watchlist uses the same pure calculation; different actual
API evidence can still produce different scores. While requests are pending,
the available community baseline remains visible and context stays pending.
A failed context fetch leaves the baseline and truthfully reduced coverage.

Duplicates remain in draft and coach request bodies. Owned-copy filtering and
positive synergy evidence remain intact. Upgrade/enchantment changes invalidate
run-context caches; API version and run epoch also scope caches. A late response
from an old run cannot repopulate the new run's advice cache. Smith/grid surfaces
remain non-additive and keep their separate upgrade metrics. The current API
inputs carry card IDs/counts and relics, not complete per-instance upgrade or
modifier mechanics: cache invalidation does not claim to model those effects.
The visible-offer reader does not expose per-instance upgrade identity; that
reader/geometry work remains separate.

Skip is still `100 - best offered score`, clearly labeled relative, not a
probability. It now withholds a verdict if any offered card has no score, rather
than ranking an incomplete subset. An independent Skip utility model, validation
of score calibration, combat search and badge geometry/visual design are deferred.

## Validation

`npm run recommendation:selfcheck` checks missing versus real zero, coach-only
and baseline-only weights, neutral/invalid pair data, no-evidence behavior, API
parsing, duplicate preservation, winner-support separation, watchlist/Skip/
reward/shop parity for equal evidence, panel/badge agreement, idempotent rows,
watchlist callback isolation, upgrade cache identity and stale run callbacks.
It invokes the real `CodexClient` and provider layout entry point with HTTP/
Electron stubs, then renders the actual `StatPanels` component and verifies its
score, coverage tooltip and pickrate. It is included in the Windows build
workflow. It makes no live network calls or game-state writes.

Reader/modifier/replay/live-save checks, nine combat groups, SpireNet contracts
and turn-planning regressions, TypeScript checks and Electron-Vite production
build also pass. The renderer test is static markup, not a Windows overlay or
pixel/layout test. Live API distributions, Windows Scry/SpireHost, installation,
DPI/transforms/clipping/animation and real in-game async timing remain unverified.

The scoped draft PR is based on `fix/card-modifier-readability` (PR #3), preserving
0.10.88's modifier fix and the integration branch's potion/overlay work. Version
0.10.89 is aligned in package and lockfile; the installer name derives from that
version. Nothing is merged, tagged, installed or released. CI's existing PR
filter only targets main, so this stacked draft needs local checks until a
maintainer deliberately runs the appropriate workflow.
