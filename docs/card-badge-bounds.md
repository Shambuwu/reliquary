# Card badge viewport guard — 0.10.90

This is a narrow renderer guard, not exact game-render anchoring.

The inspected native dependency ships a JS loader and a native binary, without
Control/CanvasItem source or typed transform/clipping contracts. The repository
uses getGlobalPosition/getSize, or sums ancestor positions. That does not establish
scale, rotation, pivot, ancestor clipping, viewport canvas transforms or DPI.
Raw visible items also carry card model IDs, not instance identity; React keys
remain ID plus index. Duplicate/reorder/animation identity is not solved here.

The independent defect is reproducible without the native game: StatPanels
accepted NaN, infinite, zero-sized and offscreen card rectangles. Separate badge
clamps could move a shield back into view while its metrics belonged elsewhere.
The renderer now omits both badges and hover panels for card rectangles that are
nonfinite, nonpositive, or not entirely inside the normalized viewport. It never
clamps a rejected card back on screen. Partly offscreen cards are deliberately
hidden rather than claiming to know their clipping boundary. Non-card choices
are unaffected. Valid card artwork, styling and score evidence are unchanged.

The production StatPanels static-markup regression checks valid card rendering,
score/coverage/pickrate preservation, invalid centers, partially/fully offscreen
cards and invalid dimensions. Typecheck and production build are also required.
These tests do not verify actual native transforms, ancestor clipping, duplicates,
DPI, asynchronous animation or a live Windows overlay. A geometrically valid
stale rectangle can still pass; this patch does not claim to prevent all ghosts.

Base: PR #4 at afd366a5d54eb1ac9149c04b95e239560539fa1c.
Package and lockfile use 0.10.90; installer metadata derives the version.
Full native anchoring and visual flair remain deferred until transforms and
instance identity can be verified. No merge, tag or release is included.
