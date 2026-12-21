using System.Reflection;
using System.Text.Json;
using Godot;
using HarmonyLib;
using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Debug;
using MegaCrit.Sts2.Core.Entities.Multiplayer;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.GameActions;
using MegaCrit.Sts2.Core.GameActions.Multiplayer;
using MegaCrit.Sts2.Core.Logging;
using MegaCrit.Sts2.Core.Modding;
using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.Saves;

namespace Reliquary.ReplayBridge;

/// <summary>
/// Flushes STS2's own CombatReplayWriter after resolved actions and player choices.
/// The mod does not add, remove, reorder, or mutate any game action.
/// </summary>
[ModInitializer(nameof(Initialize))]
internal static class ReplayBridgeMod
{
    private const string HarmonyId = "reliquary.combat-replay-bridge";
    private const int SidecarSchema = 1;

    private static readonly Harmony Harmony = new(HarmonyId);
    private static readonly object FlushLock = new();

    private static ActionExecutor? _attachedExecutor;
    private static PlayerChoiceSynchronizer? _attachedChoices;
    private static Action<GameAction>? _afterActionHandler;
    private static Action<Player, uint, NetPlayerChoiceResult>? _choiceHandler;
    private static long _generation;

    public static void Initialize()
    {
        MethodBase? target = AccessTools.Method(typeof(RunManager), "InitializeShared");
        if (target is null)
        {
            throw new MissingMethodException(typeof(RunManager).FullName, "InitializeShared");
        }

        Harmony.Patch(
            target,
            postfix: new HarmonyMethod(typeof(ReplayBridgeMod), nameof(AfterInitializeShared)));

        Log.Info("[Reliquary Replay Bridge] Installed.");
    }

    /// <summary>
    /// InitializeShared constructs the ActionExecutor, choice synchronizer and the game's own replay writer.
    /// The postfix runs after those systems and their normal listeners have been initialized.
    /// </summary>
    private static void AfterInitializeShared()
    {
        try
        {
            Attach(RunManager.Instance);
        }
        catch (Exception ex)
        {
            Log.Warn("[Reliquary Replay Bridge] Could not attach to the run: " + ex.Message);
        }
    }

    private static void Attach(RunManager manager)
    {
        ActionExecutor executor = manager.ActionExecutor;
        PlayerChoiceSynchronizer choices = manager.PlayerChoiceSynchronizer;

        if (ReferenceEquals(executor, _attachedExecutor) &&
            ReferenceEquals(choices, _attachedChoices))
        {
            return;
        }

        Detach();

        _afterActionHandler = OnActionExecuted;
        _choiceHandler = OnPlayerChoiceReceived;
        executor.AfterActionExecuted += _afterActionHandler;
        choices.PlayerChoiceReceived += _choiceHandler;

        _attachedExecutor = executor;
        _attachedChoices = choices;
        Log.Info("[Reliquary Replay Bridge] Attached to the live combat action and choice streams.");
    }

    private static void Detach()
    {
        if (_attachedExecutor is not null && _afterActionHandler is not null)
        {
            _attachedExecutor.AfterActionExecuted -= _afterActionHandler;
        }

        if (_attachedChoices is not null && _choiceHandler is not null)
        {
            _attachedChoices.PlayerChoiceReceived -= _choiceHandler;
        }

        _attachedExecutor = null;
        _attachedChoices = null;
        _afterActionHandler = null;
        _choiceHandler = null;
    }

    private static void OnActionExecuted(GameAction action)
    {
        // AfterActionExecuted is raised before ActionExecutor clears CurrentlyRunningAction.
        // Wait one process frame and write only if the action queues have actually gone idle.
        try
        {
            if (Engine.GetMainLoop() is SceneTree tree)
            {
                SceneTreeTimer timer = tree.CreateTimer(0.05);
                timer.Timeout += () => Flush("action-quiescent", requireQuiescent: true);
            }
            else
            {
                Flush("action-completed", requireQuiescent: false);
            }
        }
        catch (Exception ex)
        {
            Log.Warn("[Reliquary Replay Bridge] Could not schedule a quiescent flush: " + ex.Message);
            Flush("action-completed-fallback", requireQuiescent: false);
        }
    }

    private static void OnPlayerChoiceReceived(Player player, uint choiceId, NetPlayerChoiceResult result)
    {
        // Persist the choice while the action is waiting for its continuation.
        Flush("player-choice", requireQuiescent: false);
    }

