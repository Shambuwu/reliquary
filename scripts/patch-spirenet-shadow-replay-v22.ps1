[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$HostRoot,
    [Parameter(Mandatory = $true)][string]$PatchRoot,
    [Parameter(Mandatory = $true)][string]$GameVersion,
    [Parameter(Mandatory = $true)][string]$GameCommit
)
$ErrorActionPreference = "Stop"

function Replace-ExactOnce {
    param([string]$Source, [string]$Before, [string]$After, [string]$Label)
    $nl = [string][char]10
    $crlf = [string][char]13 + $nl
    $Source = $Source.Replace($crlf, $nl)
    $Before = $Before.Replace($crlf, $nl)
    $After = $After.Replace($crlf, $nl)
    $count = ([regex]::Matches($Source, [regex]::Escape($Before))).Count
    if ($count -ne 1) { throw ($Label + ": expected one upstream match, found " + $count + ".") }
    return $Source.Replace($Before, $After)
}

if ($GameVersion -ne "v0.115.0" -or $GameCommit -ne "5b7e59a8") {
    throw "The SpireNet v2.2 typed replay adapter is only validated for v0.115.0/5b7e59a8."
}
foreach ($name in @("ShadowReplayBootstrap.cs", "ShadowReplayMapping.cs", "ShadowLiveStateMatcher.cs", "ShadowDecisionSnapshot.cs")) {
    $source = Join-Path $PatchRoot $name
    if (-not (Test-Path $source)) { throw "Reliquary replay source is missing: $source" }
}
Copy-Item -Force (Join-Path $PatchRoot "ShadowReplayBootstrap.cs") (Join-Path $HostRoot "SpireHost.Driver\ShadowReplayBootstrap.cs")
Copy-Item -Force (Join-Path $PatchRoot "ShadowReplayMapping.cs") (Join-Path $HostRoot "SpireHost.Search\ShadowReplayMapping.cs")
Copy-Item -Force (Join-Path $PatchRoot "ShadowLiveStateMatcher.cs") (Join-Path $HostRoot "SpireHost.Search\ShadowLiveStateMatcher.cs")
Copy-Item -Force (Join-Path $PatchRoot "ShadowDecisionSnapshot.cs") (Join-Path $HostRoot "SpireHost.Search\ShadowDecisionSnapshot.cs")

# The v0.115.0 replay API accepts List<int> reward ids instead of List<uint>.
$bootstrapPath = Join-Path $HostRoot "SpireHost.Driver\ShadowReplayBootstrap.cs"
$bootstrap = Get-Content -Raw -Path $bootstrapPath
$bootstrap = Replace-ExactOnce $bootstrap 'using System.Collections.Generic;' ('using System.Collections.Generic;' + [string][char]10 + 'using System.Linq;') "v0.115.0 replay bootstrap LINQ namespace"
$bootstrap = Replace-ExactOnce $bootstrap 'new List<uint>(header.RewardIds)' 'header.RewardIds.Select(id => checked((int)id)).ToList()' "v0.115.0 reward id conversion"
Set-Content -Path $bootstrapPath -Value $bootstrap -NoNewline -Encoding utf8

# Install the one-shot replay bootstrap at the normal episode lifecycle boundary.
$sessionPath = Join-Path $HostRoot "SpireHost.Driver\HostSession.cs"
$session = Get-Content -Raw -Path $sessionPath
$session = Replace-ExactOnce $session '        PatchRegistry.AssertOnePatchPerSite();' ('        Registry.SetLifecycle(new ShadowReplayBootstrapLifecycle());' + [string][char]10 + '        PatchRegistry.AssertOnePatchPerSite();') "typed replay lifecycle registration"
Set-Content -Path $sessionPath -Value $session -NoNewline -Encoding utf8

$shadowPath = Join-Path $HostRoot "SpireHost.Search\ShadowServe.cs"
$shadow = Get-Content -Raw -Path $shadowPath

# ModelIdSerializationCache belongs to the public multiplayer serialization API.
$shadow = Replace-ExactOnce $shadow 'using MegaCrit.Sts2.Core.Runs;' ('using MegaCrit.Sts2.Core.Runs;' + [string][char]10 + 'using MegaCrit.Sts2.Core.Multiplayer.Serialization;') "model serialization namespace"

# Add typed replay parsing. Numerical replay_actions remains available for legacy tests.
$parseBefore = @'
        int[] replayActions = ReadIntArray(req["replay_actions"]);
        ulong expectedHash = ReadUlong(req, "expected_obs_hash", 0UL);
