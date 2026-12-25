# Multiplayer policy and one-action outcomes

This assessment is pinned to Reliquary 0.10.116
(`ae4c0270876a6b45ba25f1f679a0cce9fc79322e`), SpireNet v2.2 and the exact
SpireAdvisor inference server that Reliquary installs
(`e4e55d5c72b6e3ef425ffd2249d6d971ad799e6a`).

## TEAM observation versus eligible policy

- In multiplayer the driver emits one TEAM observation. Combat exposes the
  union of legal actions, with `ActingSeat = -1` when several seats can act,
  and action rows encode the actor seat in their original order. Remote
  prompts take priority over that union. Multi-seat RESET in SEAT view is
  refused. [H5 schema](https://github.com/YuuLuo/SpireNet/blob/v2.2/host/SpireHost.Obs/SCHEMA-ERRATA-H5.md)
  · [Action encoder](https://github.com/YuuLuo/SpireNet/blob/v2.2/host/SpireHost.Obs/Encoding/ObsEncoder.Actions.cs)
- The model can represent seat count and actor-seat references. Its six
  shipped checkpoint evaluations are standard A10. `seat_symmetry` is an
  architecture field and supplies no co-op evaluation evidence.
  [Model code](https://github.com/YuuLuo/SpireNet/blob/v2.2/py/spire/model.py)
  · [Checkpoint manifest](https://github.com/YuuLuo/SpireNet/blob/v2.2/models/manifest.json)
- The pinned server parses OBS and checks vocab, table layout and reset
  flags. The character selector maps negative `ActingSeat` to seat 0.
  Running that unchanged selector on a two-character fixture returned
  Ironclad for a shared frame and Silent for a seat 1 prompt. Thus a guest
  can have their checkpoint rejected by Reliquary's character check or
  have the server auto-switch to a different character. For same-character
  teams that check cannot establish local ownership. The server builds
  its distribution over the effective legal union after its own bans and
  returns the original integer row IDs even after sorting. Its infer
  request supplies no trusted local-seat or local-action mask.
  [Pinned server selection and inference](https://github.com/YuuLuo/spire-advisor/blob/e4e55d5c72b6e3ef425ffd2249d6d971ad799e6a/server/infer.py#L2071-L2500)
- `SpireAdvisorRuntime.inferReplay` sends the exact prior action row, OBS
  and reset flags. It checks character and Standard/Dread compatibility.
  Its final-call protocol has no actor restriction. Filtering the returned
  rows can preserve indices and individual scores, but cannot turn the
  server's union distribution into a validated local policy. Rewriting or
  renumbering TEAM action rows would also invalidate the recurrent replay
  history's `prev_action` references. No real weights or TEAM frame were run
  in this audit. Static schema support and selector execution do not establish
  that a shipped checkpoint completes TEAM inference.

## Host evidence needed for a model-free comparison

The current exact-replay path requires one restored local player. Its
one-row branch already verifies the requested action fingerprint and
records the consumed row and root observation hash in policy history.
`live_state_match` attests the restored root. It does not certify a
hypothetical successor against live game state. There are three additional
gaps even with a working multi-seat restore:

1. **Local outcome identity.** `ShadowDecisionSnapshot.Capture` takes
   `state.player` HP and block from `RunContext.LocalPlayer`. The other
   ally rows carry model ID and HP/block, but no seat or stable combat
   ID mapping. Thus identical classmates can be indistinguishable and
   a guest's HP cannot be attributed. Seat-aware action rows establish
   actor and target metadata, but do not identify the successor player
   metrics. Terminal summary HP has the same host-local meaning. The
   enemy list contains only currently living enemies, so a missing
   enemy row does not explicitly prove a kill or zero HP.
2. **Random effects.** The host state signature fingerprints simulated
   internals, while the live UI reports RNG as
   `replayed-not-directly-compared`. The wire reply lacks a branch RNG
   attestation or a determinism/fully-resolved outcome contract. Repeating
   the same simulation can reproduce the same guessed hidden state and
   is insufficient proof. A same-turn block or HP difference is still
   insufficient to show that the action had no unresolved randomness.
3. **Boundary.** The driver can stop at a subsequent decision without
   choosing it. A remote prompt or local follow-up selection means the
   one-action result is incomplete. Terminal or turn-finished summaries
   can omit a decision snapshot and have no seat-bound terminal metrics.
   The current reply cannot support a verified local delta for those cases.

Before building the comparison, have the host emit measurements for the
proven restored seat, bound to the exact replay revision, sealed root
decision, selected row and fingerprint. Export complete per-creature
observations by stable identity and an explicit terminal result. Provide
source-backed evidence for resolved randomness, or restrict that first
endpoint to effects independently shown deterministic for the restored
root and branch. Root and successor must both carry the same local seat
proof. Run one branch per selected admissible row and stop before any
remote action or prompt answer; abstain on unresolved outcomes, missing
metrics, or a turn/room change without an explicit terminal proof.
Show before/after measurements only. Tests should include two identical
characters, an action targeting a teammate, a remote prompt, unfinished
local selection, changed root hash, incomplete RNG proof, and a terminal
case with explicit local measurements.

This patch changes only documentation because those proof fields and host
measurements are unavailable in the pinned production reply. The solo
gate continues to apply.
