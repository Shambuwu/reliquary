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

# CatalogExport reads unmodified catalog costs. Live parity deliberately uses
# CostModifiers.Local instead; both share this API and enum namespace.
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

# Run the actual single-seat target predicate, independent of game assemblies.
$targetClass = $mapping.Substring($mapping.IndexOf('public static class PotionTarget'))
Add-Type -TypeDefinition $targetClass
if (-not [PotionTarget]::Matches(41, 41, $null, 1, $true, 1) -or
    -not [PotionTarget]::Matches(41, $null, $null, 1, $true, 1) -or
    -not [PotionTarget]::Matches(41, $null, 1, 1, $true, $null) -or
    -not [PotionTarget]::Matches(41, $null, 7, 1, $false, 7) -or
    [PotionTarget]::Matches(41, 99, $null, 1, $true, 1) -or
    [PotionTarget]::Matches(41, $null, 7, 1, $false, 8) -or
    [PotionTarget]::Matches(41, $null, 7, 1, $true, 1) -or
    [PotionTarget]::Matches(41, $null, $null, 1, $false, 7)) {
    throw "Potion replay self/owner or directed-target regression."
}

$decisionSnapshotPath = Join-Path $hostRoot "SpireHost.Search\ShadowDecisionSnapshot.cs"
$decisionSnapshot = Get-Content -Raw -Path $decisionSnapshotPath
$requiredSnapshotFields = @(
    '["skip_next_duration_tick"] = (bool?)power.SkipNextDurationTick',
    '["enchantment_status"] = card.Enchantment == null ? 0 : (int)card.Enchantment.Status',
    '["default_cost"] = card.EnergyCost.Canonical',
    '["current_cost"] = Math.Max(0, (int)card.EnergyCost.GetWithModifiers(CostModifiers.Local))',
    '["next_move_id"] = enemy.Monster?.NextMove?.StateId',
    '["target_name"] = target?.Name',
    '["target_side"] = target == null ? null : target.IsEnemy ? "enemy" : "ally"',
    '["target_type"] = targetType',
    '["selection_kind"] = selectionContext?.Kind.ToString()',
    '["potion_id"] = potion?.Id.Entry',
    '["card_resolved_cost"] = card != null && action.Verb == Verb.PlayCard && !card.EnergyCost.CostsX ? card.EnergyCost.GetResolved() : (int?)null',
    '["local_cost_state"] = CaptureLocalCostState(card.EnergyCost)',
    'typeof(CardEnergyCost).GetField("_base", CostFields)',
    'typeof(CardEnergyCost).GetField("_localModifiers", CostFields)',
    '["expiration"] = (int)modifier.Expiration',
    '["reduce_only"] = modifier.IsReduceOnly',
    '["card_modifiers"] = card == null ? null : new JsonObject',
    '["enchantment"] = card.Enchantment == null ? null : new JsonObject',
    '["id"] = card.Enchantment.Id.Entry',
    '["amount"] = card.Enchantment.Amount',
    '["status"] = (int)card.Enchantment.Status',
    '["affliction"] = card.Affliction == null ? null : new JsonObject',
    '["id"] = card.Affliction.Id.Entry',
    '["amount"] = card.Affliction.Amount',
    '["allies"] = allies'
)
foreach ($needle in $requiredSnapshotFields) {
    if (-not $decisionSnapshot.Contains($needle)) {
        throw "Generated ShadowDecisionSnapshot is missing a field required by the live-state matcher: $needle"
    }
}

$powerLifecycleField = '["skip_next_duration_tick"] = (bool?)power.SkipNextDurationTick'
$powerLifecycleOccurrences = ([regex]::Matches($decisionSnapshot, [regex]::Escape($powerLifecycleField))).Count
# The owner-specific Osty projection added a fourth explicit power list.
# Retain the strict cardinality check and separately assert its scoped serializer.
if ($powerLifecycleOccurrences -ne 4) {
    throw "Generated ShadowDecisionSnapshot must serialize the optional lifecycle field for player, enemy, ally and local Osty powers; found $powerLifecycleOccurrences occurrences."
}
$ostyStart = $decisionSnapshot.IndexOf('private static JsonObject OstyState(')
$ostyEnd = $decisionSnapshot.IndexOf('private static JsonObject CaptureOrbQueue(')
if ($ostyStart -lt 0 -or $ostyEnd -le $ostyStart -or
    -not $decisionSnapshot.Contains('state["player"]!["osty"] = OstyState(player.Osty)')) {
    throw "Generated ShadowDecisionSnapshot lost the owner-specific Osty serializer."
}
$ostySection = $decisionSnapshot.Substring($ostyStart, $ostyEnd - $ostyStart)
if (([regex]::Matches($ostySection, [regex]::Escape($powerLifecycleField))).Count -ne 1) {
    throw "The local Osty power projection must retain exactly one lifecycle-field serializer."
}

