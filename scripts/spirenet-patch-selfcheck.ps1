[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$tempRoot = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [System.IO.Path]::GetTempPath() }
$workRoot = Join-Path $tempRoot "reliquary-spirenet-v1.1-patch-check"
$downloadRoot = Join-Path $workRoot "download"
$extractRoot = Join-Path $downloadRoot "source"
$hostRoot = Join-Path $workRoot "host"
$archivePath = Join-Path $downloadRoot "spirenet-v1.1.zip"

if (Test-Path $workRoot) { Remove-Item -Recurse -Force $workRoot }
New-Item -ItemType Directory -Force -Path $downloadRoot | Out-Null

$archiveUrl = "https://github.com/YuuLuo/spirenet/archive/refs/tags/v1.1.zip"
Write-Host "Downloading pinned SpireNet v1.1 source for patch compatibility check."
Invoke-WebRequest -Uri $archiveUrl -OutFile $archivePath
New-Item -ItemType Directory -Force -Path $extractRoot | Out-Null
& tar.exe -xf $archivePath -C $extractRoot
if ($LASTEXITCODE -ne 0) { throw "Could not extract pinned SpireNet source archive." }

$sourceRoot = Get-ChildItem -Path $extractRoot -Directory | Select-Object -First 1
if (-not $sourceRoot) { throw "SpireNet archive did not contain a source directory." }
$sourceHost = Join-Path $sourceRoot.FullName "host"
if (-not (Test-Path (Join-Path $sourceHost "SpireHost.Driver\HostSession.cs")) -or
    -not (Test-Path (Join-Path $sourceHost "SpireHost.Search\ShadowServe.cs"))) {
    throw "Pinned SpireNet v1.1 source does not contain the expected host projects."
}

# This pinned upstream file uses the same no-hook local-cost API injected into
# the Scry/host state parity check. Keep its enum namespace and call in sync.
$catalogExportPath = Join-Path $sourceHost "SpireHost.Obs\Vocab\CatalogExport.cs"
if (-not (Test-Path $catalogExportPath)) {
    throw "Pinned SpireNet v1.1 source is missing CatalogExport.cs."
}
$catalogExport = Get-Content -Raw -Path $catalogExportPath
if (-not $catalogExport.Contains("GetWithModifiers(CostModifiers.None)") -or
    -not $catalogExport.Contains("using MegaCrit.Sts2.Core.Entities.Cards;")) {
    throw "Pinned SpireNet card-cost API/namespace no longer matches the injected live-state adapter."
}

Copy-Item -Recurse -Force $sourceHost $hostRoot

# Adapt the actual v1.1 host source to the pinned v0.115.0 release before
# applying Reliquary's exact-replay extension.
$gameCompatPatch = Join-Path $repoRoot "scripts\patch-spirenet-v115-compat.ps1"
& $gameCompatPatch -HostRoot $hostRoot
if ($LASTEXITCODE -ne 0) { throw "SpireNet v0.115.0 compatibility patch failed." }

$assemblies = Get-Content -Raw -Path (Join-Path $hostRoot "SpireHost.Core\Boot\GameAssemblies.cs")
if (-not $assemblies.Contains('PinnedSts2Sha256 = "395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0"') -or
    -not $assemblies.Contains('PinnedVersion = "v0.115.0"') -or
    -not $assemblies.Contains('PinnedCommit = "5b7e59a8"')) {
    throw "Patched SpireNet GameAssemblies does not pin the expected v0.115.0 binary."
}
$melody = Get-Content -Raw -Path (Join-Path $hostRoot "SpireHost.Obs\Encoding\ObsEncoder.Combat.cs")
if ($melody.Contains("MelodyCmd.PlayedThisTurn") -or
    -not $melody.Contains("MelodyCmd.Walk(p, null).Held")) {
    throw "SpireNet still uses the removed v0.115.0 MelodyCmd API."
}
$veteranProfile = Get-Content -Raw -Path (Join-Path $hostRoot "SpireHost.Core\Boot\VeteranProfile.cs")
foreach ($needle in @(
    'SetStandardModeStat(cs, "TotalWins", 1);',
    'SetStandardModeStat(cs, "TotalLosses", 1);',
    'GetProgressRunCount(p)',
    'GetCharacterRunCount(cs)',
    'StandardStats',
    'GetStatsForMode',
    'GetTotalNumberOfRuns',
    'GetTotalNumberOfWins',
    'GetTotalNumberOfLosses'
)) {
    if (-not $veteranProfile.Contains($needle)) {
        throw "SpireNet v0.115.0 VeteranProfile is missing the mode-stat compatibility adapter: $needle"
    }
}
if ($veteranProfile.Contains('cs.TotalWins') -or
    $veteranProfile.Contains('cs.TotalLosses') -or
    $veteranProfile.Contains('p.NumberOfRuns')) {
    throw "SpireNet v0.115.0 VeteranProfile still compiles against removed flat statistics members."
}

