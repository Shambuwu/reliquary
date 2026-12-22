[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$HostRoot,
    [Parameter(Mandatory = $true)]
    [string]$PatchRoot,
    [Parameter(Mandatory = $true)]
    [string]$GameVersion,
    [Parameter(Mandatory = $true)]
    [string]$GameCommit
)

$ErrorActionPreference = "Stop"

function Replace-ExactOnce {
    param(
        [string]$Source,
        [string]$Before,
        [string]$After,
        [string]$Label
    )
    # Normalize both upstream source and here-string anchors. PowerShell script
    # files may be CRLF while downloaded source has LF, even after Get-Content.
    $newline = [string][char]10
    $crlf = [string][char]13 + $newline
    $Source = $Source.Replace($crlf, $newline)
    $Before = $Before.Replace($crlf, $newline)
    $After = $After.Replace($crlf, $newline)
    $count = ([regex]::Matches($Source, [regex]::Escape($Before))).Count
    if ($count -ne 1) {
        throw "${Label}: expected one upstream match, found $count."
    }
    return $Source.Replace($Before, $After)
}

$bootstrapSource = Join-Path $PatchRoot "ShadowReplayBootstrap.cs"
$mappingSource = Join-Path $PatchRoot "ShadowReplayMapping.cs"
$matcherSource = Join-Path $PatchRoot "ShadowLiveStateMatcher.cs"
$decisionSource = Join-Path $PatchRoot "ShadowDecisionSnapshot.cs"
foreach ($source in @($bootstrapSource, $mappingSource, $matcherSource, $decisionSource)) {
    if (-not (Test-Path $source)) {
        throw "Reliquary SpireNet replay source is missing: $source"
    }
}

Copy-Item -Force $bootstrapSource (Join-Path $HostRoot "SpireHost.Driver\ShadowReplayBootstrap.cs")
Copy-Item -Force $mappingSource (Join-Path $HostRoot "SpireHost.Search\ShadowReplayMapping.cs")
Copy-Item -Force $matcherSource (Join-Path $HostRoot "SpireHost.Search\ShadowLiveStateMatcher.cs")
Copy-Item -Force $decisionSource (Join-Path $HostRoot "SpireHost.Search\ShadowDecisionSnapshot.cs")


# The v0.115.0 beta changed RewardsSetSynchronizer.FastForwardRewardIds
# from List<uint> to List<int>. Keep replay IDs unsigned in the transport
# header, then checked-convert at this game-API boundary. The stable v0.111.1
# API still takes List<uint> and therefore keeps the original call unchanged.
if ($GameVersion -eq "v0.115.0") {
    $bootstrapPath = Join-Path $HostRoot "SpireHost.Driver\ShadowReplayBootstrap.cs"
    $bootstrap = Get-Content -Raw -Path $bootstrapPath
    $afterUsing = 'using System.Collections.Generic;' + [string][char]10 + 'using System.Linq;'
    $bootstrap = Replace-ExactOnce $bootstrap 'using System.Collections.Generic;' $afterUsing "v0.115.0 reward ID conversion namespace"
    $bootstrap = Replace-ExactOnce $bootstrap 'new List<uint>(header.RewardIds)' 'header.RewardIds.Select(id => checked((int)id)).ToList()' "v0.115.0 reward ID API conversion"
    if (-not $bootstrap.Contains('header.RewardIds.Select(id => checked((int)id)).ToList()') -or
        $bootstrap.Contains('FastForwardRewardIds(new List<uint>')) {
        throw "SpireNet v0.115.0 reward ID compatibility conversion verification failed."
    }
    Set-Content -Path $bootstrapPath -Value $bootstrap -NoNewline -Encoding utf8
}

# Register the replay bootstrap after all production modules. It is inert for
# ordinary SpireNet requests and only consumes a header explicitly armed by an
# exact_replay request.
$sessionPath = Join-Path $HostRoot "SpireHost.Driver\HostSession.cs"
$session = (Get-Content -Raw -Path $sessionPath).Replace(([string][char]13 + [string][char]10), [string][char]10)
$moduleRegistration = '        PatchRegistry.AssertOnePatchPerSite();'
$registeredLifecycle = "        Registry.SetLifecycle(new ShadowReplayBootstrapLifecycle());`n        PatchRegistry.AssertOnePatchPerSite();"
$session = Replace-ExactOnce $session $moduleRegistration $registeredLifecycle "HostSession lifecycle registration"
Set-Content -Path $sessionPath -Value $session -NoNewline -Encoding utf8