$matcherPath = Join-Path $hostRoot "SpireHost.Search\ShadowLiveStateMatcher.cs"
$matcher = Get-Content -Raw -Path $matcherPath
foreach ($needle in @(
    'CheckBool(item, "skip_next_duration_tick"',
    'CheckInt(item, "enchantment_status"',
    'CheckInt(item, "current_cost"',
    'Math.Max(0, (int)card.EnergyCost.GetWithModifiers(CostModifiers.Local))',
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

# Exercise the pretrained-policy host path against its exact upstream source tag.
$v22WorkRoot = Join-Path $workRoot "v2.2"
$v22DownloadRoot = Join-Path $v22WorkRoot "download"
$v22ExtractRoot = Join-Path $v22DownloadRoot "source"
$v22HostRoot = Join-Path $v22WorkRoot "host"
$v22Archive = Join-Path $v22DownloadRoot "spirenet-v2.2.zip"
New-Item -ItemType Directory -Force -Path $v22DownloadRoot | Out-Null
Write-Host "Downloading pinned SpireNet v2.2 source for pretrained-policy host compatibility check."
Invoke-WebRequest -Uri "https://github.com/YuuLuo/spirenet/archive/refs/tags/v2.2.zip" -OutFile $v22Archive
New-Item -ItemType Directory -Force -Path $v22ExtractRoot | Out-Null
& tar.exe -xf $v22Archive -C $v22ExtractRoot
if ($LASTEXITCODE -ne 0) { throw "Could not extract pinned SpireNet v2.2 source archive." }

$v22SourceRoot = Get-ChildItem -Path $v22ExtractRoot -Directory | Select-Object -First 1
if (-not $v22SourceRoot) { throw "SpireNet v2.2 archive did not contain a source directory." }
$v22SourceHost = Join-Path $v22SourceRoot.FullName "host"
foreach ($relative in @(
    "SpireHost\SpireHost.csproj",
    "SpireHost.Driver\HostSession.cs",
    "SpireHost.Driver\HookCache.Previews.cs",
    "SpireHost.Search\ShadowServe.cs",
    "SpireHost.Obs\Encoding\ObsEncoder.Combat.cs",
    "SpireHost.Core\Boot\VeteranProfile.cs",
    "SpireHost.Core\Boot\Bootstraps.cs",
    "SpireHost.Replay\McrReplayer.cs"
)) {
    if (-not (Test-Path (Join-Path $v22SourceHost $relative))) {
        throw "Pinned SpireNet v2.2 source is missing $relative."
    }
}
Copy-Item -Recurse -Force $v22SourceHost $v22HostRoot

# Sync the same verified beta-compatible shared encoder/driver sources used by
# the production setup path before applying Reliquary's standalone-host adapters.
$advisorCommit = "e4e55d5c72b6e3ef425ffd2249d6d971ad799e6a"
$advisorWork = Join-Path $v22DownloadRoot "spire-advisor-v1.9.0"
$advisorArchive = Join-Path $v22DownloadRoot "spire-advisor-v1.9.0.zip"
New-Item -ItemType Directory -Force -Path $advisorWork | Out-Null
Invoke-WebRequest -Uri ("https://github.com/YuuLuo/spire-advisor/archive/" + $advisorCommit + ".zip") -OutFile $advisorArchive
& tar.exe -xf $advisorArchive -C $advisorWork
if ($LASTEXITCODE -ne 0) { throw "Could not extract pinned SpireAdvisor v1.9.0 source archive." }
$advisorSource = Get-ChildItem -Path $advisorWork -Directory | Select-Object -First 1
if (-not $advisorSource) { throw "SpireAdvisor archive did not contain its pinned source directory." }
$advisorHostSrc = Join-Path $advisorSource.FullName "mod\HostSrc"
$syncHostSrc = Join-Path $repoRoot "scripts\sync-spireadvisor-hostsrc-v19.ps1"
$syncResult = & $syncHostSrc -HostRoot $v22HostRoot -AdvisorHostSrc $advisorHostSrc
if ($LASTEXITCODE -ne 0 -or ($syncResult -join "`n") -notmatch "SPIREADVISOR_HOSTSRC_SYNCED:37") { throw "SpireAdvisor v1.9.0 HostSrc synchronization self-check failed: $syncResult" }

$v22CompatPatch = Join-Path $repoRoot "scripts\patch-spirenet-v115-compat-v22.ps1"
& $v22CompatPatch -HostRoot $v22HostRoot
if ($LASTEXITCODE -ne 0) { throw "SpireNet v2.2 STS2 v0.115.0 compatibility patch failed." }

$v22Calc = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Obs\Encoding\ObsEncoder.Calc.cs")
foreach ($needle in @(
    'CreatureCmd.GetDamageResultsPreview(_run, _cs, target, num, ValueProp.Move, player.Creature, shivCard, DamagePreviewTiming.Immediate);',
    'CreatureCmd.GetDamageResultsPreview(_run, _cs, enemy, num, props, player.Creature, card, DamagePreviewTiming.Immediate);'
)) {
    if (-not $v22Calc.Contains($needle)) { throw "SpireNet v2.2 OBS calculations are missing timing compatibility: $needle" }
}
if ($v22Calc.Contains('MelodyCmd.PlayedChoThisTurn') -or $v22Calc.Contains('MelodyCmd.PlayedKiThisTurn') -or
    -not $v22Calc.Contains('MelodyCmd.HasChoMelody(player) || MelodyCmd.HasKiMelody(player)')) {
    throw "SpireNet v2.2 OBS calculations do not preserve SpireAdvisor v1.9.0 Fool melody hit-count semantics."
}
$v22Public = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Obs\Encoding\ObsEncoder.PublicV2.cs")
if (-not $v22Public.Contains('ConductorsBaton cb => _inCombat && cb.Owner != null && !cb._triggeredCompletions.Contains(MegaCrit.Sts2.Core.Commands.MelodyCmd.Walk(cb.Owner, null).Resets)') -or
    $v22Public.Contains('ReadConductorsBatonTriggered') -or
    $v22Public.Contains('FindConductorsBatonStateMember')) {
    throw "SpireNet v2.2 OBS public inputs do not match SpireAdvisor v1.9.0 ConductorsBaton state handling."
}
$v22PublicTests = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Obs\Tests\PublicInputsV2Tests.cs")
if (-not $v22PublicTests.Contains('baton._triggeredCompletions.Add(MegaCrit.Sts2.Core.Commands.MelodyCmd.Walk(ctx.LocalPlayer, null).Resets)') -or
    -not $v22PublicTests.Contains('EpisodeResult relicRun = ScenarioRunner.Run(session, "relics-6-combat"') -or
    -not $v22PublicTests.Contains('abort={relicRun.Abort?.Message}') -or
    $v22PublicTests.Contains('OfType<ConductorsBaton>().First()._triggeredThisTurn')) {
    throw "SpireNet v2.2 OBS tests do not use the v0.115.0 ConductorsBaton reset fixture."
}
$v22Runtime = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Obs\ObsRuntime.cs")
if (-not $v22Runtime.Contains('l.Vocab.Hash == -2099757099 && l.CatalogHash == -1799481386') -or
    -not $v22Runtime.Contains('!checkpointCompatibility && !string.IsNullOrEmpty(l.Vocab.Sts2Sha256)') -or
    -not $v22Runtime.Contains('!checkpointCompatibility)')) {
    throw "SpireNet v2.2 does not enforce the exact v0.115.0 checkpoint vocabulary compatibility profile."
}
$v22Audit = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Obs\Tests\EncoderAudit.cs")
if (-not $v22Audit.Contains('("PlayerOdds", new[] { "EncodeCalc6r6Run" }),') -or
    $v22Audit.Contains('("PlayerOdds", null),')) {
    throw "SpireNet v2.2 audit must allow PlayerOdds only in the public CALC6R6 reward-odds encoder."
}
$v22Calc6r6 = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Obs\Encoding\ObsEncoder.Calc6r6.cs")
if (-not $v22Calc6r6.Contains('player.PlayerOdds.PotionReward.CurrentValue') -or
    -not $v22Calc6r6.Contains('bool cardRarityMasked = HasUnopenedCardRewardForSeat(seat)') -or
    -not $v22Calc6r6.Contains('player.PlayerOdds.CardRarity.CurrentValue')) {
    throw "SpireAdvisor CALC6R6 reward odds encoder no longer matches the audited public/masked access contract."
}
$v22VocabTests = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Obs\Tests\SelfTest.cs")
if (-not $v22VocabTests.Contains('checkpoint_vocab_compatibility = checkpointCompatibility') -or
    -not $v22VocabTests.Contains('l.MissingNames == 0 || checkpointCompatibility') -or
    -not $v22VocabTests.Contains('var_name/TunePower') -or
    -not $v22VocabTests.Contains('unexpectedUnknownNames.Count == 0')) {
    throw "SpireNet v2.2 vocabulary self-test does not recognize the pinned checkpoint profile and its single beta-only unknown."
}
$v22FoolTests = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Obs\Tests\FoolCalcTests.cs")
if (-not $v22FoolTests.Contains('vars[0] == "Damage=14"') -or
    -not $v22FoolTests.Contains('SetCurrentHpInternal(28)') -or
    -not $v22FoolTests.Contains('TWIN_SHOT (14x2): expected FOE.DMG_REACHABLE=28') -or
    -not $v22FoolTests.Contains('TWIN_SHOT+ (17x2): expected FOE.DMG_REACHABLE=34') -or
    -not $v22FoolTests.Contains('twinshot-dmg20')) {
    throw "SpireNet v2.2 Fool regression tests do not use the official v0.115.0 Twin Shot values."
}

$v22DamagePreviews = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Driver\HookCache.Previews.cs")
if (-not $v22DamagePreviews.Contains('CreatureCmd.GetDamageResultsPreview(runState, combatState, target, damage, props, dealer, cardSource, DamagePreviewTiming.Immediate);')) {
    throw "SpireNet v2.2 damage preview does not pass the v0.115.0 timing argument."
}
if (-not $v22DamagePreviews.Contains('ValueProp.IsAoe') -or
    -not $v22DamagePreviews.Contains('effectiveTarget != null') -or
    -not $v22DamagePreviews.Contains('PreviewDamageResultSum(card.Owner.RunState, card.CombatState, effectiveTarget')) {
    throw "SpireNet v2.2 damage preview does not preserve v0.115.0 AoE target semantics."
}

$v22Assembly = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Core\Boot\GameAssemblies.cs")
if (-not $v22Assembly.Contains('PinnedSts2Sha256 = "395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0"') -or
    -not $v22Assembly.Contains('PinnedVersion = "v0.115.0"') -or
    -not $v22Assembly.Contains('PinnedCommit = "5b7e59a8"')) {
    throw "SpireNet v2.2 GameAssemblies does not pin the expected STS2 v0.115.0 binary."
}
$v22Melody = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Obs\Encoding\ObsEncoder.Combat.cs")
if ($v22Melody.Contains("MelodyCmd.PlayedThisTurn") -or
    -not $v22Melody.Contains("MelodyCmd.Walk(p, null).Held")) {
    throw "SpireNet v2.2 still uses the removed v0.115.0 MelodyCmd API."
}
$v22Profile = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Core\Boot\VeteranProfile.cs")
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
    if (-not $v22Profile.Contains($needle)) {
        throw "SpireNet v2.2 VeteranProfile is missing the v0.115.0 mode-stat adapter: $needle"
    }
}
if ($v22Profile.Contains('cs.TotalWins') -or
    $v22Profile.Contains('cs.TotalLosses') -or
    $v22Profile.Contains('p.NumberOfRuns')) {
    throw "SpireNet v2.2 VeteranProfile still compiles against removed flat statistics members."
}
$v22Bootstraps = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Core\Boot\Bootstraps.cs")
if (-not $v22Bootstraps.Contains('ExpectedBundleSha256 = "__BUNDLE_SHA256__";') -or
    -not $v22Bootstraps.Contains('ExpectedBundleSha256NoTrailingLf = "__BUNDLE_SHA256_NO_LF__";') -or
    -not $v22Bootstraps.Contains('GetProperty("version").GetString() != "v0.115.0"')) {
    throw "SpireNet v2.2 localization bootstrap is not parameterized for the local v0.115.0 game bundle."
}
$v22Ledger = Get-Content -Raw -Path (Join-Path $v22HostRoot "FIDELITY.md")
if (-not $v22Ledger.Contains("LocManager.Instance is populated from the selected game's locally extracted English bundle")) {
    throw "SpireNet v2.2 fidelity ledger was not updated for local v0.115.0 localization."
}
$v22Replayer = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Replay\McrReplayer.cs")
if (-not $v22Replayer.Contains('r.version != "v0.115.0" || r.gitCommit != "5b7e59a8"') -or
    -not $v22Replayer.Contains('host is v0.115.0/5b7e59a8')) {
    throw "SpireNet v2.2 replay preflight is not pinned to STS2 v0.115.0."
}

$v22ReplayPatch = Join-Path $repoRoot "scripts\patch-spirenet-shadow-replay-v22.ps1"
& $v22ReplayPatch -HostRoot $v22HostRoot -PatchRoot $patchRoot -GameVersion "v0.115.0" -GameCommit "5b7e59a8"
if ($LASTEXITCODE -ne 0) { throw "SpireNet v2.2 exact replay and policy-history patch failed." }

$v22Bootstrap = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Driver\ShadowReplayBootstrap.cs")
if (-not $v22Bootstrap.Contains('using System.Linq;') -or
    -not $v22Bootstrap.Contains('header.RewardIds.Select(id => checked((int)id)).ToList()')) {
    throw "SpireNet v2.2 replay bootstrap does not adapt reward IDs to the v0.115.0 List<int> API."
}
$v22Session = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Driver\HostSession.cs")
if (-not $v22Session.Contains('Registry.SetLifecycle(new ShadowReplayBootstrapLifecycle());')) {
    throw "SpireNet v2.2 HostSession is missing the typed MCR replay lifecycle."
}
$v22Shadow = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Search\ShadowServe.cs")
foreach ($needle in @(
    'using MegaCrit.Sts2.Core.Multiplayer.Serialization;',
    'bool exactReplay = ReadBool(req, "exact_replay", false);',
    'mode is not ("fight" or "verify_only" or "decision")',
    'ShadowReplayMapping.NextRelevantEvent',
    'ShadowLiveStateMatcher.Compare',
    'ShadowDecisionSnapshot.Capture',
    '["policy_history"] = driver.PolicyHistory',
    'decision.Actions[chosen].Verb != Verb.EndTurn',
    'if (Decide(decision) != chosen)',
    'if (_forcedEnd) return replayAction.Value;',
    'Status = "turn_transition";',
    '["decision_snapshot"] = driver.DecisionSnapshot',
    'or "decision";'
)) {
    if (-not $v22Shadow.Contains($needle)) {
        throw "SpireNet v2.2 ShadowServe is missing typed policy replay integration: $needle"
    }
}
foreach ($relative in @(
    "SpireHost.Driver\ShadowReplayBootstrap.cs",
    "SpireHost.Search\ShadowReplayMapping.cs",
    "SpireHost.Search\ShadowLiveStateMatcher.cs",
    "SpireHost.Search\ShadowDecisionSnapshot.cs"
)) {
    if (-not (Test-Path (Join-Path $v22HostRoot $relative))) {
        throw "Patched SpireNet v2.2 host is missing $relative."
    }
}

Write-Host "OK: SpireNet v2.2 compatibility and exact policy-history patches passed against STS2 v0.115.0 source."

Write-Host "OK: SpireNet v1.1 legacy and v2.2 pretrained-policy source adapters passed for STS2 public v0.111.1 and public-beta v0.115.0."


# Multiplayer prefix uses the pinned game's full MCR replay, not solo policy.
$v22PrefixReplay = Get-Content -Raw -Path (Join-Path $v22HostRoot "SpireHost.Replay\McrReplayer.cs")
foreach ($needle in @('RunPrefix(McrFile file','_prefixLocalId ?? runState.Players[0].NetId',
    'saveProperty.SetValue(rm, false)', '_prefixChecksums.TryGetValue(d.id, out uint digest)',
    '_r.ChecksumsGenerated != _prefixChecksums!.Count', 'ReadyForPlayerAction(local)',
    'public void SettlePrefixBranch()', 'prefix_verified')) {
    if (-not $v22PrefixReplay.Contains($needle)) { throw "Missing exact multiplayer MCR prefix: $needle" }
}
if (-not $v22Shadow.Contains('if (op == "mp_prefix")')) { throw "Missing private multiplayer prefix wire operation." }
foreach ($name in @("MultiplayerPrefixInput.cs","MultiplayerPrefixAdvisor.cs")) {
    if (-not (Test-Path (Join-Path $v22HostRoot ("SpireHost.Search\" + $name)))) {
        throw "Missing multiplayer prefix source: $name"
    }
}
