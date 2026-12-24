[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$archiveUrl = [string]$env:STS2_BETA_ARCHIVE_URL
$archiveSha256 = ([string]$env:STS2_BETA_ARCHIVE_SHA256).Trim().ToLowerInvariant()
if ([string]::IsNullOrWhiteSpace($archiveUrl) -or [string]::IsNullOrWhiteSpace($archiveSha256)) {
    Write-Output "SKIP: full SpireNet install test requires STS2_BETA_ARCHIVE_URL and STS2_BETA_ARCHIVE_SHA256 repository secrets."
    exit 0
}
if ($archiveSha256 -notmatch '^[0-9a-f]{64}$') {
    throw "STS2_BETA_ARCHIVE_SHA256 must be a 64-character SHA-256 hex digest."
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$tempRoot = Join-Path $env:RUNNER_TEMP "reliquary-spirenet-full-install"
if (Test-Path $tempRoot) { Remove-Item -LiteralPath $tempRoot -Recurse -Force }
New-Item -ItemType Directory -Force -Path $tempRoot | Out-Null
$archive = Join-Path $tempRoot "sts2-beta.zip"
$extract = Join-Path $tempRoot "game-extract"
New-Item -ItemType Directory -Force -Path $extract | Out-Null

$headers = @{}
if (-not [string]::IsNullOrWhiteSpace($env:STS2_BETA_ARCHIVE_TOKEN)) {
    $headers.Authorization = "Bearer $env:STS2_BETA_ARCHIVE_TOKEN"
}
Write-Output "Downloading private STS2 beta fixture for the full Reliquary SpireNet install test."
Invoke-WebRequest -Uri $archiveUrl -Headers $headers -OutFile $archive -UseBasicParsing
$actualSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
if ($actualSha256 -ne $archiveSha256) {
    throw "STS2 beta archive SHA-256 mismatch. Expected $archiveSha256, found $actualSha256."
}
Expand-Archive -LiteralPath $archive -DestinationPath $extract -Force

$gameCandidates = @(Get-ChildItem -LiteralPath $extract -Filter "release_info.json" -File -Recurse)
$gameDir = $null
foreach ($candidate in $gameCandidates) {
    try {
        $info = Get-Content -Raw -LiteralPath $candidate.FullName | ConvertFrom-Json
        if ($info.version -eq "v0.115.0" -and $info.commit -eq "5b7e59a8") {
            $dataDirs = @(Get-ChildItem -LiteralPath $candidate.DirectoryName -Directory | Where-Object { $_.Name -like "data_sts2_*" })
            if ($dataDirs.Count -eq 1 -and
                (Test-Path (Join-Path $dataDirs[0].FullName "sts2.dll")) -and
                (Test-Path (Join-Path $candidate.DirectoryName "SlayTheSpire2.pck"))) {
                $gameDir = $candidate.DirectoryName
                break
            }
        }
    } catch { }
}
if (-not $gameDir) {
    throw "The verified archive does not contain a complete STS2 v0.115.0/5b7e59a8 game directory with release_info.json and data_sts2_*/sts2.dll."
}

$outputDir = Join-Path $tempRoot "installed-host"
$workDir = Join-Path $tempRoot "work"
$toolDir = Join-Path $tempRoot "tools"
$policyDir = Join-Path $tempRoot "policy"
$setupScript = Join-Path $repoRoot "scripts\setup-spirenet.ps1"
$arguments = @(
    "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $setupScript,
    "-GameDir", $gameDir,
    "-OutputDir", $outputDir,
    "-WorkDir", $workDir,
    "-ToolDir", $toolDir,
    "-SetupRoot", $repoRoot,
    "-PolicyDir", $policyDir
)
$setupOutput = & powershell.exe @arguments 2>&1
$setupExit = $LASTEXITCODE
$setupText = $setupOutput | Out-String
$setupText | Set-Content -LiteralPath (Join-Path $tempRoot "setup.log") -Encoding utf8
Write-Output $setupText
if ($setupExit -ne 0) {
    throw "Reliquary SpireNet installation failed with exit code $setupExit. Full log: $(Join-Path $tempRoot 'setup.log')"
}
if (-not $setupText.Contains("PROGRESS:100:SpireNet host is installed and verified")) {
    throw "Reliquary setup returned success without reporting verified host installation."
}

$required = @(
    (Join-Path $outputDir "SpireHost.exe"),
    (Join-Path $outputDir "dist.json"),
    (Join-Path $outputDir "vocab\vocab.json"),
    (Join-Path $outputDir "vocab\catalog.json"),
    (Join-Path $outputDir "vocab\removal-ratings.json"),
    (Join-Path $tempRoot "reliquary-profile.json"),
    (Join-Path $policyDir "server\start_server.ps1"),
    (Join-Path $policyDir "server\advisor_server.py"),
    (Join-Path $policyDir "server\requirements.txt"),
    (Join-Path $workDir "spirenet-v2.2\host\out\obs-selftest.json")
)
foreach ($path in $required) {
    if (-not (Test-Path -LiteralPath $path)) { throw "Full SpireNet install test is missing required output: $path" }
}
$profile = Get-Content -Raw -LiteralPath (Join-Path $tempRoot "reliquary-profile.json") | ConvertFrom-Json
if ($profile.gameVersion -ne "v0.115.0" -or $profile.gameCommit -ne "5b7e59a8") {
    throw "Installed Reliquary profile does not identify the expected STS2 beta build."
}
$runtimeCatalog = Get-Content -Raw -LiteralPath (Join-Path $outputDir "vocab\catalog.json") | ConvertFrom-Json
$policyCatalog = Get-Content -Raw -LiteralPath (Join-Path $policyDir "vocab\catalog.json") | ConvertFrom-Json
$policyRemovalRatings = Get-Content -Raw -LiteralPath (Join-Path $policyDir "vocab\removal-ratings.json") | ConvertFrom-Json
if ($runtimeCatalog.vocab_hash -ne -2099757099 -or
    $policyCatalog.vocab_hash -ne $runtimeCatalog.vocab_hash -or
    $policyRemovalRatings.vocab_hash -ne $policyCatalog.vocab_hash) {
    throw "Installed SpireAdvisor policy vocabulary/removal-ratings sidecar does not match the host catalog."
}
$obs = Get-Content -Raw -LiteralPath (Join-Path $workDir "spirenet-v2.2\host\out\obs-selftest.json") | ConvertFrom-Json
$failed = @($obs.cases | Where-Object { -not $_.Ok })
if (-not $obs.ok -or $failed.Count -gt 0) {
    $names = ($failed | ForEach-Object { $_.Name }) -join ", "
    throw "Observation self-tests did not pass. Failed cases: $names"
}
$verifyOutput = & (Join-Path $outputDir "SpireHost.exe") --verify-dist --game-dir $profile.hostGameDir 2>&1
if ($LASTEXITCODE -ne 0) { throw "Installed host distribution verification failed: $($verifyOutput | Out-String)" }

Write-Output "PASS: Reliquary installed the SpireNet v2.2 host and SpireAdvisor v1.9.0 server for STS2 v0.115.0; host dist verification and observation self-tests passed."
