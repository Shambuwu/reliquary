using System;
using System.Collections.Generic;
using MegaCrit.Sts2.Core.Multiplayer.Replay;
using MegaCrit.Sts2.Core.Runs;

namespace SpireHost.Driver;

/// <summary>
/// MCR counters which are not part of SerializableRun. Applied immediately after
/// SetUpSavedSinglePlayer and before Launch / LoadIntoLatestMapCoord.
/// </summary>
public sealed record ShadowReplayHeader(
    uint NextActionId,
    uint NextChecksumId,
    uint NextHookId,
    IReadOnlyList<uint> ChoiceIds,
    IReadOnlyList<uint> RewardIds);

/// <summary>
/// One-shot replay bootstrap for the cross-platform shadow worker. The request
/// is armed before RunEpisode; the registered lifecycle consumes it at the
/// exact pre-Launch point. It is process-local and never writes to the live game.
/// </summary>
public static class ShadowReplayBootstrap
{
    private static ShadowReplayHeader? _pending;

    public static void Arm(ShadowReplayHeader header)
    {
        if (_pending != null)
        {
            throw new InvalidOperationException("A shadow replay bootstrap is already armed.");
        }
        _pending = header ?? throw new ArgumentNullException(nameof(header));
    }

    public static void Clear()
    {
        _pending = null;
    }

    internal static void Apply(RunContext ctx)
    {
        ShadowReplayHeader? header = _pending;
        if (header == null)
        {
            return;
        }

        // Consume before calling into game code. An exception must not leak the
        // header into a later request handled by the same worker process.
        _pending = null;

        var runManager = RunManager.Instance;
        if (runManager.State == null || !ReferenceEquals(runManager.State, ctx.Run))
        {
            throw new InvalidOperationException("Shadow replay bootstrap did not run against the restored RunState.");
        }

        runManager.ActionQueueSet.FastForwardNextActionId(header.NextActionId);
        runManager.ActionQueueSynchronizer.FastForwardHookId(header.NextHookId);
        runManager.ChecksumTracker.LoadReplayChecksums(new List<ReplayChecksumData>(), header.NextChecksumId);
        runManager.PlayerChoiceSynchronizer.FastForwardChoiceIds(new List<uint>(header.ChoiceIds));
        runManager.RewardsSetSynchronizer.FastForwardRewardIds(new List<uint>(header.RewardIds));
    }
}

internal sealed class ShadowReplayBootstrapLifecycle : IRunLifecycle
{
    public string Name => "shadow:replay-bootstrap";

    public void OnRunSetUp(RunContext ctx) => ShadowReplayBootstrap.Apply(ctx);

    public void OnRoomEntered(RunContext ctx) { }

    public void OnEpisodeEnd(RunContext ctx) => ShadowReplayBootstrap.Clear();
}