$shadowPath = Join-Path $HostRoot "SpireHost.Search\ShadowServe.cs"
$shadow = (Get-Content -Raw -Path $shadowPath).Replace(([string][char]13 + [string][char]10), [string][char]10)

$usingBefore = 'using MegaCrit.Sts2.Core.Runs;'
$usingAfter = 'using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.Multiplayer.Serialization;'
$shadow = Replace-ExactOnce $shadow $usingBefore $usingAfter "model-id serialization namespace"

# Parse and validate the event-based request. The legacy replay_actions route
# remains available, but typed events and integer replay indexes are mutually
# exclusive to prevent accidentally applying two competing histories.
$readMacro = 'bool resampleMacro = ReadBool(req, "resample_macro", false);'
$readTyped = @'
bool resampleMacro = ReadBool(req, "resample_macro", false);
        bool exactReplay = ReadBool(req, "exact_replay", false);
        bool hasReplayEvents = req["replay_events"] != null;
        JsonArray? replayEvents = req["replay_events"] as JsonArray;
        JsonObject? expectedLiveState = req["expected_live_state"] as JsonObject;
        int[] branchActions = ReadIntArray(req["branch_actions"]);
        string[] branchActionFingerprints = ReadStringArray(req["branch_action_fingerprints"]);
        ShadowReplayHeader? replayHeader = null;
        if (hasReplayEvents && replayEvents == null)
        {
            throw new InvalidOperationException("replay_events must be a JSON array.");
        }
        if (exactReplay && replayEvents == null)
        {
            throw new InvalidOperationException("exact_replay=true requires typed replay_events.");
        }
        if (replayEvents != null)
        {
            if (!exactReplay)
            {
                throw new InvalidOperationException("typed replay_events require exact_replay=true.");
            }
            if (replayActions.Length != 0)
            {
                throw new InvalidOperationException("replay_events and replay_actions cannot be supplied together.");
            }
            if (!ReadBool(req, "replay_complete", false))
            {
                throw new InvalidOperationException("typed replay requires replay_complete=true.");
            }
            if (ReadInt(req, "replay_event_count", -1) != replayEvents.Count)
            {
                throw new InvalidOperationException("replay_event_count does not match the supplied complete event prefix.");
            }
            if (!ReadBool(req, "checkpoint_present", false))
            {
                throw new InvalidOperationException("typed replay requires a matched SerializableRun checkpoint.");
            }
            if (req["game_version"]?.GetValue<string>() != "v0.115.0" ||
                req["game_commit"]?.GetValue<string>() != "5b7e59a8")
            {
                throw new InvalidOperationException("typed replay is pinned to STS2 v0.115.0/5b7e59a8.");
            }
            if (ReadLong(req, "model_id_hash", -1) != ModelIdSerializationCache.Hash)
            {
                throw new InvalidOperationException("replay model_id_hash does not match the host's initialized model serialization cache.");
            }
            if (expectedLiveState == null)
            {
                throw new InvalidOperationException("typed replay requires expected_live_state from a complete Scry combat snapshot.");
            }
            if (branchActions.Length != branchActionFingerprints.Length)
            {
                throw new InvalidOperationException("branch_actions and branch_action_fingerprints must have identical lengths.");
            }
            string requestMode = req["mode"]?.GetValue<string>() ?? "fight";
            if (requestMode == "decision" && branchActions.Length != 0)
            {
                throw new InvalidOperationException("decision mode cannot include branch_actions.");
            }
            if (requestMode is not ("verify_only" or "decision" or "branch" or "fight"))
            {
                throw new InvalidOperationException("unsupported typed replay mode: " + requestMode);
            }
            ValidateReplayEvents(replayEvents);
            replayHeader = ReadReplayHeader(req["replay_header"]);
        }
