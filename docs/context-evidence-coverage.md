# Incomplete coach evidence — 0.10.96

Based on PR10 `35d38db5ebdfc635400f439a46a3bdffa701d1c2`.

## Confirmed issue

The public [pick_coach implementation](https://github.com/ptrlrd/spire-codex/blob/956c6f14abf5a286af66824bfe446c34ff057855/backend/app/services/run_vectors.py)
constructs coach_score from positive archetype commitment delta and support in
nearby winning decks. It substitutes zero for absent terms. In particular,
`winner_support` is null when no winning neighbours are available, while a
zero commitment delta still yields numeric coach_score=0.

Reliquary previously treated that incomplete composite as a complete rating.
With neutral pair context, community baseline 80 and incomplete coach 0, its
existing blend yielded 52 (80×0.65). No negative winner evidence justified that
extra suppression. The same problem can occur at any phase; small decks do not
automatically imply missing evidence, and deck size is not used as an Act proxy.

The parser now accepts a coach score into the shared blend only when both
commitment_delta and winner_support are finite, with support in [0,100]. Raw
components remain available. A genuine zero component is retained. A missing
component omits the composite rather than pretending it was zero or inventing
a replacement. Existing available-source weight normalization then preserves the
community/pair result. This is symmetric: an incomplete positive coach composite
is also omitted. No new weight, threshold by Act/deck size, or baseline floor.

## Evidence limits and future-potential request

`pollNGame` carries the real currentActIndex, but the current advice requests
send character/deck/relics/offers, not phase-conditioned utility. Complete deck
capture and upgrade/run lifecycle gates remain unchanged. Duplicate deck counts
continue to reach the coach. No phase is guessed from deck size.

The [draft scorer](https://github.com/ptrlrd/spire-codex/blob/956c6f14abf5a286af66824bfe446c34ff057855/backend/app/services/draft_recs.py)
returns conditional/overall take rates and at most five reasons. They are
preferences, not independent card quality or win probability. The nearby-winner
coach returns a support percentage and similarity, but not its actual n_top,
matched query-feature coverage or calibrated uncertainty. The draft-advice
response likewise lacks the per-term offers/picks used to build its source
cache. Similarity is not a calibrated confidence weight.

These contracts support the missing-evidence fix, not a statistically justified
continuous shrinkage schedule, blanket early-run bonus or build-starter flag.
The existing pair adjustment remains unchanged, labelled heuristic; this patch
does not newly use pickrate/support as card quality. Measured negative pairs and
complete coach zeros still lower scores. An observed positive future enabler
signal would require phase-aware longitudinal additions/outcomes, acquisition
availability, comparable cohorts and support/uncertainty denominators. None is
established here. The public source revision is pinned for semantics, not claimed
to identify the deployed API snapshot or reproduce Bal's particular offer.

## Regression and scope

Fixtures use the real CodexClient response parser, shared score, production
provider and StatPanels static renderer. Starter-like and established decks with
duplicates cover strong/medium/weak/zero baselines, neutral and negative pairs,
missing and true-zero coach terms. Baseline 80 stays 80 when winner support is
missing; true complete coach zero still yields 52; complete coach 40 yields 66;
negative pair 0.5× without coach yields 40. Partial nonzero coach scores are also
excluded. Reward/shop/choose-card/watchlist/Skip context share the result.
The old parser fails the new missing-evidence test. UI evidence coverage excludes
the incomplete coach. Existing async/reset/upgrade tests remain unchanged.

Local recommendation, combat, Scry reader/replay and SpireNet self-checks,
typecheck and production build are required. The .NET host contract check is
skipped locally when its SDK is absent, and remains required on Windows CI.
No live Windows/game or prospective build-starter effectiveness claim.
Package/lockfile 0.10.96; installer derives version; CI adds only this PR's exact
base. No merge, tag, publication, new endpoint or collection of private data.
