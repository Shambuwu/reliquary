[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$tempRoot = Join-Path $env:RUNNER_TEMP "reliquary-spirenet-bootstrap-smoke"
$gameDir = Join-Path $tempRoot "game-fixture"
$outputDir = Join-Path $tempRoot "host-output"
$workDir = Join-Path $tempRoot "work"
$toolDir = Join-Path $tempRoot "tools"
$policyDir = Join-Path $tempRoot "policy"
$logPath = Join-Path $tempRoot "setup.log"

if (Test-Path $tempRoot) {
    Remove-Item -LiteralPath $tempRoot -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $gameDir | Out-Null

# This deliberately invalid profile lets the real setup entry point run through
# .NET/Python discovery and setup handoff, then stop before any game files are
# needed. It is a bootstrap smoke test, not a game-specific host installation.
@{
    version = "v-test-bootstrap"
    commit = "bootstrap-only"
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $gameDir "release_info.json") -Encoding utf8

$setupScript = Join-Path $repoRoot "scripts\setup-spirenet.ps1"
$arguments = @(
    "-NoProfile",
    "-ExecutionPolicy", "Bypass",
    "-File", $setupScript,
    "-GameDir", $gameDir,
    "-OutputDir", $outputDir,
    "-WorkDir", $workDir,
    "-ToolDir", $toolDir,
    "-SetupRoot", $repoRoot,
    "-PolicyDir", $policyDir
)

$stdoutPath = Join-Path $tempRoot "setup.stdout.log"
$stderrPath = Join-Path $tempRoot "setup.stderr.log"
$child = Start-Process -FilePath "powershell.exe" -ArgumentList $arguments -Wait -PassThru -NoNewWindow -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath
$exitCode = $child.ExitCode
$outputText = ""
if (Test-Path -LiteralPath $stdoutPath) { $outputText += Get-Content -Raw -LiteralPath $stdoutPath }
if (Test-Path -LiteralPath $stderrPath) { $outputText += Get-Content -Raw -LiteralPath $stderrPath }
$outputText | Set-Content -LiteralPath $logPath -Encoding utf8
Write-Output $outputText

if ($exitCode -eq 0) {
    throw "Bootstrap smoke test unexpectedly accepted a deliberately unsupported game profile."
}
foreach ($needle in @(
    "PROGRESS:3:Checking the local .NET build tools",
    "PROGRESS:23:Checking the Python standard-library helper",
    "PROGRESS:40:Preparing the game-specific SpireNet host",
    "Unsupported STS2 host profile 'v-test-bootstrap'"
)) {
    if (-not $outputText.Contains($needle)) {
        throw "SpireNet bootstrap smoke test did not reach expected checkpoint '$needle'. Exit code: $exitCode. Log: $logPath"
    }
}

$dotnet = Get-Command dotnet -ErrorAction Stop
$dotnetSdks = & $dotnet.Source --list-sdks
if ($LASTEXITCODE -ne 0 -or -not ($dotnetSdks -match "(?m)^9\.")) {
    throw "SpireNet bootstrap did not leave a usable .NET 9 SDK. Installed SDKs: $($dotnetSdks -join ', ')"
}
$python = Get-Command python -ErrorAction Stop
$pythonVersion = & $python.Source --version 2>&1
if ($LASTEXITCODE -ne 0 -or $pythonVersion -notmatch "^Python 3\.") {
    throw "SpireNet bootstrap did not leave a usable Python runtime. Found: $pythonVersion"
}

Write-Output "OK: setup-spirenet.ps1 discovered .NET 9 and Python, reached the host-builder handoff, and rejected the unsupported fixture profile as expected."
