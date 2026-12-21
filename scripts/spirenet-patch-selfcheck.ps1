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
$patcher = Join-Path $repoRoot "scripts\patch-spirenet-shadow-replay.ps1"
$patchRoot = Join-Path $repoRoot "headless\spirenet-patches"
& $patcher -HostRoot $hostRoot -PatchRoot $patchRoot
if ($LASTEXITCODE -ne 0) { throw "SpireNet replay patcher failed." }

$hostSessionPath = Join-Path $hostRoot "SpireHost.Driver\HostSession.cs"
$shadowServePath = Join-Path $hostRoot "SpireHost.Search\ShadowServe.cs"
$session = Get-Content -Raw -Path $hostSessionPath
$shadow = Get-Content -Raw -Path $shadowServePath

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
    'ShadowReplayMapping.NextRelevantEvent',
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

$decisionSnapshotPath = Join-Path $hostRoot "SpireHost.Search\ShadowDecisionSnapshot.cs"
$decisionSnapshot = Get-Content -Raw -Path $decisionSnapshotPath
$requiredSnapshotFields = @(
    '["skip_next_duration_tick"] = power.SkipNextDurationTick',
    '["enchantment_status"] = card.Enchantment == null ? 0 : (int)card.Enchantment.Status',
    '["default_cost"] = card.EnergyCost.Canonical',
    '["current_cost"] = (int)card.EnergyCost.GetWithModifiers(CostModifiers.None)',
    '["next_move_id"] = enemy.Monster?.NextMove?.StateId'
)
foreach ($needle in $requiredSnapshotFields) {
    if (-not $decisionSnapshot.Contains($needle)) {
        throw "Generated ShadowDecisionSnapshot is missing a field required by the live-state matcher: $needle"
    }
}

$matcherPath = Join-Path $hostRoot "SpireHost.Search\ShadowLiveStateMatcher.cs"
$matcher = Get-Content -Raw -Path $matcherPath
foreach ($needle in @(
    'CheckBool(item, "skip_next_duration_tick"',
    'CheckInt(item, "enchantment_status"',
    'CheckInt(item, "current_cost"',
    'CheckInt(item, "default_cost"'
    'enemy.Monster?.NextMove?.StateId'
)) {
    if (-not $matcher.Contains($needle)) {
        throw "Pinned ShadowLiveStateMatcher no longer checks the expected live-state field: $needle"
    }
}

Write-Host "OK: SpireNet v1.1 exact-source patch compatibility checks passed."
