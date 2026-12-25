# Multiplayer Combat Advisor admission

Reliquary 0.10.116 requires a single-player replay checkpoint and a matching
single-player save in `src/main/index.ts`. The exact replay mapper in
`headless/spirenet-patches/ShadowReplayMapping.cs` independently requires one
restored player and checks observed replay ownership against a single owner.
The local seat probe provides diagnostic ordinals. An advisor needs a verified
mapping from the live local player through the checkpoint to the restored
host seat, bound to the replay and decision being advised.

## What SpireNet v2.2 exposes

- `LegalAction.Seat` is the actor's index in `RunState.Players`.
  `Decision.ActingSeat` identifies the screen owner or is -1 when multiple
  seats can act. `Decision.SeatMask` is built from legal rows when the
  decision is sealed. `ShapeHash()` includes the acting seat and each row's
  seat. [DecisionModel.cs](https://github.com/YuuLuo/SpireNet/blob/v2.2/host/SpireHost.Driver/DecisionModel.cs)
- The encoder writes `ActingSeat` to GLOBAL and emits `ActionC.Seat` from
  each action in decision order. The TEAM observation describes all seats.
  Multi-seat RESET in SEAT view is refused.
  [ObsEncoder.cs](https://github.com/YuuLuo/SpireNet/blob/v2.2/host/SpireHost.Obs/Encoding/ObsEncoder.cs)
  · [ObsEncoder.Actions.cs](https://github.com/YuuLuo/SpireNet/blob/v2.2/host/SpireHost.Obs/Encoding/ObsEncoder.Actions.cs)
  · [H5 observation contract](https://github.com/YuuLuo/SpireNet/blob/v2.2/host/SpireHost.Obs/SCHEMA-ERRATA-H5.md)
- The host's manufactured episodes put its local player at seat 0 and
  simulate the other seats through virtual clients. P1 prompts, including
  remote human choices, take priority over the P2 combat union. The source
  lists real-client comparison as open and host save/restore as out of scope.
  [Driver API §12](https://github.com/YuuLuo/SpireNet/blob/v2.2/host/DRIVER-API.md#12-multi-seat-runs-phase-h5-what-is-still-open)
- Shipped model evidence describes standard A10 evaluation. The
  `seat_symmetry` architecture flag does not establish co-op policy
  eligibility. [Model manifest](https://github.com/YuuLuo/SpireNet/blob/v2.2/models/manifest.json)

## Reliquary integration order

1. **Prove the local seat against the restored host.** Require matching
   checkpoint identity, exact ordered roster correspondence, a unique local
   identity, and verified replay ownership. Use observed teammate actions as
   historical context. Retain unknown owners as unknown and withhold advice
   whenever the proof fails. The simulated host's seat 0 has no special
   meaning for a real guest. Keep raw network IDs internal.
2. **Expose seat ownership from the same sealed decision as the observation.**
   The host snapshot now carries seat count, acting seat, seat mask and each
   row's actor seat. Multi-seat fingerprints bind the actor seat, and potion
   metadata resolves against that actor's belt. The replay-bound local
   ordinal still needs an independent proof. Do not infer it from the
   host's `LocalPlayer`, the acting seat or the set of legal rows.
3. **Check eligibility before policy inference or display at the root and
   after every branch.** Reject missing, contradictory, or out-of-range seat
   data and masks inconsistent with legal rows. At a remote-owned prompt,
   remote-only combat decision, or decision with no legal local input, stop
   before inference, forced End Turn, branch application, or display of a next
   step. For a shared combat decision, only rows whose actor equals the proven
   local seat may reach ranking, alternatives, or branch execution. A local
   action can target a teammate. The actor field determines whose input it is.
   If the local player ends their turn, close the preview. Never select a
   teammate's prospective action to advance it.
4. **Require explicit model and host eligibility.** The policy pipeline
   currently binds inference to the complete snapshot by row index and
   `PolicyTurn.planTurn` can fast-path a sole End Turn without inference.
   Admission must cover that fast path, cached continuation, and UI
   alternatives as well as ordinary ranking. The inactive adapter validates
   a proof bound to the decision signature and preserves original row indices.
   For now, the production solo planner rejects multi-seat roots and
   continuations before rendering or inferring another action. Keep original row indices and
   model outputs. Do not renormalize filtered scores or present them as
   validated co-op probabilities. Leave the single-player gates in place
   until checkpoint, host and model eligibility are demonstrated.

## Acceptance tests for activation

Test the production host-to-planner path with the same-model action in two
seats, duplicate potion slots, and a local effect that legally targets a
teammate. Test both local seat 0 and a guest. Use source-backed sealed decisions
covering a P2 union, a remote P1 prompt, remote-only End Turn, no local legal
row, mismatched masks, missing/invalid row seats, stale decision identity, and
a local branch that changes to a remote prompt. Assert no remote step, branch,
forced End Turn, or cache promotion. Then compare real 2P host and guest
recordings from consenting players before enabling the route.

### Explicit restored-seat state projection

The host has separate `CaptureForSeat` and `CompareForSeat` entry points
requiring an exact restored UInt64 identity and seat ordinal. An incorrect
ordinal, duplicate roster identity, or mismatched ID rejects instead of
selecting seat zero. Snapshot HP, block, energy, cards, relics, potions and
class state are those of the selected player. An additional seat-indexed
metrics list distinguishes same-character teammates, without exporting network
IDs. Legacy solo calls refuse multiplayer; the experimental calls are not
yet wired to the live request. These are local observations, not proof of
whole-team restoration, branch completion or RNG parity.