'@
$readTyped = $readTyped.Replace("v0.115.0", $GameVersion).Replace("5b7e59a8", $GameCommit)
$shadow = Replace-ExactOnce $shadow $readMacro $readTyped "typed replay request parser"

# Make exact replay opt-in so existing SpireNet search requests retain their
# normal fair-play resampling behavior.
$exactCallBefore = '            resampleMacro,'
$exactCallAfter = "            resampleMacro,`n            exactReplay,"
$shadow = Replace-ExactOnce $shadow $exactCallBefore $exactCallAfter "exact replay driver argument"

$exactFieldBefore = '        private readonly bool _resampleMacro;'
$exactFieldAfter = @'
        private readonly bool _resampleMacro;
        private readonly bool _exactReplay;
'@
$shadow = Replace-ExactOnce $shadow $exactFieldBefore $exactFieldAfter "exact replay driver field"

$exactParamBefore = '            bool resampleMacro,'
$exactParamAfter = @'
            bool resampleMacro,
            bool exactReplay,
'@
$shadow = Replace-ExactOnce $shadow $exactParamBefore $exactParamAfter "exact replay constructor parameter"

$exactAssignBefore = '            _resampleMacro = resampleMacro;'
$exactAssignAfter = @'
            _resampleMacro = resampleMacro;
            _exactReplay = exactReplay;
'@
$shadow = Replace-ExactOnce $shadow $exactAssignBefore $exactAssignAfter "exact replay constructor assignment"

# Pass the event stream into the same episode driver used by SpireNet shadow
# search. No alternate combat simulator or policy engine is introduced.
$callBefore = @'
            episodeId,
            replayActions,
            expectedHash,
'@
$callAfter = @'
            episodeId,
            replayActions,
            replayEvents,
            expectedLiveState,
            branchActions,
            branchActionFingerprints,
            expectedHash,
'@
$shadow = Replace-ExactOnce $shadow $callBefore $callAfter "shadow driver typed replay argument"

$fieldBefore = '        private readonly int[] _replayActions;'
$fieldAfter = @'
        private readonly int[] _replayActions;
        private readonly JsonArray? _replayEvents;
        private readonly JsonObject? _expectedLiveState;
        private readonly int[] _branchActions;
        private readonly string[] _branchActionFingerprints;
        private int _branchActionIndex;
        public JsonObject? DecisionSnapshot { get; private set; }
        private bool _liveStateMatched;
        private string _liveStateDetail = "";
        private int _liveStateFieldsCompared;
        private ShadowReplaySelection? _replaySelection;
        private int _replayEventIdx;
        private ulong? _replayOwnerId;
'@
$shadow = Replace-ExactOnce $shadow $fieldBefore $fieldAfter "shadow driver event fields"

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
            int[] branchActions,
            string[] branchActionFingerprints,
            ulong expectedHash,
'@
$shadow = Replace-ExactOnce $shadow $paramBefore $paramAfter "shadow driver event constructor parameter"

$assignBefore = '            _replayActions = replayActions;'
$assignAfter = @'
            _replayActions = replayActions;
            _replayEvents = replayEvents;
            _expectedLiveState = expectedLiveState;
            _branchActions = branchActions;
            _branchActionFingerprints = branchActionFingerprints;
'@
$shadow = Replace-ExactOnce $shadow $assignBefore $assignAfter "shadow driver event constructor assignment"

# ShadowServe's own self-test constructs the driver directly. Keep that legacy
# integer-index test on the old path by supplying null typed-replay inputs and
# disabling exact mode explicitly.
$selfTestCallBefore = @'
                shadowEnc, dummyIn, dummyOut, 99, s.actions, s.obsHash, s.kind, s.nActions,
                resampleSeed: 1234567UL, resampleMacro: false, forcedAction: 0, mode: "verify_only",
'@
$selfTestCallAfter = @'
                shadowEnc, dummyIn, dummyOut, 99, s.actions, null, null, Array.Empty<int>(), Array.Empty<string>(), s.obsHash, s.kind, s.nActions,
                resampleSeed: 1234567UL, resampleMacro: false, exactReplay: false, forcedAction: 0, mode: "verify_only",
