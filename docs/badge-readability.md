# Badge readability — 0.10.93

Based on PR7 `ea45f4076d57c0402540cfd0e535cd283ab5a170`.

The old shield printed positive scores twice and omitted zero from its central
position. StatPanels now uses one larger central value (including 0 and unknown
—) with a fixed SCORE caption, inside the existing emblem footprint.

The old integer rounding displayed both +0.4 and -0.4 Run delta as 0%, leaving
color as their only distinction. Percent metrics now show one decimal. Run delta
has an explicit plus or minus, with a signed <0.1% magnitude for nonzero values
that would round to zero; actual zero stays 0.0%, unknown stays —. Full underlying
values remain in the accessible description. Missing Smith picks no longer read
as zero in that description. Act WR remains unavailable and Skip is unchanged.

Metric columns use equal flexible tracks with content-aware minimums, tabular
numbers and slightly larger sans-serif labels. Negative text is lighter so all
metric text colors exceed 4.5:1 against every strip gradient endpoint, without
relying on text shadow. The existing shield palette, SVG, anchors, hitbox scaling,
animations, bounds guard and score-evidence logic are unchanged. No new claim of
native game-render anchoring is made.

Validation: `npm run recommendation:selfcheck` imports
`badge-readability-selfcheck.mjs`, which renders the production StatPanels with
React SSR and styled-components. Tests cover duplicate score removal, central
zero/unknown, signed fractional/tiny/extreme deltas, real zero, unknown Act/Smith
metrics, invalid bounds and strip contrast. The same new test fails on the old
renderer (two score values instead of one). Existing recommendation/provider,
combat, reader/replay and SpireNet checks, typecheck and build are also run.

Generate offline fixtures (no artwork/network requests):

```sh
BADGE_PREVIEW_DIR=/absolute/output/directory node scripts/badge-readability-selfcheck.mjs
```

Open `large.html` and `compact.html` locally at 1280×720. They are explicitly
marked SIMULATED and use artwork placeholders. They exercise the production
renderer with representative normalized bounds, not actual game geometry.

Screenshot verification was attempted but unavailable: the installed Chromium
launcher had no binary, Playwright's browser download returned HTTP 403/400, and
the cloud browser could not reach the local preview server. No screenshot or
pixel/overflow verification is claimed. Live Windows fonts, DPI, crowded cards,
hover and game artwork remain to be checked before considering this polish final.