'@
$parseAfter = @'
        int[] replayActions = ReadIntArray(req["replay_actions"]);
        int[] branchActions = ReadIntArray(req["branch_actions"]);
        JsonArray? fingerprints = req["branch_action_fingerprints"] as JsonArray;
        if (branchActions.Length > 24 || branchActions.Length != (fingerprints?.Count ?? 0))
            throw new InvalidOperationException("Invalid turn prefix or missing action fingerprints.");
        bool exactReplay = ReadBool(req, "exact_replay", false);
        JsonArray? replayEvents = req["replay_events"] as JsonArray;
        JsonObject? expectedLiveState = req["expected_live_state"] as JsonObject;
        ShadowReplayHeader? replayHeader = null;
        if (exactReplay)
        {
            if (replayEvents == null || expectedLiveState == null)
                throw new InvalidOperationException("exact replay requires replay_events and expected_live_state.");
            if (!ReadBool(req, "replay_complete", false) || ReadInt(req, "replay_event_count", -1) != replayEvents.Count)
                throw new InvalidOperationException("typed replay must contain the complete ordered MCR event prefix.");
            if (!ReadBool(req, "checkpoint_present", false))
                throw new InvalidOperationException("typed replay requires the matched SerializableRun checkpoint.");
            if (req["game_version"]?.GetValue<string>() != "v0.115.0" ||
                req["game_commit"]?.GetValue<string>() != "5b7e59a8")
                throw new InvalidOperationException("typed replay is pinned to STS2 v0.115.0/5b7e59a8.");
            if (ReadLong(req, "model_id_hash", -1) != ModelIdSerializationCache.Hash)
                throw new InvalidOperationException("replay model-id serialization hash does not match the host.");
            if (replayActions.Length != 0)
                throw new InvalidOperationException("typed replay_events cannot be mixed with replay_actions.");
            ValidateReplayEvents(replayEvents);
            replayHeader = ReadReplayHeader(req["replay_header"]);
        }
        ulong expectedHash = ReadUlong(req, "expected_obs_hash", 0UL);
'@
$shadow = Replace-ExactOnce $shadow $parseBefore $parseAfter "typed replay request parser"

$shadow = Replace-ExactOnce $shadow '        if (mode is not ("fight" or "verify_only"))' '        if (mode is not ("fight" or "verify_only" or "decision"))' "decision mode wire gate"
$shadow = Replace-ExactOnce $shadow '                ["detail"] = $"shadow-serve is combat-only; unsupported mode ''{mode}'' (allowed: ''fight'', ''verify_only'')",' '                ["detail"] = $"shadow-serve is combat-only; unsupported mode ''{mode}'' (allowed: ''fight'', ''verify_only'', ''decision'')",' "decision mode wire diagnostic"

$modeValidate = @'
        if ((resetFlags & ForbiddenHiddenFlagBit) != 0)
'@
$modeValidateAfter = @'
        if (mode == "decision" && (!exactReplay || replayEvents == null || replayHeader == null))
        {
            SendDone(output, new JsonObject
            {
                ["ok"] = false,
                ["status"] = "fork_refused",
                ["detail"] = "decision mode requires a complete exact typed replay and replay header",
            }, null);
            return;
        }
        if (exactReplay && mode != "decision")
        {
            SendDone(output, new JsonObject
            {
                ["ok"] = false,
                ["status"] = "fork_refused",
                ["detail"] = "exact typed replay is only accepted in decision mode",
            }, null);
            return;
        }
        if ((resetFlags & ForbiddenHiddenFlagBit) != 0)
'@
$shadow = Replace-ExactOnce $shadow $modeValidate $modeValidateAfter "typed replay mode validation"

# Pass the event log, expected state and MCR counters into the episode driver.
$driverCallBefore = @'
            episodeId,
            replayActions,
            expectedHash,
'@
$driverCallAfter = @'
            episodeId,
            replayActions,
            replayEvents,
            expectedLiveState,
            replayHeader, branchActions, fingerprints,
            expectedHash,
'@
$shadow = Replace-ExactOnce $shadow $driverCallBefore $driverCallAfter "typed replay driver constructor call"

$shadow = Replace-ExactOnce $shadow '            MaxPolicyDecisions = replayActions.Length + maxSteps + 32,' '            MaxPolicyDecisions = (replayEvents?.Count ?? replayActions.Length) + maxSteps + 32,' "typed replay policy decision cap"

# The bootstrap is armed only for this episode and is always cleared on exit.
$runBefore = @'
        try
        {
            res = session.RunEpisode(spec, driver, opt, driver);
        }
        catch (Exception e)
        {
            SendDone(output, new JsonObject
            {
                ["ok"] = false,
                ["status"] = "error",
                ["detail"] = e.GetType().Name + ": " + e.Message,
                ["total_ms"] = Math.Round(totalSw.Elapsed.TotalMilliseconds, 2),
            }, null);
            return;
        }