'@
$shadow = Replace-ExactOnce $shadow $selfTestCallBefore $selfTestCallAfter "ShadowServe self-test constructor compatibility"

# Arm the replay header before RunEpisode. RunDriver consumes it from
# OnRunSetUp after SetUpSavedSingleplayer and before Launch. Always clear it
# afterwards, including aborts, to prevent cross-request state leakage.
$runStartBefore = @'
        Stopwatch totalSw = Stopwatch.StartNew();
        EpisodeResult res;
        try
'@
$runStartAfter = @'
        if (replayHeader != null)
        {
            ShadowReplayBootstrap.Arm(replayHeader);
        }
        Stopwatch totalSw = Stopwatch.StartNew();
        EpisodeResult res;
        try
'@
$shadow = Replace-ExactOnce $shadow $runStartBefore $runStartAfter "replay bootstrap arming"

$catchEndBefore = @'
            return;
        }

        string status = driver.Status;
'@
$catchEndAfter = @'
            return;
        }
        finally
        {
            ShadowReplayBootstrap.Clear();
        }

        string status = driver.Status;
'@
$shadow = Replace-ExactOnce $shadow $catchEndBefore $catchEndAfter "replay bootstrap cleanup"

$policyCapBefore = '            MaxPolicyDecisions = replayActions.Length + maxSteps + 32,'
$policyCapAfter = '            MaxPolicyDecisions = (replayEvents?.Count ?? replayActions.Length) + branchActions.Length + maxSteps + 32,'
$shadow = Replace-ExactOnce $shadow $policyCapBefore $policyCapAfter "typed replay policy decision cap"

# The typed replay adapter resolves each event only against the production
# host's legal actions. Card selections are advanced across all decisions in
# their frame, including an explicit final confirmation.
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
            // Phase A: consume typed live MCR events until the target decision.
            // If no event remains, this decision is the reconstruction boundary.
            if (_replayEvents != null)
            {
                int? replayAction = ReplayTypedEvent(decision, ctx);
                if (replayAction.HasValue)
                {
                    return replayAction.Value;
                }
            }
            // Backwards-compatible SpireNet path for callers using integer action indexes.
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
$shadow = Replace-ExactOnce $shadow $decideBefore $decideAfter "typed replay decision loop"

# Branch requests stop at the next actual engine decision. Every action is
# revalidated against the exact legal-action fingerprint produced at its parent.
$branchAnchor = @'
                _floorAtStart = ctx.Run.TotalFloor;
                _actAtStart = ctx.Run.CurrentActIndex;
                _rolloutStartTs = Stopwatch.GetTimestamp();
                RolloutSteps = 0;
                return _forcedAction;
'@
$branchReplacement = @'
                _floorAtStart = ctx.Run.TotalFloor;
                _actAtStart = ctx.Run.CurrentActIndex;
                _rolloutStartTs = Stopwatch.GetTimestamp();
                RolloutSteps = 0;
                if (_mode == "decision" || _mode == "branch")
                {
                    if (_branchActions.Length == 0)
                    {
                        StopAtDecision(ctx, decision);
                    }
                    return NextBranchAction(ctx, decision);
                }
                return _forcedAction;
'@
$shadow = Replace-ExactOnce $shadow $branchAnchor $branchReplacement "branch root decision"

$phaseCAnchor = @'
            // Phase C: rollout after forcedAction.
            SnapshotPlayerMetrics(ctx);

            if (_mode == "fight")
'@
$phaseCReplacement = @'
            // Phase C: execute an independently replayed hypothetical branch.
            SnapshotPlayerMetrics(ctx);
            if (_mode == "branch")
            {
                bool stillSameFight = ctx.Run.CurrentRoom is CombatRoom branchRoom
                    && ctx.CombatManager.IsInProgress
                    && ReferenceEquals(branchRoom, _forkRoom);
                if (!stillSameFight)
                {
                    _enc.EncodeDecision(decision, _episodeId, stepId, autoSteps);
                    TrailingObs = _enc.Payload.ToArray();
                    Status = ctx.LocalPlayer.Creature.CurrentHp <= 0 ? "wiped" : "won";
                    FinishRolloutTiming();
                    throw new PolicyStopException("branch_combat_terminal");
                }
                if (_branchActionIndex >= _branchActions.Length)
                {
                    StopAtDecision(ctx, decision);
                }
                return NextBranchAction(ctx, decision);
            }

            // Existing SpireNet rollout modes remain unchanged.
            if (_mode == "fight")
