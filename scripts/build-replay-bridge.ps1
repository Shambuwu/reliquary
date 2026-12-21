[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$GameDir,

    [string]$OutputDir = "",

    [switch]$Install
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$gameRoot = (Resolve-Path $GameDir).Path
$releaseInfoPath = Join-Path $gameRoot "release_info.json"
if (-not (Test-Path $releaseInfoPath)) {
    throw "release_info.json not found in $gameRoot"
}
$releaseInfo = Get-Content -Raw -Path $releaseInfoPath | ConvertFrom-Json
$knownBuilds = @(
    @{
        Version = "v0.113.1"
        Commit = "d09d48e5"
        Sha256 = "62ecbe91093e1fa862de4329aac865209dcb297804caf0f0520d92d8c0b4a9c3"
    }
)
$dataDirs = @(Get-ChildItem -Path $gameRoot -Directory | Where-Object { $_.Name -like "data_sts2_*" })
if ($dataDirs.Count -ne 1) {
    throw "Expected one data_sts2_* directory, found $($dataDirs.Count)."
}
$gameDataDir = $dataDirs[0].FullName
$sts2Dll = Join-Path $gameDataDir "sts2.dll"
if (-not (Test-Path $sts2Dll)) {
    throw "sts2.dll not found in $gameDataDir"
}
$assemblyHash = (Get-FileHash -Algorithm SHA256 -Path $sts2Dll).Hash.ToLowerInvariant()
$matched = @($knownBuilds | Where-Object {
    $_.Version -eq $releaseInfo.version -and
    $_.Commit -eq $releaseInfo.commit -and
    $_.Sha256 -eq $assemblyHash
})
if ($matched.Count -ne 1) {
    throw "Unsupported or unverified game build. version=$($releaseInfo.version), commit=$($releaseInfo.commit), sts2.dll sha256=$assemblyHash. The initial bridge profile is pinned to v0.113.1/d09d48e5."
}
foreach ($name in @("0Harmony.dll", "GodotSharp.dll")) {
    if (-not (Test-Path (Join-Path $gameDataDir $name))) {
        throw "$name not found beside sts2.dll."
    }
}

$dotnet = Get-Command dotnet -ErrorAction SilentlyContinue
if (-not $dotnet) {
    throw ".NET 9 SDK is required. Install it before building the replay bridge."
}
$sdks = & dotnet --list-sdks
if ($LASTEXITCODE -ne 0 -or -not ($sdks -match "^9\.")) {
    throw ".NET 9 SDK was not found. Installed SDKs: $($sdks -join ', ')"
}

if ([string]::IsNullOrWhiteSpace($OutputDir)) {
    $OutputDir = Join-Path $repoRoot "out\replay-bridge\v0.113.1"
}
$output = [System.IO.Path]::GetFullPath($OutputDir)
New-Item -ItemType Directory -Force -Path $output | Out-Null

$project = Join-Path $repoRoot "headless\replay-bridge\ReplayBridge.csproj"
& dotnet build $project --configuration Release --output $output "-p:Sts2GameDir=$gameDataDir"
if ($LASTEXITCODE -ne 0) {
    throw "Replay bridge compilation failed."
}

$manifestSource = Join-Path $repoRoot "headless\replay-bridge\manifest.json"
Copy-Item -Force $manifestSource (Join-Path $output "reliquary_replay_bridge.json")
$builtDll = Join-Path $output "reliquary_replay_bridge.dll"
if (-not (Test-Path $builtDll)) {
    throw "Build completed but did not produce reliquary_replay_bridge.dll."
}
$builtHash = (Get-FileHash -Algorithm SHA256 -Path $builtDll).Hash.ToLowerInvariant()
Write-Host "Replay bridge built successfully."
Write-Host "Game: $($releaseInfo.version) ($($releaseInfo.commit))"
Write-Host "sts2.dll: $assemblyHash"
Write-Host "Bridge: $builtDll"
Write-Host "Bridge SHA-256: $builtHash"

if ($Install) {
    $modDir = Join-Path $gameRoot "mods\reliquary_replay_bridge"
    New-Item -ItemType Directory -Force -Path $modDir | Out-Null
    Copy-Item -Force $builtDll (Join-Path $modDir "reliquary_replay_bridge.dll")
    Copy-Item -Force (Join-Path $output "reliquary_replay_bridge.json") (Join-Path $modDir "reliquary_replay_bridge.json")
    Write-Host "Installed mod into $modDir"
    Write-Host "The game must be launched with mod loading enabled. Modded saves are separate from the unmodded profile."
}
