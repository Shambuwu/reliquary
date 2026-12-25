# Multiplayer Combat Advisor prerequisites

On a fresh native roster of more than one player, Combat Advisor reports
**Multiplayer unsupported** before starting the single-seat host. The reader's
`RunState._players` list length establishes that case. A held, unreadable,
or one-entry roster does not prove a solo run. The existing single-seat
checkpoint, save, owner and state checks continue to apply.

SpireNet v2.2 can start two-to-four-seat TEAM-view runs with ordered characters.
Its host owns seat zero and pumps the other seats through virtual clients.
Combat presents legal rows across seats and gives an outstanding prompt its
own decision. Its offline multiplayer MCR replayer uses recorded timing and
checksums across all players. Reliquary's live adapter is a different path:
it requires one restored seat, one recorded owner, local-target checks and a
matching single-player save. Its model library chooses a pinned checkpoint
by local character. The upstream architecture has a seat-count input, but
this alone does not establish eligibility of Reliquary's packaged checkpoints
or recurrent inference protocol for TEAM-view observations.

1. Capture consenting two-player host and guest sessions. Verify the fresh
   roster, exact local seat, ordered owners, targets, remote actions and choice
   prompts. Establish whether the live replay header and local save are enough
   to restore the same checkpoint on both peers. Use exact IDs internally.
2. Reconstruct those captures offline with v2.2 multiplayer replay semantics.
   Require parity across both seats and the authoritative action order before
   choosing advice for the local player. Cover remote play, remote card
   selection, shared turn transitions, potion targeting and desync rejection.
3. Establish a supported TEAM-view checkpoint and seat-specific action
   eligibility. Only then enable a bounded local preview. Unknown remote
   future decisions stay unknown.

Current attack intent rows expose labels and repeat counts without an exact
local-player target. They do not substantiate a co-op local HP forecast.
Current Codex metrics use aggregate brackets and the deck coach request has
no co-op cohort selector. Co-op-specific score validity remains unverified.

Sources: [SpireNet v2.2 host contract](https://github.com/YuuLuo/spirenet/blob/v2.2/host/README.md#multi-seat-runs-2-4-seats-phase-h5),
[multi-seat roles](https://github.com/YuuLuo/spirenet/blob/v2.2/host/SpireHost.Driver/Multiplayer/MultiSeatRun.cs),
[model architecture](https://github.com/YuuLuo/spirenet/blob/v2.2/README.md).