$treasure115 = Get-Content -Raw -Path (Join-Path $hostRoot "SpireHost.Driver.Rooms\Treasure.cs")
if (-not $treasure115.Contains('new PickRelicAction(client.Player, a.Source.Index, GetCurrentRelicPickRoundIndex(sync))') -or
    -not $treasure115.Contains('private static int GetCurrentRelicPickRoundIndex(TreasureRoomRelicSynchronizer synchronizer)') -or
    $treasure115.Contains('new PickRelicAction(client.Player, a.Source.Index)')) {
    throw "SpireNet v0.115.0 treasure handler does not forward the active relic-pick round index."
}

$runDriver = Get-Content -Raw -Path (Join-Path $hostRoot "SpireHost.Driver\RunDriver.cs")
if (-not $runDriver.Contains('rm.CleanUp(graceful: false);') -or
    $runDriver.Contains('rm.CleanUp();')) {
    throw "SpireNet v0.115.0 host teardown must bypass UI-dependent graceful abandonment."
}

$obsEncoder115 = Get-Content -Raw -Path (Join-Path $hostRoot "SpireHost.Obs\Encoding\ObsEncoder.cs")
if (-not $obsEncoder115.Contains('SpireHost.Boot.GameAssemblies.Sts2Sha256') -or
    -not $obsEncoder115.Contains('Options.ExactGameCalls = true;') -or
    -not $obsEncoder115.Contains('395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0')) {
    throw "SpireNet v0.115.0 observation encoder must use direct game-hook calls for the pinned game binary."
}

$bootstraps115 = Get-Content -Raw -Path (Join-Path $hostRoot "SpireHost.Core\Boot\Bootstraps.cs")
$ledger115 = Get-Content -Raw -Path (Join-Path $hostRoot "FIDELITY.md")
if (-not $bootstraps115.Contains("LocManager.Instance is populated from the selected game's locally extracted English bundle") -or
    -not $ledger115.Contains("LocManager.Instance is populated from the selected game's locally extracted English bundle") -or
    -not $ledger115.Contains('MegaCrit.Sts2.Core.Commands.CreatureCmd+<Kill>d__20::MoveNext') -or
    $ledger115.Contains('MegaCrit.Sts2.Core.Commands.CreatureCmd+<Kill>d__17::MoveNext')) {
    throw "SpireNet v0.115.0 fidelity ledger does not match the patched localization and natural-death records."
}

$replayer = Get-Content -Raw -Path (Join-Path $hostRoot "SpireHost.Replay\McrReplayer.cs")
if (-not $replayer.Contains('r.version != "v0.115.0" || r.gitCommit != "5b7e59a8"') -or
    -not $replayer.Contains('host is v0.115.0/5b7e59a8') -or
    $replayer.Contains('v0.113.0/16ac0fe3')) {
    throw "SpireNet replay preflight is not pinned to STS2 v0.115.0."
}

