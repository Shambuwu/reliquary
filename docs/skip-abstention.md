# Independent Skip evaluation — 0.10.91

The previous code computed 100 minus the highest card rating, then used 50 as a
TAKE/SKIP threshold. A best rating of 93 produced Skip 7 and TAKE without ever
valuing the unchanged deck. This is not independent evidence for that decision.

Available inputs are community card ratings, offer-conditioned pair ratios,
coach similarity/support and an archetype's historical run winrate. Duplicate
counts reach the coach, but card IDs do not encode full upgrades, energy/draw
interaction, dilution, act-dependent future utility or comparable uncertainty.
The SpireNet planner evaluates verified combat successors; it is not a validated
reward/deck-addition versus unchanged-deck evaluator. Different rating coverage
or source cohorts cannot be treated as interchangeable action utilities.

The client now returns null Skip utility and UNAVAILABLE decision, retaining
card-rating/context data. The production Skip badge says SKIP NOT EVALUATED,
shows no numeric Skip score, and calls the card value Highest card rating.
It does not convert that rank into advice to take or skip. Existing unavailable
and pending paths, community context, score evidence and offer lifecycle remain.
No extra endpoint, arbitrary weights or causal interpretation is introduced.

Regression checks use the real client/provider and StatPanels static renderer:
93 remains the card rating while Skip score is null and decision unavailable;
rendered output contains no TAKE A CARD or SKIP RECOMMENDED verdict. The existing
missing evidence, duplicates, stale callbacks and card-bounds checks still run.
Live Windows game behavior and a genuine independent Skip model remain unverified.
A future model needs comparable unchanged/addition outcomes, per-instance cards,
current-run context, cohort provenance and calibrated uncertainty before choices.

Based on exact PR5 head 6e3e5193f5f130e0461742e39086e488b69b0919.
No exports, paid data, merge, tag or release. Package/lockfile 0.10.91;
installer name remains version-derived. CI adds only this stacked PR's base.
