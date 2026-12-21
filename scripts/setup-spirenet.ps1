[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$GameDir,
    [Parameter(Mandatory = $true)]
    [string]$OutputDir,
    [Parameter(Mandatory = $true)]
    [string]$WorkDir,
    [Parameter(Mandatory = $true)]
    [string]$ToolDir,
    [Parameter(Mandatory = $true)]
    [string]$SetupRoot
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-ProgressLine([string]$Message) {
    Write-Output ("PROGRESS:" + $Message)
}

New-Item -ItemType Directory -Force -Path $ToolDir, $WorkDir, (Split-Path -Parent $OutputDir) | Out-Null
$dotnetRoot = Join-Path $ToolDir 'dotnet'
$dotnetExe = Join-Path $dotnetRoot 'dotnet.exe'

Write-ProgressLine 'Checking the local .NET build tools'
$hasSdk9 = $false
if (Test-Path -LiteralPath $dotnetExe) {
    $installed = & $dotnetExe --list-sdks 2>&1
    $hasSdk9 = ($LASTEXITCODE -eq 0) -and (($installed | Out-String) -match '(^|\r?\n)9\.')
}
if (-not $hasSdk9) {
    $systemDotnet = Get-Command dotnet -ErrorAction SilentlyContinue
    if ($systemDotnet) {
        $installed = & $systemDotnet.Source --list-sdks 2>&1
        $hasSdk9 = ($LASTEXITCODE -eq 0) -and (($installed | Out-String) -match '(^|\r?\n)9\.')
        if ($hasSdk9) {
            $dotnetExe = $systemDotnet.Source
            $dotnetRoot = Split-Path -Parent $dotnetExe
        }
    }
}
if (-not $hasSdk9) {
    Write-ProgressLine 'Downloading the .NET 9 SDK into Reliquary user data'
    $installer = Join-Path $ToolDir 'dotnet-install.ps1'
    Invoke-WebRequest -Uri 'https://dot.net/v1/dotnet-install.ps1' -OutFile $installer -UseBasicParsing
    & $installer -Channel '9.0' -InstallDir $dotnetRoot -NoPath
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $dotnetExe)) {
        throw '.NET 9 SDK installation did not complete successfully.'
    }
}
$env:DOTNET_ROOT = $dotnetRoot
$env:PATH = $dotnetRoot + [IO.Path]::PathSeparator + $env:PATH
$dotnetVersion = & $dotnetExe --version 2>&1
if ($LASTEXITCODE -ne 0 -or $dotnetVersion -notmatch '^9\.') {
    throw 'The SpireNet host requires the .NET 9 SDK. Found: ' + ($dotnetVersion | Out-String).Trim()
}

Write-ProgressLine 'Checking the Python standard-library helper'
$pythonExe = $null
$systemPython = Get-Command python -ErrorAction SilentlyContinue
if ($systemPython) {
    $candidateVersion = & $systemPython.Source --version 2>&1
    if ($LASTEXITCODE -eq 0 -and $candidateVersion -match 'Python 3\.(1[0-9]|[2-9][0-9])') {
        $pythonExe = $systemPython.Source
    }
}
if (-not $pythonExe) {
    $pythonRoot = Join-Path $ToolDir 'python-3.13.17'
    $embeddedExe = Join-Path $pythonRoot 'python.exe'
    if (-not (Test-Path -LiteralPath $embeddedExe)) {
        Write-ProgressLine 'Downloading the isolated Python 3.13 runtime'
        $archive = Join-Path $ToolDir 'python-3.13.17-embeddable-amd64.zip'
        Invoke-WebRequest -Uri 'https://www.python.org/ftp/python/3.13.17/python-3.13.17-embeddable-amd64.zip' -OutFile $archive -UseBasicParsing
        $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
        $expectedHash = '0ba1ee4bfcbdc3a559d27e2e9ce76d04a7839947a23f46375872c755c0d463b8'
        if ($actualHash -ne $expectedHash) {
            Remove-Item -LiteralPath $archive -Force -ErrorAction SilentlyContinue
            throw 'Python download SHA-256 did not match the official Python 3.13.17 embeddable package.'
        }
        New-Item -ItemType Directory -Force -Path $pythonRoot | Out-Null
        Expand-Archive -LiteralPath $archive -DestinationPath $pythonRoot -Force
    }
    $pth = Join-Path $pythonRoot 'python313._pth'
    if (-not (Test-Path -LiteralPath $pth)) {
        throw 'The isolated Python runtime is missing python313._pth.'
    }
    @('python313.zip', '.', 'import site') | Set-Content -LiteralPath $pth -Encoding ascii
    $pythonExe = $embeddedExe
}
$pythonVersion = & $pythonExe --version 2>&1
if ($LASTEXITCODE -ne 0 -or $pythonVersion -notmatch '^Python 3\.') {
    throw 'The bundled Python helper could not start: ' + ($pythonVersion | Out-String).Trim()
}

$builder = Join-Path $SetupRoot 'scripts\build-headless-host.ps1'
if (-not (Test-Path -LiteralPath $builder)) {
    throw 'The embedded SpireNet build script is missing from this Reliquary installation.'
}
Write-ProgressLine 'Preparing the game-specific SpireNet host'
$builderArgs = @{
    GameDir = $GameDir
    OutputDir = $OutputDir
    WorkDir = $WorkDir
    PythonExe = $pythonExe
    DotnetExe = $dotnetExe
}
& $builder @builderArgs
if ($LASTEXITCODE -ne 0) {
    throw 'SpireNet host build failed with exit code ' + $LASTEXITCODE
}
Write-ProgressLine 'SpireNet host is installed and verified'