'@
$shadow = Replace-ExactOnce $shadow $phaseCAnchor $phaseCReplacement "branch continuation"

$decisionMethodAnchor = @'
        private void SnapshotPlayerMetrics(RunContext ctx)
'@
$decisionMethods = @'
        private int NextBranchAction(RunContext ctx, Decision decision)
        {
            if (_branchActionIndex >= _branchActions.Length)
            {
                throw new InvalidOperationException("No branch action is available at this decision.");
            }
            int actionIndex = _branchActions[_branchActionIndex];
            if ((uint)actionIndex >= (uint)decision.Actions.Count)
            {
                throw new InvalidOperationException("Branch action " + actionIndex + " is outside the current legal-action list.");
            }
            string actual = ShadowDecisionSnapshot.Fingerprint(decision.Actions[actionIndex], ctx);
            string expected = _branchActionFingerprints[_branchActionIndex];
            if (!string.Equals(actual, expected, StringComparison.Ordinal))
            {
                throw new InvalidOperationException(
                    "Branch action fingerprint mismatch at depth " + _branchActionIndex +
                    ": expected " + expected + ", host " + actual + ".");
            }
            _branchActionIndex++;
            RolloutSteps++;
            return actionIndex;
        }

        private void StopAtDecision(RunContext ctx, Decision decision)
        {
            DecisionSnapshot = ShadowDecisionSnapshot.Capture(ctx, decision);
            _enc.EncodeDecision(decision, _episodeId, (int)ctx.Counters.PolicyDecisions, 0);
            TrailingObs = _enc.Payload.ToArray();
            Status = "decision";
            FinishRolloutTiming();
            throw new PolicyStopException("branch_decision");
        }

        private void SnapshotPlayerMetrics(RunContext ctx)
'@
$shadow = Replace-ExactOnce $shadow $decisionMethodAnchor $decisionMethods "branch decision snapshot methods"



$stateAnchor = @'
                SnapshotPlayerMetrics(ctx);

                bool kindOrCountBad = (_expectedKind >= 0 && ShadowKind != _expectedKind)
'@
$stateReplacement = @'
                SnapshotPlayerMetrics(ctx);

                if (_replayEvents != null)
                {
                    if (_expectedLiveState == null)
                    {
                        Status = "state_mismatch";
                        Detail = "typed MCR replay has no expected live-state snapshot.";
                        throw new PolicyStopException("live_state_mismatch");
                    }
                    var liveMatch = ShadowLiveStateMatcher.Compare(ctx, _expectedLiveState);
                    _liveStateMatched = liveMatch.Matched;
                    _liveStateDetail = liveMatch.Detail;
                    _liveStateFieldsCompared = liveMatch.ComparedFields;
                    if (!liveMatch.Matched)
                    {
                        Status = "state_mismatch";
                        Detail = liveMatch.Detail;
                        throw new PolicyStopException("live_state_mismatch");
                    }
                }

                bool kindOrCountBad = (_expectedKind >= 0 && ShadowKind != _expectedKind)
'@
$shadow = Replace-ExactOnce $shadow $stateAnchor $stateReplacement "strict live state comparison"

$methodAnchor = @'
        private void SnapshotPlayerMetrics(RunContext ctx)
