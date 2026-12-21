[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$GameDir,
    [string]$Label = "reliquary"
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$SpireNet = Join-Path $RepoRoot "vendor/SpireNet"
$HostDir = Join-Path $SpireNet "host"
$ExpectedUpstreamCommit = "ce90d109918d49ebfbe28785263a87fa56c891d8"
$Patch = Join-Path $RepoRoot "headless/patches/0001-mcr-preflight-v01131.patch"

function Invoke-Checked {
    param([string]$File, [string[]]$Arguments)
    & $File @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$File $($Arguments -join ' ') failed with exit code $LASTEXITCODE"
    }
}

if (-not (Test-Path (Join-Path $RepoRoot ".gitmodules"))) {
    throw "The SpireNet submodule is not configured in this checkout."
}
Invoke-Checked "git" @("-C", $RepoRoot, "submodule", "update", "--init", "--recursive")
if (-not (Test-Path (Join-Path $SpireNet "host/SpireHost/SpireHost.csproj"))) {
    throw "SpireNet submodule is not populated. Clone Reliquary with --recurse-submodules."
}

$actualCommit = (& git -C $SpireNet rev-parse HEAD).Trim()
if ($actualCommit -ne $ExpectedUpstreamCommit) {
    throw "SpireNet must be pinned at $ExpectedUpstreamCommit, found $actualCommit. Do not silently build another upstream revision."
}

# SpireNet v1.1 pins the v0.113.1 assembly, but its replay preflight still
# hard-codes v0.113.0. Apply this one-line compatibility correction once.
$mcrSource = Get-Content (Join-Path $HostDir "SpireHost.Replay/McrReplayer.cs") -Raw
if ($mcrSource -notmatch "GameAssemblies\.PinnedVersion") {
    Invoke-Checked "git" @("-C", $SpireNet, "apply", "--check", $Patch)
    Invoke-Checked "git" @("-C", $SpireNet, "apply", $Patch)
}
$mcrSource = Get-Content (Join-Path $HostDir "SpireHost.Replay/McrReplayer.cs") -Raw
if ($mcrSource -notmatch "GameAssemblies\.PinnedVersion" -or $mcrSource -notmatch "GameAssemblies\.PinnedCommit") {
    throw "The v0.113.1 replay preflight patch was not applied."
}

$resolvedGameDir = (Resolve-Path $GameDir).Path
Write-Host "Preparing SpireNet v1.1 for game directory: $resolvedGameDir"

Invoke-Checked "python" @((Join-Path $HostDir "tools/prepare_game_dir.py"), $resolvedGameDir)
Invoke-Checked "powershell" @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $HostDir "make-publicized.ps1"))
Invoke-Checked "dotnet" @("build", (Join-Path $HostDir "SpireHost/SpireHost.csproj"), "-c", "Release", "-nodeReuse:false", "-p:UseSharedCompilation=false")

$hostExe = Join-Path $HostDir "out/bin/SpireHost/release/SpireHost.exe"
if (-not (Test-Path $hostExe)) {
    throw "Build completed without producing $hostExe"
}

$exportDir = Join-Path $HostDir "out/vocab-export"
if (Test-Path $exportDir) { Remove-Item $exportDir -Recurse -Force }
Invoke-Checked $hostExe @("--export-vocab", $exportDir, "--merge", (Join-Path $HostDir "vocab/vocab.json"))
Copy-Item (Join-Path $exportDir "catalog.json") (Join-Path $HostDir "vocab/catalog.json") -Force

# Boot and run the upstream self-checks against the locally installed game build.
Invoke-Checked $hostExe @("--boot")
Invoke-Checked $hostExe @("--selftest-driver")
Invoke-Checked $hostExe @("--shadow-selftest")
Invoke-Checked $hostExe @("obs", "--selftest", "--quick")

Invoke-Checked "powershell" @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", (Join-Path $HostDir "make-dist.ps1"), "-Label", $Label)
$distExe = Get-ChildItem (Join-Path $HostDir "dist") -Directory |
    Where-Object { $_.Name -like "*-$Label" } |
    Sort-Object Name -Descending |
    Select-Object -First 1
if (-not $distExe) { throw "make-dist did not produce a *-$Label directory." }
Invoke-Checked (Join-Path $distExe.FullName "SpireHost.exe") @("--verify-dist")

Write-Host ""
Write-Host "Headless host ready:"
Write-Host "  $($distExe.FullName)\SpireHost.exe"
Write-Host "Protocol: SpireNet ShadowServe v1.1, length-prefixed JSON + OBS/action frames."
Write-Host "Game assembly: v0.113.1 (SHA-256 pinned by upstream preparation script)."
