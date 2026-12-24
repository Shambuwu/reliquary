# Skip button anchor and offer context — 0.10.95

Base: PR9 `3190dad597d24015b526ddc89451e0be6122f609`.

## Position

`ScryGodotObject.computeGlobalPosition` sums Control top-left offsets;
`itemFraction` divides that position and the Control size by GlobalUi size.
Card holders already converted top-left to centre, but the reward SKIP branch
omitted half width/height. The renderer interpreted x/y as centre. For a button
at (600,600), size (200,40), viewport (1000,800), the old label centre was x=600
and its top y=628: left of centre and overlapping the button (bottom=640).

The SKIP branch alone now sends centre (700,620). Its context begins at the
button's bottom plus 8 CSS pixels, centred at x=700. No guessed offset or change
to other choice positions. Invalid/partially offscreen Skip rectangles are
rejected before any badge or hover panel. No viewport clamping moves a badge to
a different centre; its width/height clip to the available viewport area.

This uses the existing native coordinate contract. It does not reconstruct
ancestor transforms, arbitrary Godot scaling/rotation or ancestor clipping.
Uniform control/viewport scaling is covered by fixtures, not a live DPI claim.
When little space remains below the button, context is clipped rather than
moved over the button; the Windows viewport needs a live check.

## Useful context, no fabricated evaluation

The previous large panel permanently displayed an empty Skip evaluation beside
archetype WR. Existing inputs still do not evaluate unchanged deck versus each
addition at a common outcome horizon. PR6 abstention remains: null Skip score,
UNAVAILABLE decision, no inverse card score, threshold, new weights or verdict.

The compact neutral panel now shows:

- Highest available card rating, with rated/total offered cards. Partial coverage
  is explicitly labelled; unknown alternatives never become a Skip recommendation.
- Community skip frequency and published offer count, or an explicit missing
  rate/sample. These are historical aggregate context, not personalized odds.
- “No independent Skip estimate”, without a large empty metric.

The highest rating uses the unchanged shared evidence formula and settled
current-offer lifecycle. Duplicate offers remain counted; this does not add
per-instance upgrade estimates or claim comparable source cohorts. Existing
score-evidence detail remains in the accessible description.

The archetype WR is removed from this panel. `pickCoach` uses `numOrNull`:
finite numeric zero is preserved; null/absent/NaN become null, never zero. Tests
confirm that path. The screenshot's 0.0% therefore cannot be attributed to a
client missing-value fallback; without the original API response/denominator
we cannot distinguish a genuine upstream zero from an upstream placeholder.
Neither is promoted to Skip utility. No new endpoint or data collection.

## Validation

`npm run recommendation:selfcheck` exercises the actual native tree walk and
reward reader, production provider mapping and production StatPanels SSR.
It covers exact centre/bottom, doubled uniform scale, hidden button, invalid
bounds, partial ratings, duplicate coverage, pending/missing data and genuine
zero rates. The pre-fix reader fails the centre assertion (0.6 versus 0.7).
Existing scoring, lifecycle, badge, combat, reader/replay and SpireNet regressions
remain required, alongside typecheck and production build.

Live Windows/game placement, DPI and native ancestor clipping remain unverified.
No independent Skip model is claimed. Early-run/buildstarter valuation is outside
this patch. Version/lockfile 0.10.95; installer derives version; only the exact
stacked base is added to the Windows CI PR filter. No merge/tag/release.
