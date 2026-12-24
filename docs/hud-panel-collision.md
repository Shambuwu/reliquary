# Deck tracker / Run Intelligence collision
The classic tracker reported its bottom Y coordinate; the movable tracker did
not report any bounds at all. In the 1920 × 1080 fixture a default movable
tracker at (0,162)-(268,582) and default watchlist at
(left=12, top=172.8, width=252, height=497) overlap. This was reproduced using
the existing production positioning hook before the patch.

Both tracker variants now report their occupied viewport CSS rectangle from
the rendered element. The classic tracker additionally reserves its separate
control rail and its full column even when visually peeking. For the movable
tracker the observed box is the content-sized shell (or the collapsed reopen
button), not its stored resize budget. Report on element resize, position
changes, viewport resize, transition completion and remove the obstruction
when the tracker unmounts.

Auto-placement applies only to the default/unmoved watchlist, and only while
the tracker is actually shown in combat. If its preferred box intersects the
tracker plus a 12 CSS-pixel gap, the watchlist tries below it (shrinking the
scrollable height down to its minimum usable size if necessary), then beside
or above it. A manually dragged or resized watchlist retains its placement;
double-click reset restores the default layout behavior. If no usable slot
exists, preserve the normal position rather than claim a collision-free
layout or forcibly hide/move either panel.

This is single-obstacle docking, not complete HUD layout or native game
geometry verification. It does not account for the game hand/enemies,
watchlist detail rail, other independently placed overlays, overflowing
shadows, or every intermediate animation frame. A live Windows game check is
still required for DPI/zoom and interaction behavior.

Run `node scripts/hud-panel-selfcheck.mjs` (also called by
`npm run recommendation:selfcheck`). It renders the production positioning
hook via SSR and verifies the reproduction, measurement union, conditional
docking, collapsed/reopened and hidden tracker states, window sizes, manual
placement preservation, and an impossible-fit fallback. SSR cannot exercise
real browser ResizeObserver/drag events; the regression checks the geometry
input/output contract rather than claiming native validation.
