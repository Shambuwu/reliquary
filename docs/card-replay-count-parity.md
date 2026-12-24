# Per-instance card Replay Count parity

Base: PR22 corrected `de19276850cd5bf29b4e7e6cc6fc293c9dc9d326`.

## Source contract

The [v0.115 CardModel](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/CardModel.cs#L482-L512)
has two independent integer backing fields (`_baseReplayCount`, `_extraReplayThisTurn`).
The former persists across turns; the latter is cleared at turn cleanup
([lines 1798–1800](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/CardModel.cs#L1798-L1800)).
The game applies enchantment and other effects to derive actual play count;
these two counters are not the total number of plays or a simulated policy outcome.

Concrete examples from the same pinned source:

- [Soldiers Stew](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Potions/SoldiersStew.cs#L24-L34)
  increments every current combat card tagged Strike in the targeted player's
  `AllCards`. It can affect several identical card IDs independently.
- [Transfigure](https://github.com/Flaaax/STS2-source/blob/838dbced3bf16b02201c549e485af8ba032b5f57/src/Core/Models/Cards/Transfigure.cs#L29-L39)
  selects a particular card from the hand, modifies its cost where appropriate,
  and increments its base replay count. Other copies need not have that value.

Before this change the reader, matcher and decision signature omitted both
counters, so replay could be accepted even if a known card-instance counter
differed. This does not establish that the current host actually loses either
effect during replay.

## Targeted change and tests

The production pile reader observes the two fields independently for every
combat card, on all classes and five piles. Each observation must be a safe
nonnegative 32-bit integer and agree with a second read. Missing, malformed
or changing native fields are omitted, not assumed zero; an invalid explicit
transport observation cannot be used as evidence. Ordinary deck/offer reading
does not request those extra native reads.

The host compares observed `base_replay_count` and `extra_replay_this_turn` to
the corresponding reconstructed getters at the existing ordered card position,
alongside identity, upgrade/modifiers and cost. It also serializes actual
engine getter values into the per-decision state signature. Known true zero
is valid. Unknown observations are not independently verified. An actual
mismatch is not ignored or replaced with the host's value.

Native get-only fixtures exercise the production pile reader, projection and
JSON, including duplicate Strike IDs, zero, cumulative base versus temporary
values, mutable updates and invalid/missing or torn fields. The existing
Windows CI-required compiled C# contract fixture now receives those JSON
expectations and verifies both real production card matcher and serializer,
including wrong-position duplicates and malformed observations.

This is source-backed contract verification, not a game-backed replay or
confirmation that this addresses all potion/card effects. Co-op remote player
state, enchantment-derived replay counts, global replay hooks, and exact
resulting combat outcomes are not independently proven by these fields.