    /// <summary>
    /// Called only on the game thread. The game's own writer serializes the checkpoint and event list.
    /// A quiescent flush is published only after the action executor and all queues are idle.
    /// </summary>
    private static void Flush(string reason, bool requireQuiescent)
    {
        lock (FlushLock)
        {
            try
            {
                RunManager manager = RunManager.Instance;
                if (!manager.IsInProgress || !CombatManager.Instance.IsInProgress)
                {
                    return;
                }

                if (requireQuiescent &&
                    (manager.ActionExecutor.IsRunning ||
                     manager.ActionExecutor.CurrentlyRunningAction is not null ||
                     !manager.ActionQueueSet.IsEmpty))
                {
                    return;
                }

                var writer = manager.CombatReplayWriter;
                if (!writer.IsEnabled || !writer.IsRecordingReplay)
                {
                    return;
                }

                // SaveManager returns a Godot user:// path. The game writer needs that virtual path,
                // while System.IO sidecar operations need the corresponding physical filesystem path.
                string godotReplayPath = SaveManager.Instance.GetProfileScopedPath("replays/latest.mcr");
                manager.WriteReplay(stopRecording: false);
                string replayPath = ProjectSettings.GlobalizePath(godotReplayPath);

                var file = new FileInfo(replayPath);
                if (!file.Exists || file.Length == 0)
                {
                    throw new IOException("The game's replay writer returned without producing latest.mcr.");
                }

                var sidecar = new ReplayBridgeSidecar
                {
                    SchemaVersion = SidecarSchema,
                    Producer = "reliquary-replay-bridge",
                    ProducerVersion = "0.1.0",
                    Generation = Interlocked.Increment(ref _generation),
                    FlushReason = reason,
                    WrittenAtUtc = DateTimeOffset.UtcNow,
                    GameVersion = SafeGameVersion(),
                    GameCommit = SafeGameCommit(),
                    ReplayFileName = Path.GetFileName(replayPath),
                    ReplayLength = file.Length,
                    ReplayLastWriteUtc = file.LastWriteTimeUtc,
                    CombatInProgress = true,
                    IsQuiescent = !manager.ActionExecutor.IsRunning &&
                                  manager.ActionExecutor.CurrentlyRunningAction is null &&
                                  manager.ActionQueueSet.IsEmpty,
                    Limitation = "Event-triggered combats are not reconstructible from the game's combat replay alone."
                };

                string sidecarPath = Path.ChangeExtension(replayPath, ".json");
                string temporaryPath = sidecarPath + "." + Environment.ProcessId + ".tmp";
                byte[] json = JsonSerializer.SerializeToUtf8Bytes(sidecar, ReplayBridgeJson.Options);
                Directory.CreateDirectory(Path.GetDirectoryName(sidecarPath)!);
                File.WriteAllBytes(temporaryPath, json);
                File.Move(temporaryPath, sidecarPath, overwrite: true);
            }
            catch (Exception ex)
            {
                try
                {
                    Log.Warn("[Reliquary Replay Bridge] Live replay flush failed: " + ex.Message);
                }
                catch
                {
                    // Logging must not interfere with the action currently resolving.
                }
            }
        }
    }

    private static string? SafeGameVersion()
    {
        try
        {
            return ReleaseInfoManager.Instance.ReleaseInfo?.Version;
        }
        catch
        {
            return null;
        }
    }

    private static string? SafeGameCommit()
    {
        try
        {
            return ReleaseInfoManager.Instance.ReleaseInfo?.Commit;
        }
        catch
        {
            return null;
        }
    }
}

internal sealed class ReplayBridgeSidecar
{
    public int SchemaVersion { get; set; }
    public string Producer { get; set; } = "";
    public string ProducerVersion { get; set; } = "";
    public long Generation { get; set; }
    public string FlushReason { get; set; } = "";
    public DateTimeOffset WrittenAtUtc { get; set; }
    public string? GameVersion { get; set; }
    public string? GameCommit { get; set; }
    public string ReplayFileName { get; set; } = "";
    public long ReplayLength { get; set; }
    public DateTime ReplayLastWriteUtc { get; set; }
    public bool CombatInProgress { get; set; }
    public bool IsQuiescent { get; set; }
    public string Limitation { get; set; } = "";
}

internal static class ReplayBridgeJson
{
    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = false
    };
}