$patcher = Join-Path $repoRoot "scripts\patch-spirenet-shadow-replay.ps1"
$patchRoot = Join-Path $repoRoot "headless\spirenet-patches"
& $patcher -HostRoot $hostRoot -PatchRoot $patchRoot -GameVersion "v0.115.0" -GameCommit "5b7e59a8"
if ($LASTEXITCODE -ne 0) { throw "SpireNet replay patcher failed." }
$v115Bootstrap = Get-Content -Raw -Path (Join-Path $hostRoot "SpireHost.Driver\ShadowReplayBootstrap.cs")
if (-not $v115Bootstrap.Contains('using System.Linq;') -or
    -not $v115Bootstrap.Contains('header.RewardIds.Select(id => checked((int)id)).ToList()') -or
    $v115Bootstrap.Contains('FastForwardRewardIds(new List<uint>')) {
    throw "SpireNet v0.115.0 replay bootstrap does not convert reward IDs to the beta API's List<int>."
}


$hostSessionPath = Join-Path $hostRoot "SpireHost.Driver\HostSession.cs"
$shadowServePath = Join-Path $hostRoot "SpireHost.Search\ShadowServe.cs"
$session = Get-Content -Raw -Path $hostSessionPath
$shadow = Get-Content -Raw -Path $shadowServePath
$mapping = Get-Content -Raw -Path (Join-Path $hostRoot "SpireHost.Search\ShadowReplayMapping.cs")
if (-not $mapping.Contains('using MegaCrit.Sts2.Core.GameActions.Multiplayer;')) {
    throw "SpireNet shadow replay mapping is missing the NetCombatCardDb namespace."
}
if (-not $shadow.Contains('return NextBranchAction(ctx, decision);') -or
    $shadow.Contains('return NextBranchAction(decision);')) {
    throw "SpireNet shadow branch continuation does not pass RunContext to NextBranchAction."
}

$requiredSession = @(
    "Registry.SetLifecycle(new ShadowReplayBootstrapLifecycle());"
)
foreach ($needle in $requiredSession) {
    if (-not $session.Contains($needle)) {
        throw "Generated HostSession is missing required replay integration: $needle"
    }
}

$requiredShadow = @(
    'bool exactReplay = ReadBool(req, "exact_replay", false);',
    'JsonArray? replayEvents = req["replay_events"] as JsonArray;',
    'req["game_version"]?.GetValue<string>() != "v0.115.0"',
    'req["game_commit"]?.GetValue<string>() != "5b7e59a8"',
    'ShadowReplayMapping.NextRelevantEvent',
    'ref _replayOwnerId',
    'ctx.SeatCount != 1',
    'replayOwnerId.Value != eventPlayerId.Value',
    'ShadowLiveStateMatcher.Compare',
    'ShadowDecisionSnapshot.Capture',
    'ShadowDecisionSnapshot.Fingerprint',
    'ReplayEventsConsumed',
    'LiveStateMatched',
    'if (_mode is not ("decision" or "branch")',
    'if (_mode == "decision" || _mode == "branch")',
    'bool stillSameFight',
    '["decision_snapshot"] = driver.DecisionSnapshot',
    'or "decision";'
)
foreach ($needle in $requiredShadow) {
    if (-not $shadow.Contains($needle)) {
        throw "Generated ShadowServe is missing required replay integration: $needle"
    }
}

foreach ($relative in @(
    "SpireHost.Driver\ShadowReplayBootstrap.cs",
    "SpireHost.Search\ShadowReplayMapping.cs",
    "SpireHost.Search\ShadowLiveStateMatcher.cs",
    "SpireHost.Search\ShadowDecisionSnapshot.cs"
)) {
    if (-not (Test-Path (Join-Path $hostRoot $relative))) {
        throw "Patched host source is missing $relative"
    }
}

$mappingPath = Join-Path $hostRoot "SpireHost.Search\ShadowReplayMapping.cs"
$mapping = Get-Content -Raw -Path $mappingPath
foreach ($needle in @(
    'ctx.SeatCount != 1',
    'ReferenceEquals(ctx.Run.Players[0], ctx.LocalPlayer)',
    'replayOwnerId.Value != eventPlayerId.Value'
)) {
    if (-not $mapping.Contains($needle)) {
        throw "Typed replay mapping is missing single-player owner validation: $needle"
    }
}
if ($mapping.Contains('eventPlayerId.Value != ctx.LocalPlayer.NetId')) {
    throw "Typed replay mapping must not compare runtime NetIds across isolated game processes."
}

