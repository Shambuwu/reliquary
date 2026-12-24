# Early-run card scoring: research checkpoint (v0.115)

Current reward scoring combines community quality, relative pairwise pick
behavior and pick-coach deck evidence (65/35 if both sources are complete).
The coach request contains character, offer, deck and relics, not the current
act/floor/ascension. A good future enabler could be undervalued, but this alone
does not identify which card or quantify its value. Do not equate per-act
pick rate, eventual full-run win association, or missing synergy with Act
clear probability.

December 24, 2026 source review:

- [Gaistou Act 1 analysis](https://gaistou.github.io/sts2-stats/): about
  512k main-branch solo standard runs, Act 2 reached as the endpoint, compared
  by ownership at floor 9. This has a landmark/selection limitation and
  does not compare the same reward offers (notably runs ending before floor
  9). A current v0.115 cohort, uncertainty and reuse terms were not verified.
- [Gamer of Passion analysis](https://gamerofpassion.com/slay-the-spire-2-card-win-rates/):
  about 1.15M solo standard runs v0.98–v0.111, with choices conditioned on
  offer and moment. The endpoint is whole-run win, not Act 1 survival; rows,
  cohort denominators and reuse terms were not verified.
- [Spire Codex API](https://spire-codex.com/developers) exposes per-act card
  pick rates, not a prospective Act-clear effect. The raw export was denied
  and was not retried. [STS2 Runs](https://sts2runs.com/community) and
  [NoRogues](https://sts2.norogues.gg/download) did not establish applicable,
  openly reusable v0.115 samples in this check.

No data or scores from these analyses are bundled. Do not add a blanket
starter bonus or claim causality. A separate observational Act 1 measure
would need compatible patch/mode/character/ascension cohorts, full offer
and selection, floor, pre-choice deck, and the actual Act 1 endpoint with
early deaths included and abandoned runs handled explicitly. Compare within
compatible offer contexts, publish denominators and uncertainty, validate
on held-out runs, and display only when covered. A local journal can be
audited for this prospective data shape; one player's sample isn't a
community win-rate estimate. No new uploads or telemetry are authorized by
this research. A qualitative, source-backed self-enabling mechanic label
might explain a build starter, but does not justify a numerical bonus.