'@
$runAfter = @'
        if (replayHeader != null) ShadowReplayBootstrap.Arm(replayHeader);
        try
        {
            res = session.RunEpisode(spec, driver, opt, driver);
        }
        catch (Exception e)
        {
            SendDone(output, new JsonObject
            {
                ["ok"] = false,
                ["status"] = "error",
                ["detail"] = e.GetType().Name + ": " + e.Message,
                ["total_ms"] = Math.Round(totalSw.Elapsed.TotalMilliseconds, 2),
            }, null);
            return;
        }
        finally
        {
            ShadowReplayBootstrap.Clear();
        }
'@
$shadow = Replace-ExactOnce $shadow $runBefore $runAfter "typed replay bootstrap scope"

$shadow = Replace-ExactOnce $shadow '        bool ok = status is "won" or "wiped" or "run_won" or "truncated" or "verified" or "cancelled";' '        bool ok = status is "won" or "wiped" or "run_won" or "truncated" or "verified" or "cancelled" or "decision";' "decision status result"

$summaryBefore = '            ["steps"] = driver.RolloutSteps,'
$summaryAfter = @'
            ["steps"] = driver.RolloutSteps,
            ["replay_events_consumed"] = driver.ReplayEventsConsumed,
            ["live_state_match"] = driver.LiveStateMatched,
            ["live_state_detail"] = driver.LiveStateDetail,
            ["live_state_fields_compared"] = driver.LiveStateFieldsCompared,
            ["decision_snapshot"] = driver.DecisionSnapshot,
            ["branch_depth"] = driver.BranchDepth,
            ["decision_hash"] = driver.DecisionHash,
            ["policy_history"] = driver.PolicyHistory,
'@
$shadow = Replace-ExactOnce $shadow $summaryBefore $summaryAfter "typed replay response fields"

# Extend the decision driver with typed replay and the sequence of policy frames.
$fieldBefore = '        private readonly int[] _replayActions;'
$fieldAfter = @'
        private readonly int[] _replayActions;
        private readonly JsonArray? _replayEvents;
        private readonly JsonObject? _expectedLiveState;
        private readonly ShadowReplayHeader? _replayHeader;
        private readonly int[] _branchActions;
        private readonly JsonArray? _fingerprints;
        public string? DecisionHash { get; private set; }
        public int BranchDepth { get; private set; }
        private int _replayEventIdx;
        private ulong? _replayOwnerId;
        private ShadowReplaySelection? _replaySelection;
        private bool _liveStateMatched;
        private string _liveStateDetail = "";
        private int _liveStateFieldsCompared;
        public JsonObject? DecisionSnapshot { get; private set; }
        public JsonArray PolicyHistory { get; } = new JsonArray();
        public int ReplayEventsConsumed => _replayEventIdx;
        public bool LiveStateMatched => _liveStateMatched;
        public string LiveStateDetail => _liveStateDetail;
        public int LiveStateFieldsCompared => _liveStateFieldsCompared;
'@
$shadow = Replace-ExactOnce $shadow $fieldBefore $fieldAfter "typed replay driver fields"

$paramBefore = @'
            int episodeId,
            int[] replayActions,
            ulong expectedHash,
'@
$paramAfter = @'
            int episodeId,
            int[] replayActions,
            JsonArray? replayEvents,
            JsonObject? expectedLiveState,
            ShadowReplayHeader? replayHeader, int[] branchActions, JsonArray? fingerprints,
            ulong expectedHash,
'@
$shadow = Replace-ExactOnce $shadow $paramBefore $paramAfter "typed replay constructor parameters"

$assignBefore = '            _replayActions = replayActions;'
$assignAfter = @'
            _replayActions = replayActions;
            _replayEvents = replayEvents;
            _expectedLiveState = expectedLiveState;
            _replayHeader = replayHeader;
            _branchActions = branchActions;
            _fingerprints = fingerprints;
'@
$shadow = Replace-ExactOnce $shadow $assignBefore $assignAfter "typed replay driver assignments"

# Keep the existing built-in shadow self-test working with the expanded constructor.
$selfTestBefore = @'
                shadowEnc, dummyIn, dummyOut, 99, s.actions, s.obsHash, s.kind, s.nActions,
                resampleSeed: 1234567UL, forcedAction: 0, mode: "verify_only",
'@
$selfTestAfter = @'
                shadowEnc, dummyIn, dummyOut, 99, s.actions, null, null, null, Array.Empty<int>(), null, s.obsHash, s.kind, s.nActions,
                resampleSeed: 1234567UL, forcedAction: 0, mode: "verify_only",
'@
$shadow = Replace-ExactOnce $shadow $selfTestBefore $selfTestAfter "shadow self-test constructor compatibility"