$decisionSnapshotPath = Join-Path $hostRoot "SpireHost.Search\ShadowDecisionSnapshot.cs"
$decisionSnapshot = Get-Content -Raw -Path $decisionSnapshotPath
$requiredSnapshotFields = @(
    '["skip_next_duration_tick"] = (bool?)power.SkipNextDurationTick',
    '["enchantment_status"] = card.Enchantment == null ? 0 : (int)card.Enchantment.Status',
    '["default_cost"] = card.EnergyCost.Canonical',
    '["current_cost"] = (int)card.EnergyCost.GetWithModifiers(CostModifiers.None)',
    '["next_move_id"] = enemy.Monster?.NextMove?.StateId',
    '["target_name"] = target?.Name',
    '["target_side"] = target == null ? null : target.IsEnemy ? "enemy" : "ally"',
    '["target_type"] = targetType',
    '["selection_kind"] = selectionContext?.Kind.ToString()',
    '["potion_id"] = potion?.Id.Entry',
    '["allies"] = allies'
)
foreach ($needle in $requiredSnapshotFields) {
    if (-not $decisionSnapshot.Contains($needle)) {
        throw "Generated ShadowDecisionSnapshot is missing a field required by the live-state matcher: $needle"
    }
}

$powerLifecycleField = '["skip_next_duration_tick"] = (bool?)power.SkipNextDurationTick'
$powerLifecycleOccurrences = ([regex]::Matches($decisionSnapshot, [regex]::Escape($powerLifecycleField))).Count
if ($powerLifecycleOccurrences -ne 3) {
    throw "Generated ShadowDecisionSnapshot must serialize the optional lifecycle field for player, enemy and ally powers; found $powerLifecycleOccurrences occurrences."
}

$matcherPath = Join-Path $hostRoot "SpireHost.Search\ShadowLiveStateMatcher.cs"
$matcher = Get-Content -Raw -Path $matcherPath
foreach ($needle in @(
    'CheckBool(item, "skip_next_duration_tick"',
    'CheckInt(item, "enchantment_status"',
    'CheckInt(item, "current_cost"',
    'Math.Max(0, (int)card.EnergyCost.GetWithModifiers(CostModifiers.None))',
    'CheckInt(item, "default_cost"'
    'enemy.Monster?.NextMove?.StateId'
)) {
    if (-not $matcher.Contains($needle)) {
        throw "Pinned ShadowLiveStateMatcher no longer checks the expected live-state field: $needle"
    }
}


# Repeat the exact-source adaptation and replay integration for the stable
# public branch. The host is built for one installed branch at a time; it must
# never be allowed to load another branch's assembly.
$stableHostRoot = Join-Path $workRoot "host-v0.111.1"
Copy-Item -Recurse -Force $sourceHost $stableHostRoot
$stableCompatPatch = Join-Path $repoRoot "scripts\patch-spirenet-v111-compat.ps1"
& $stableCompatPatch -HostRoot $stableHostRoot
if ($LASTEXITCODE -ne 0) { throw "SpireNet v0.111.1 compatibility patch failed." }