'@
$replayMethod = @'
        public int ReplayEventsConsumed => _replayEventIdx;
        public bool LiveStateMatched => _liveStateMatched;
        public string LiveStateDetail => _liveStateDetail;
        public int LiveStateFieldsCompared => _liveStateFieldsCompared;

        private int? ReplayTypedEvent(Decision decision, RunContext ctx)
        {
            try
            {
                if (_replaySelection != null)
                {
                    // Some game selectors auto-close after the last requested pick,
                    // while others expose an explicit ConfirmSelection action.
                    if (_replaySelection.AllPicksApplied && !_replaySelection.IsCurrentFrame(decision))
                    {
                        _replaySelection = null;
                    }
                    else
                    {
                        int selected = _replaySelection.Next(decision);
                        if (selected < 0)
                        {
                            throw new InvalidOperationException("The current card-selection frame does not offer the recorded next selection.");
                        }
                        if (_replaySelection.Completed)
                        {
                            _replaySelection = null;
                        }
                        return selected;
                    }
                }

                JsonObject? replayEvent = ShadowReplayMapping.NextRelevantEvent(
                    _replayEvents!, ref _replayEventIdx, decision, ctx, ref _replayOwnerId);
                if (replayEvent == null)
                {
                    return null;
                }

                string? kind = replayEvent["kind"]?.GetValue<string>();
                if (kind == "player-choice")
                {
                    _replaySelection = ShadowReplayMapping.CreateSelection(decision, ctx, replayEvent);
                    int selected = _replaySelection.Next(decision);
                    if (selected < 0)
                    {
                        throw new InvalidOperationException("The host did not offer the recorded first card-selection action.");
                    }
                    if (_replaySelection.Completed)
                    {
                        _replaySelection = null;
                    }
                    return selected;
                }

                int mapped = ShadowReplayMapping.FindCombatAction(decision, ctx, replayEvent);
                if (mapped < 0)
                {
                    throw new InvalidOperationException(
                        "No legal host action matched recorded " +
                        (replayEvent["actionType"]?.GetValue<string>() ?? kind ?? "<unknown>") +
                        " at event index " + (_replayEventIdx - 1) + ".");
                }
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
$shadow = Replace-ExactOnce $shadow $methodAnchor $replayMethod "typed replay driver method"

# Parse the replay bootstrap counters with range checks. These are the exact
# values read from CombatReplayWriter, not derived or guessed counters.
$cacheAnchor = @'
    private static void CacheSnapshot(Dictionary<long, string> map, LinkedList<long> order, long sid, string json)
'@
$headerHelpers = @'
    private static ShadowReplayHeader ReadReplayHeader(JsonNode? node)
    {
        if (node is not JsonObject header)
        {
            throw new InvalidOperationException("typed replay requires a replay_header object.");
        }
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
        {
            throw new InvalidOperationException("replay_header." + key + " is missing.");
        }
        if (value.TryGetValue(out uint number)) return number;
        if (value.TryGetValue(out int signed) && signed >= 0) return (uint)signed;
        if (value.TryGetValue(out long wide) && wide >= 0 && wide <= uint.MaxValue) return (uint)wide;
        if (value.TryGetValue(out string? text) && uint.TryParse(text, out uint parsed)) return parsed;
        throw new InvalidOperationException("replay_header." + key + " is not a uint32.");
    }

    private static IReadOnlyList<uint> ReadRequiredUInt32Array(JsonNode? node, string key)
    {
        if (node is not JsonArray array)
        {
            throw new InvalidOperationException("replay_header." + key + " must be an array.");
        }
        List<uint> values = new List<uint>(array.Count);
        foreach (JsonNode? item in array)
        {
            if (item is not JsonValue value)
            {
                throw new InvalidOperationException("replay_header." + key + " contains a non-number.");
            }
            if (value.TryGetValue(out uint number))
            {
                values.Add(number);
            }
            else if (value.TryGetValue(out int signed) && signed >= 0)
            {
                values.Add((uint)signed);
            }
            else if (value.TryGetValue(out long wide) && wide >= 0 && wide <= uint.MaxValue)
            {
                values.Add((uint)wide);
            }
            else
            {
                throw new InvalidOperationException("replay_header." + key + " contains a value outside uint32.");
            }
        }
        return values;
    }

    private static void ValidateReplayEvents(JsonArray events)
    {
        for (int i = 0; i < events.Count; i++)
        {
            if (events[i] is not JsonObject replayEvent)
            {
                throw new InvalidOperationException("replay_events[" + i + "] is not an object.");
            }
            if (ReadInt(replayEvent, "index", -1) != i)
            {
                throw new InvalidOperationException("replay_events must contain the complete zero-based ordered prefix; mismatch at " + i + ".");
            }
            if (!ReadBool(replayEvent, "complete", false))
            {
                throw new InvalidOperationException("replay_events[" + i + "] is incomplete.");
            }
            string? kind = replayEvent["kind"]?.GetValue<string>();
            if (kind == null || kind == "unknown")
            {
                throw new InvalidOperationException("replay_events[" + i + "] has an unknown event kind.");
            }
        }
    }

    private static string[] ReadStringArray(JsonNode? node)
    {
        if (node == null) return Array.Empty<string>();
        if (node is not JsonArray array) throw new InvalidOperationException("branch_action_fingerprints must be an array.");
        string[] values = new string[array.Count];
        for (int i = 0; i < array.Count; i++)
        {
            if (array[i] is not JsonValue value || !value.TryGetValue(out string? text) || text == null)
            {
                throw new InvalidOperationException("branch_action_fingerprints contains a non-string value.");
            }
            values[i] = text;
        }
        return values;
    }

    private static void CacheSnapshot(Dictionary<long, string> map, LinkedList<long> order, long sid, string json)
'@
$shadow = Replace-ExactOnce $shadow $cacheAnchor $headerHelpers "typed replay header and event validation helpers"

$summaryBefore = '            ["steps"] = driver.RolloutSteps,'
$summaryAfter = @'
            ["steps"] = driver.RolloutSteps,
            ["replay_events_consumed"] = driver.ReplayEventsConsumed,
            ["live_state_match"] = driver.LiveStateMatched,
            ["live_state_detail"] = driver.LiveStateDetail,
            ["live_state_fields_compared"] = driver.LiveStateFieldsCompared,
            ["decision_snapshot"] = driver.DecisionSnapshot,
'@
$shadow = Replace-ExactOnce $shadow $summaryBefore $summaryAfter "typed replay response cursor"

$okBefore = 'bool ok = status is "won" or "wiped" or "run_won" or "horizon" or "truncated" or "verified" or "cancelled";'
$okAfter = 'bool ok = status is "won" or "wiped" or "run_won" or "horizon" or "truncated" or "verified" or "cancelled" or "decision";'
$shadow = Replace-ExactOnce $shadow $okBefore $okAfter "decision status result"

# Ensure the normal fair-play path remains the default. exact_replay is
# explicit, and the typed replay route requires it.
$resampleBlock = @'
                bool doMacroResample = _resampleMacro || _mode == "macro";
                Resampler.Rerandomise(ctx, _enc, _resampleSeed, PileOrder.Canonical, resampleMacroState: doMacroResample);
                _enc.EncodeDecision(decision, _episodeId, stepId, autoSteps);
                if (!SearchExtension.SameFrame(_enc.Payload, beforeObs))
                {
                    Status = "error";
                    Detail = "resampler altered public OBS frame";
                    throw new PolicyStopException("resample_invariant");
                }
'@
$resampleBlockPatched = @'
                if (!_exactReplay)
                {
                    bool doMacroResample = _resampleMacro || _mode == "macro";
                    Resampler.Rerandomise(ctx, _enc, _resampleSeed, PileOrder.Canonical, resampleMacroState: doMacroResample);
                    _enc.EncodeDecision(decision, _episodeId, stepId, autoSteps);
                    if (!SearchExtension.SameFrame(_enc.Payload, beforeObs))
                    {
                        Status = "error";
                        Detail = "resampler altered public OBS frame";
                        throw new PolicyStopException("resample_invariant");
                    }
                }
'@
$shadow = Replace-ExactOnce $shadow $resampleBlock $resampleBlockPatched "exact replay resampler switch"

# Snapshot-only and branch modes do not force a rollout action at the target
# boundary. Keep the existing action-index validation for the legacy modes.
$forcedActionBefore = 'if ((uint)_forcedAction >= (uint)decision.Actions.Count)'
$forcedActionAfter = 'if (_mode is not ("decision" or "branch") && (uint)_forcedAction >= (uint)decision.Actions.Count)'
$shadow = Replace-ExactOnce $shadow $forcedActionBefore $forcedActionAfter "forced action validation guard"

Set-Content -Path $shadowPath -Value $shadow -NoNewline -Encoding utf8
Write-Host "SpireNet v1.1 Reliquary typed MCR replay adapter injected and verified."