$selfTestNonCombatBefore = @'
                ShadowRolloutDriver ncDriver = new ShadowRolloutDriver(
                    shadowEnc, ncIn, ncOut, 102, s.actions, s.obsHash, s.kind, s.nActions,
                    resampleSeed: 1234567UL, forcedAction: 0, mode: "fight",
'@
$selfTestNonCombatAfter = @'
                ShadowRolloutDriver ncDriver = new ShadowRolloutDriver(
                    shadowEnc, ncIn, ncOut, 102, s.actions, null, null, null, Array.Empty<int>(), null, s.obsHash, s.kind, s.nActions,
                    resampleSeed: 1234567UL, forcedAction: 0, mode: "fight",
'@
$shadow = Replace-ExactOnce $shadow $selfTestNonCombatBefore $selfTestNonCombatAfter "non-combat self-test constructor compatibility"

# AutoSingle bypasses Decide when the only action is EndTurn. The
# pre-execution observer still sees the decision. Consume a recorded end
# exactly once, or stop at the live boundary before the engine advances.
$observerBefore = @'
        public void OnDecision(RunContext ctx, Decision decision, int chosen, bool auto)
        {
            _ = ctx;
            _ = decision;
            _ = chosen;
            _ = auto;
        }
'@
$observerAfter = @'
        private bool _forcedEnd;
        private int? _lastEndRound;
        public void OnDecision(RunContext ctx, Decision decision, int chosen, bool auto)
        {
            if (!auto || _mode != "decision" || _replayEvents == null ||
                decision.Kind != DecisionKind.Combat || decision.Actions.Count != 1 ||
                decision.Actions[chosen].Verb != Verb.EndTurn) return;
            _forcedEnd = true;
            try
            {
                if (Decide(decision) != chosen)
                    throw new InvalidOperationException("Forced EndTurn disagreed with the replay.");
            }
            finally { _forcedEnd = false; }
        }
'@
$shadow = Replace-ExactOnce $shadow $observerBefore $observerAfter "typed replay forced EndTurn boundary"

# Capture each exact replay OBS before its recorded action; this is the model's
# recurrent public-action history, not a synthetic or heuristic feature vector.
$decideBefore = @'
            // Phase A: replay recorded room actions up to the live target decision point.
            if (_replayIdx < _replayActions.Length)
            {
                int act = _replayActions[_replayIdx++];
                if ((uint)act >= (uint)decision.Actions.Count)
                {
                    Status = "replay_diverged";
                    Detail = $"replay step {_replayIdx - 1}: action {act} out of [0,{decision.Actions.Count}) on kind={decision.Kind}";
                    throw new PolicyStopException("replay_diverged");
                }
                return act;
            }
'@
$decideAfter = @'
            if (_forcedEnd) _lastAuto = auto - autoSteps;
            // A predicted action is never part of the recorded MCR prefix.
            if (_mode == "decision" && _liveStateMatched)
            {
                if (ctx.Run.CurrentRoom is not CombatRoom room || !ReferenceEquals(room, _forkRoom)
                    || !ctx.CombatManager.IsInProgress || room.CombatState?.RoundNumber != _roundAtStart)
                {
                    Status = "turn_finished";
                    throw new PolicyStopException("turn_finished");
                }
                _enc.EncodeDecision(decision, _episodeId, stepId, autoSteps);
                return AdvanceTurn(ctx, decision, stepId, _enc.Payload.ToArray());
            }
            // Phase A: map each recorded MCR decision to the exact production legal-action row.
            if (_replayEvents != null)
            {
                _enc.EncodeDecision(decision, _episodeId, stepId, autoSteps);
                byte[] historyFrame = _enc.Payload.ToArray();
                int? replayAction = ReplayTypedEvent(decision, ctx);
                if (replayAction.HasValue)
                {
                    if (decision.Actions[replayAction.Value].Verb == Verb.EndTurn)
                        _lastEndRound = (ctx.Run.CurrentRoom as CombatRoom)?.CombatState?.RoundNumber;
                    // AutoSingle steps are not policy observations. Preserve the
                    // model's step numbering and AutoSteps accounting.
                    if (_forcedEnd) return replayAction.Value;
                    if (PolicyHistory.Count >= 128)
                    {
                        Status = "replay_diverged";
                        Detail = "typed replay exceeded the 128-decision inference-history safety limit.";
                        throw new PolicyStopException("replay_history_limit");
                    }
                    PolicyHistory.Add(new JsonObject
                    {
                        ["obs_hash"] = ContentHash(historyFrame).ToString("X16"),
                        ["frame"] = Convert.ToBase64String(historyFrame),
                        ["step_id"] = stepId,
                        ["action"] = replayAction.Value,
                    });
                    return replayAction.Value;
                }
            }
            else if (_replayIdx < _replayActions.Length)
            {
                int act = _replayActions[_replayIdx++];
                if ((uint)act >= (uint)decision.Actions.Count)
                {
                    Status = "replay_diverged";
                    Detail = $"replay step {_replayIdx - 1}: action {act} out of [0,{decision.Actions.Count}) on kind={decision.Kind}";
                    throw new PolicyStopException("replay_diverged");
                }
                return act;
            }
'@
$shadow = Replace-ExactOnce $shadow $decideBefore $decideAfter "typed replay action capture"

# After exact replay, verify the live Scry projection and stop at this real
# legal-action list. No action is executed or auto-played by Reliquary.
$decisionStopAnchor = @'
                if (_mode == "verify_only")
                {
                    Status = "verified";
                    TrailingObs = beforeObs;
                    throw new PolicyStopException("verified");
                }

                if (_mode != "fight")
'@
$decisionStopReplacement = @'
                if (_mode == "verify_only")
                {
                    Status = "verified";
                    TrailingObs = beforeObs;
                    throw new PolicyStopException("verified");
                }

                if (_mode == "decision")
                {
                    if (_expectedLiveState == null)
                    {
                        Status = "state_mismatch";
                        Detail = "typed replay has no expected live-state snapshot.";
                        throw new PolicyStopException("live_state_mismatch");
                    }
                    var liveMatch = ShadowLiveStateMatcher.Compare(ctx, _expectedLiveState);
                    _liveStateMatched = liveMatch.Matched;
                    _liveStateDetail = liveMatch.Detail;
                    _liveStateFieldsCompared = liveMatch.ComparedFields;
                    if (!liveMatch.Matched)
                    {
                        // The replay writer can enqueue EndTurn before the live
                        // player side updates. Never advise from the next round.
                        if (_lastEndRound.HasValue &&
                            _lastEndRound == _expectedLiveState["round_number"]?.GetValue<int>() &&
                            (ctx.Run.CurrentRoom as CombatRoom)?.CombatState?.RoundNumber == _lastEndRound + 1)
                        {
                            Status = "turn_transition";
                            Detail = liveMatch.Detail;
                            throw new PolicyStopException("turn_transition");
                        }
                        Status = "state_mismatch";
                        Detail = liveMatch.Detail;
                        throw new PolicyStopException("live_state_mismatch");
                    }
                    _forkRoom = ctx.Run.CurrentRoom as CombatRoom;
                    _roundAtStart = _forkRoom?.CombatState?.RoundNumber ?? -1;
                    return AdvanceTurn(ctx, decision, stepId, beforeObs);
                }

                if (_mode != "fight")
'@
$shadow = Replace-ExactOnce $shadow $decisionStopAnchor $decisionStopReplacement "live state verification and policy decision boundary"

# Add the MCR parser / mapping adapter to the decision driver.
$methodAnchor = @'
        private void SnapshotPlayerMetrics(RunContext ctx)
'@
$typedMethods = @'
        private int AdvanceTurn(RunContext ctx, Decision decision, int stepId, byte[] frame)
        {
            if (BranchDepth == _branchActions.Length)
            {
                DecisionSnapshot = ShadowDecisionSnapshot.Capture(ctx, decision);
                DecisionHash = ContentHash(frame).ToString("X16");
                TrailingObs = frame;
                Status = "decision";
                FinishRolloutTiming();
                throw new PolicyStopException("decision");
            }
            int row = _branchActions[BranchDepth];
            if ((uint)row >= (uint)decision.Actions.Count || PolicyHistory.Count >= 128 ||
                ShadowDecisionSnapshot.Fingerprint(decision.Actions[row], ctx) != _fingerprints![BranchDepth]?.GetValue<string>())
            {
                Status = "prefix_rejected";
                Detail = "Turn prefix no longer matches the engine at step " + BranchDepth;
                throw new PolicyStopException("prefix_rejected");
            }
            PolicyHistory.Add(new JsonObject
            {
                ["obs_hash"] = ContentHash(frame).ToString("X16"),
                ["frame"] = Convert.ToBase64String(frame),
                ["step_id"] = stepId,
                ["action"] = row,
            });
            BranchDepth++;
            return row;
        }

        private int? ReplayTypedEvent(Decision decision, RunContext ctx)
        {
            try
            {
                if (_replaySelection != null)
                {
                    if (_replaySelection.AllPicksApplied && !_replaySelection.IsCurrentFrame(decision))
                    {
                        _replaySelection = null;
                    }
                    else
                    {
                        int selected = _replaySelection.Next(decision);
                        if (selected < 0)
                            throw new InvalidOperationException("The current card-selection frame does not offer the recorded next selection.");
                        if (_replaySelection.Completed) _replaySelection = null;
                        return selected;
                    }
                }

                JsonObject? replayEvent = ShadowReplayMapping.NextRelevantEvent(
                    _replayEvents!, ref _replayEventIdx, decision, ctx, ref _replayOwnerId);
                if (replayEvent == null) return null;

                string? kind = replayEvent["kind"]?.GetValue<string>();
                if (kind == "player-choice")
                {
                    _replaySelection = ShadowReplayMapping.CreateSelection(decision, ctx, replayEvent);
                    int selected = _replaySelection.Next(decision);
                    if (selected < 0)
                        throw new InvalidOperationException("The host did not offer the recorded first card-selection action.");
                    if (_replaySelection.Completed) _replaySelection = null;
                    return selected;
                }

                int mapped = ShadowReplayMapping.FindCombatAction(decision, ctx, replayEvent);
                if (mapped < 0)
                    throw new InvalidOperationException(
                        "No legal host action matched recorded " +
                        (replayEvent["actionType"]?.GetValue<string>() ?? kind ?? "<unknown>") +
                        " at event index " + (_replayEventIdx - 1) + ".");
                return mapped;
            }
            catch (Exception e)
            {
                Status = "replay_diverged";
                Detail = "typed MCR event " + _replayEventIdx + ": " + e.GetType().Name + ": " + e.Message;
                throw new PolicyStopException("replay_diverged");
            }
        }

        private void SnapshotPlayerMetrics(RunContext ctx)
'@
$shadow = Replace-ExactOnce $shadow $methodAnchor $typedMethods "typed replay event adapter"

# Header and event validation are deliberately strict. Missing counters or
# incomplete event prefixes never fall back to a heuristic or partial replay.
$cacheAnchor = @'
    private static void CacheSnapshot(Dictionary<long, string> map, LinkedList<long> order, long sid, string json)
'@
$headerMethods = @'
    private static ShadowReplayHeader ReadReplayHeader(JsonNode? node)
    {
        if (node is not JsonObject header)
            throw new InvalidOperationException("typed replay requires a replay_header object.");
        return new ShadowReplayHeader(
            ReadRequiredUInt32(header, "next_action_id"),
            ReadRequiredUInt32(header, "next_checksum_id"),
            ReadRequiredUInt32(header, "next_hook_id"),
            ReadRequiredUInt32Array(header["choice_ids"], "choice_ids"),
            ReadRequiredUInt32Array(header["reward_ids"], "reward_ids"));
    }

    private static uint ReadRequiredUInt32(JsonObject obj, string key)
    {
        if (obj[key] is not JsonValue value)
            throw new InvalidOperationException("replay_header." + key + " is missing.");
        if (value.TryGetValue(out uint number)) return number;
        if (value.TryGetValue(out int signed) && signed >= 0) return (uint)signed;
        if (value.TryGetValue(out long wide) && wide >= 0 && wide <= uint.MaxValue) return (uint)wide;
        if (value.TryGetValue(out string? text) && uint.TryParse(text, out uint parsed)) return parsed;
        throw new InvalidOperationException("replay_header." + key + " is not a uint32.");
    }

    private static IReadOnlyList<uint> ReadRequiredUInt32Array(JsonNode? node, string key)
    {
        if (node is not JsonArray array)
            throw new InvalidOperationException("replay_header." + key + " must be an array.");
        List<uint> values = new List<uint>(array.Count);
        foreach (JsonNode? item in array)
        {
            if (item is not JsonValue value)
                throw new InvalidOperationException("replay_header." + key + " contains a non-number.");
            if (value.TryGetValue(out uint number)) values.Add(number);
            else if (value.TryGetValue(out int signed) && signed >= 0) values.Add((uint)signed);
            else if (value.TryGetValue(out long wide) && wide >= 0 && wide <= uint.MaxValue) values.Add((uint)wide);
            else throw new InvalidOperationException("replay_header." + key + " contains a value outside uint32.");
        }
        return values;
    }

    private static void ValidateReplayEvents(JsonArray events)
    {
        for (int i = 0; i < events.Count; i++)
        {
            if (events[i] is not JsonObject replayEvent)
                throw new InvalidOperationException("replay_events[" + i + "] is not an object.");
            if (ReadInt(replayEvent, "index", -1) != i)
                throw new InvalidOperationException("replay_events must be a complete zero-based ordered prefix; mismatch at " + i + ".");
            if (!ReadBool(replayEvent, "complete", false))
                throw new InvalidOperationException("replay_events[" + i + "] is incomplete.");
            string? kind = replayEvent["kind"]?.GetValue<string>();
            if (kind == null || kind == "unknown")
                throw new InvalidOperationException("replay_events[" + i + "] has an unknown event kind.");
        }
    }

    private static void CacheSnapshot(Dictionary<long, string> map, LinkedList<long> order, long sid, string json)
'@
$shadow = Replace-ExactOnce $shadow $cacheAnchor $headerMethods "typed replay header and event validation"

Set-Content -Path $shadowPath -Value $shadow -NoNewline -Encoding utf8
Write-Host "SpireNet v2.2 exact MCR replay and policy observation history adapter installed."

# Multiplayer uses SpireNet's actual game MCR replay facility, not a
# manufactured co-op lobby or the single-player policy-row replay path.
# This isolated prefix request returns only after game-generated checksums
# and the local/teammate live projection all agree.
foreach ($name in @("MultiplayerPrefixInput.cs", "MultiplayerPrefixAdvisor.cs")) {
    $source = Join-Path $PatchRoot $name
    if (-not (Test-Path $source)) { throw "Missing multiplayer prefix source: $name" }
    Copy-Item -Force $source (Join-Path $HostRoot ("SpireHost.Search\" + $name))
}
$searchProjectPath = Join-Path $HostRoot "SpireHost.Search\SpireHost.Search.csproj"
$searchProject = Get-Content -Raw -Path $searchProjectPath
$searchProject = Replace-ExactOnce $searchProject '    <SpireHostRef Include="Obs" />' ('    <SpireHostRef Include="Obs" />' + [string][char]10 + '    <SpireHostRef Include="Replay" />') "isolated multiplayer replay library reference"
Set-Content -Path $searchProjectPath -Value $searchProject -NoNewline -Encoding utf8

$mcrPath = Join-Path $HostRoot "SpireHost.Replay\McrReplayer.cs"
$mcr = Get-Content -Raw -Path $mcrPath
$prefixFieldsBefore = '    public McrReplayResult Run(McrFile file, ReplayOptions? options = null)'
$prefixFieldsAfter = @'
    private IReadOnlyDictionary<uint,uint>? _prefixChecksums;
    private ulong? _prefixLocalId;
    private Func<RunState,JsonObject>? _prefixCallback;
    private JsonObject? _prefixOutput;
    private bool _insidePrefixCallback;

    // Run the real multi-client game replay up to the exact observed prefix,
    // with an in-engine callback before teardown. Existing .mcr full-combat
    // tools remain unchanged. No file read/write or live-client action.
    public (McrReplayResult Result, JsonObject? Output) RunPrefix(McrFile file,
        ulong localId, IReadOnlyDictionary<uint,uint> checksums,
        Func<RunState,JsonObject> callback)
    {
        if (_prefixCallback != null) throw new InvalidOperationException("Prefix replay already active.");
        _prefixChecksums = checksums;
        _prefixLocalId = localId;
        _prefixCallback = callback;
        _prefixOutput = null;
        _insidePrefixCallback = false;
        try
        {
            var result = Run(file, new ReplayOptions { ContinueAfterDivergence = false });
            return (result, result.Status == "prefix_verified" && result.NetworkAttempts == 0 ? _prefixOutput : null);
        }
        finally
        {
            _prefixChecksums = null;
            _prefixLocalId = null;
            _prefixCallback = null;
            _prefixOutput = null;
            _insidePrefixCallback = false;
        }
    }

    public void SettlePrefixBranch()
    {
        if (!_insidePrefixCallback) throw new InvalidOperationException("No verified replay prefix.");
        WaitQuiet(() => false);
    }

    public McrReplayResult Run(McrFile file, ReplayOptions? options = null)
'@
$mcr = Replace-ExactOnce $mcr $prefixFieldsBefore $prefixFieldsAfter "MCR prefix API"
$mcr = Replace-ExactOnce $mcr '            ChecksumsRecorded = replay.checksumData.Count,' '            ChecksumsRecorded = _prefixChecksums?.Count ?? replay.checksumData.Count,' "MCR expected live checksum count"
$setupBefore = @'
            ulong netId = runState.Players[0].NetId;          // the anonymised id of the save: keep it (oracle-mod.md 10.2)
            rm.SetUpReplay(runState, replay, netId);
            rm.CombatStateSynchronizer.IsDisabled = true;
'@
$setupAfter = @'
            ulong netId = _prefixLocalId ?? runState.Players[0].NetId;
            if (_prefixCallback != null && (!MegaCrit.Sts2.Core.TestSupport.TestMode.IsOn ||
                runState.Players.Count < 2 || runState.Players.Count > 4 || !runState.Players.Any(p => p.NetId == netId)))
                throw new InvalidOperationException("Prefix requires the isolated test engine and exact local identity.");
            rm.SetUpReplay(runState, replay, netId);
            if (_prefixCallback != null)
            {
                // SetUpReplay initializes saved state using the transport-free
                // NetReplayGameService, but sets ShouldSave=true in the game.
                // Turn it off before Launch, while the headless profile and
                // network guard remain in force. No real game save is opened.
                var saveProperty = typeof(RunManager).GetProperty("ShouldSave",
                    System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.Public);
                if (saveProperty == null || !saveProperty.CanWrite) throw new InvalidOperationException("Cannot disable replay saves.");
                saveProperty.SetValue(rm, false);
                if (rm.ShouldSave) throw new InvalidOperationException("Replay saving is not disabled.");
            }
            rm.CombatStateSynchronizer.IsDisabled = true;
'@
$mcr = Replace-ExactOnce $mcr $setupBefore $setupAfter "MCR actual local player and save isolation"
$mcr = Replace-ExactOnce $mcr '            rm.ChecksumTracker.LoadReplayChecksums(replay.checksumData, replay.nextChecksumId);' '            rm.ChecksumTracker.LoadReplayChecksums(_prefixChecksums == null ? replay.checksumData : null!, replay.nextChecksumId);' "MCR prefix digest comparison uses original live IDs"
$endBefore = @'
            // let the last actions finish (the recording ends with the combat or the death)
            WaitQuiet(() => !CombatManager.Instance.IsInProgress);
            _r.CombatEnded = !CombatManager.Instance.IsInProgress;
            _r.HostPlayerDead = runState.Players[0].Creature.IsDead;
            _r.PlayersDead = runState.Players.Count(p => p.Creature.IsDead);
            Classify();
'@
$endAfter = @'
            if (_prefixCallback != null)
            {
                Player local = runState.GetPlayer(_prefixLocalId!.Value)
                    ?? throw new InvalidOperationException("Replay local player is absent.");
                WaitQuiet(() => ReadyForPlayerAction(local));
                if (!ReadyForPlayerAction(local) || !CollectorDecision(local))
                    throw new ReplayStepException("not_ready", "The local combat decision has not settled.", null);
                if (_r.EventsInjected != replay.events.Count || _r.Mismatched != 0 ||
                    _r.MissingInReplay != 0 || _r.Matched == 0 ||
                    _r.ChecksumsGenerated != _prefixChecksums!.Count)
                    throw new ReplayStepException("diverged", "The original multiplayer replay checksums did not match.", null);
                if (SpireHost.Patches.NetworkGuard.NetworkAttempts != networkBefore || rm.ShouldSave)
                    throw new ReplayStepException("error", "The isolated replay guard failed.", null);
                _insidePrefixCallback = true;
                // Hypothetical local work, if any, is after the proven
                // prefix; no new checksum is mistaken for a historical one.
                rm.ChecksumTracker.IsEnabled = false;
                _prefixOutput = _prefixCallback(runState);
                _r.Status = "prefix_verified";
            }
            else
            {
                // let the last actions finish (the recording ends with the combat or the death)
                WaitQuiet(() => !CombatManager.Instance.IsInProgress);
                _r.CombatEnded = !CombatManager.Instance.IsInProgress;
                _r.HostPlayerDead = runState.Players[0].Creature.IsDead;
                _r.PlayersDead = runState.Players.Count(p => p.Creature.IsDead);
                Classify();
            }
'@
$mcr = Replace-ExactOnce $mcr $endBefore $endAfter "MCR prefix stop instead of combat-end rollout"
$checksumBefore = @'
    private void OnChecksum(NetChecksumData d, string context, NetFullCombatState state)
    {
        _r.ChecksumsGenerated++;
'@
$checksumAfter = @'
    private void OnChecksum(NetChecksumData d, string context, NetFullCombatState state)
    {
        if (_insidePrefixCallback) return;
        _r.ChecksumsGenerated++;
        if (_prefixChecksums != null)
        {
            // These are numeric checksums from the un-anonymized LIVE MCR.
            // Every original NetId is retained in the restored save.
            if (!_prefixChecksums.TryGetValue(d.id, out uint digest)) _r.MissingInReplay++;
            else if (digest == d.checksum) _r.Matched++;
            else _r.Mismatched++;
            return;
        }
'@
$mcr = Replace-ExactOnce $mcr $checksumBefore $checksumAfter "MCR original live checksum validation"
Set-Content -Path $mcrPath -Value $mcr -NoNewline -Encoding utf8

# Retain the existing framed protocol. This operation is distinct from
# shadow_run; it never enters the single-player model/planner.
$prefixOpBefore = '            if (op == "shadow_run")'
$prefixOpAfter = @'
            if (op == "mp_prefix")
            {
                SendDone(output, MultiplayerPrefixAdvisor.Run(session, req), null);
                continue;
            }
            if (op == "shadow_run")
'@
$shadow = Replace-ExactOnce $shadow $prefixOpBefore $prefixOpAfter "multiplayer prefix operation"
Set-Content -Path $shadowPath -Value $shadow -NoNewline -Encoding utf8
Write-Host "SpireNet v2.2 isolated multiplayer MCR prefix operation installed."