$stableAssemblies = Get-Content -Raw -Path (Join-Path $stableHostRoot "SpireHost.Core\Boot\GameAssemblies.cs")
if (-not $stableAssemblies.Contains('PinnedSts2Sha256 = "3fb1fa1bf0249087b706a5d0f062a60579e2f5b08df4ee477ddd6f2607f654d5"') -or
    -not $stableAssemblies.Contains('PinnedVersion = "v0.111.1"') -or
    -not $stableAssemblies.Contains('PinnedCommit = "cc1f9462"')) {
    throw "Patched SpireNet GameAssemblies does not pin the expected v0.111.1 public binary."
}
$stableMelody = Get-Content -Raw -Path (Join-Path $stableHostRoot "SpireHost.Obs\Encoding\ObsEncoder.Combat.cs")
if ($stableMelody.Contains("MelodyCmd.PlayedThisTurn") -or $stableMelody.Contains("CardTag.Wah") -or
    -not $stableMelody.Contains("private static int MelodyBits(Player p) => 0;")) {
    throw "SpireNet v0.111.1 adaptation still references the Fool-only melody API."
}
$stableReplayer = Get-Content -Raw -Path (Join-Path $stableHostRoot "SpireHost.Replay\McrReplayer.cs")
if (-not $stableReplayer.Contains('r.version != "v0.111.1" || r.gitCommit != "cc1f9462"') -or
    -not $stableReplayer.Contains('host is v0.111.1/cc1f9462') -or
    $stableReplayer.Contains('v0.113.0/16ac0fe3')) {
    throw "SpireNet replay preflight is not pinned to STS2 v0.111.1."
}

$mcrCommands = Get-Content -Raw -Path (Join-Path $stableHostRoot "SpireHost.Replay\McrCommands.cs")
if ($mcrCommands.Contains("GameMode.Dread") -or $mcrCommands.Contains("GameMode.Blitz") -or
    -not $mcrCommands.Contains("bool mode = run.GameMode == MegaCrit.Sts2.Core.Runs.GameMode.Standard;") -or
    -not $mcrCommands.Contains("bool enough = entries >= 5;")) {
    throw "SpireNet stable MCR archive selector still uses unavailable game modes."
}
$driverPatches = Get-Content -Raw -Path (Join-Path $stableHostRoot "SpireHost.Driver\DriverPatches.cs")
if ($driverPatches.Contains("GameMode.Blitz") -or -not $driverPatches.Contains("if (ctx == null)")) {
    throw "SpireNet stable proceed hook still uses the unavailable Blitz game mode."
}
$resampler = Get-Content -Raw -Path (Join-Path $stableHostRoot "SpireHost.Search\Resampler.cs")
if ($resampler.Contains("GameMode.Blitz") -or -not $resampler.Contains("bool isBlitz = false;")) {
    throw "SpireNet stable resampler still uses the unavailable Blitz game mode."
}
$eventHandler = Get-Content -Raw -Path (Join-Path $stableHostRoot "SpireHost.Driver.Events\EventRoomHandler.cs")
if ($eventHandler.Contains("FoolPronounGuess") -or -not $eventHandler.Contains("owner.Character.AddDetailsTo(ev.Description);")) {
    throw "SpireNet stable event description still uses the unavailable Fool pronoun API."
}
& $patcher -HostRoot $stableHostRoot -PatchRoot $patchRoot -GameVersion "v0.111.1" -GameCommit "cc1f9462"
if ($LASTEXITCODE -ne 0) { throw "SpireNet v0.111.1 replay patcher failed." }
$stableBootstrap = Get-Content -Raw -Path (Join-Path $stableHostRoot "SpireHost.Driver\ShadowReplayBootstrap.cs")
if (-not $stableBootstrap.Contains('FastForwardRewardIds(new List<uint>(header.RewardIds))') -or
    $stableBootstrap.Contains('Select(id => checked((int)id))')) {
    throw "SpireNet v0.111.1 replay bootstrap should retain the stable List<uint> reward ID API."
}

$stableShadow = Get-Content -Raw -Path (Join-Path $stableHostRoot "SpireHost.Search\ShadowServe.cs")
foreach ($needle in @(
    'req["game_version"]?.GetValue<string>() != "v0.111.1"',
    'req["game_commit"]?.GetValue<string>() != "cc1f9462"',
    'ShadowLiveStateMatcher.Compare',
    'ShadowDecisionSnapshot.Capture'
)) {
    if (-not $stableShadow.Contains($needle)) {
        throw "Stable public ShadowServe is missing the expected replay guard: $needle"
    }
}

Write-Host "OK: SpireNet v1.1 source adapters and exact-replay patches passed for STS2 public v0.111.1 and public-beta v0.115.0."

