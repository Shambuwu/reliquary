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
    [string]$SetupRoot,
    [Parameter(Mandatory = $true)]
    [string]$PolicyDir
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-ProgressLine([int]$Percent, [string]$Message) {
    $boundedPercent = [Math]::Max(0, [Math]::Min(100, $Percent))
    Write-Output ("PROGRESS:{0}:{1}" -f $boundedPercent, $Message)
}

New-Item -ItemType Directory -Force -Path $ToolDir, $WorkDir, (Split-Path -Parent $OutputDir) | Out-Null
$dotnetRoot = Join-Path $ToolDir 'dotnet'
$dotnetExe = Join-Path $dotnetRoot 'dotnet.exe'

Write-ProgressLine 3 'Checking the local .NET build tools'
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
    Write-ProgressLine 9 'Downloading the .NET 9 SDK into Reliquary user data'
    $installer = Join-Path $ToolDir 'dotnet-install.ps1'
    Invoke-WebRequest -Uri 'https://dot.net/v1/dotnet-install.ps1' -OutFile $installer -UseBasicParsing
    & $installer -Channel '9.0' -InstallDir $dotnetRoot -NoPath
    if (-not (Test-Path -LiteralPath $dotnetExe)) {
        throw '.NET 9 SDK installation did not produce dotnet.exe.'
    }
}
$env:DOTNET_ROOT = $dotnetRoot
$env:PATH = $dotnetRoot + [IO.Path]::PathSeparator + $env:PATH
# Pin SDK resolution for this install. A machine may have .NET 10/11 installed
# alongside .NET 9; dotnet --version otherwise selects the newest SDK and the
# SpireNet host build fails even though the required SDK is present.
$sdkPin = Join-Path $WorkDir 'global.json'
@{
    sdk = @{
        version = '9.0.100'
        rollForward = 'latestFeature'
        allowPrerelease = $false
    }
} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $sdkPin -Encoding utf8
Push-Location $WorkDir
try {
    $dotnetVersion = & $dotnetExe --version 2>&1
    if ($LASTEXITCODE -ne 0 -or $dotnetVersion -notmatch '^9\.') {
        throw 'The SpireNet host requires the .NET 9 SDK. Found: ' + ($dotnetVersion | Out-String).Trim()
    }

Write-ProgressLine 23 'Checking the Python standard-library helper'
$pythonExe = $null
$systemPython = Get-Command python -ErrorAction SilentlyContinue
if ($systemPython) {
    $candidateVersion = & $systemPython.Source --version 2>&1
    if ($LASTEXITCODE -eq 0 -and $candidateVersion -match 'Python 3\.(1[0-9]|[2-9][0-9])') {
        $pythonExe = $systemPython.Source
    }
}
if (-not $pythonExe) {
    $pythonRoot = Join-Path $ToolDir 'python-3.14.11'
    $embeddedExe = Join-Path $pythonRoot 'python.exe'
    if (-not (Test-Path -LiteralPath $embeddedExe)) {
        Write-ProgressLine 31 'Downloading the isolated Python 3.14 runtime'
        $archive = Join-Path $ToolDir 'python-3.14.11-embed-amd64.zip'
        Invoke-WebRequest -Uri 'https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip' -OutFile $archive -UseBasicParsing
        $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash.ToLowerInvariant()
        $expectedHash = '52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964'
        if ($actualHash -ne $expectedHash) {
            Remove-Item -LiteralPath $archive -Force -ErrorAction SilentlyContinue
            throw 'Python download SHA-256 did not match the official Python 3.14.11 embeddable package.'
        }
        New-Item -ItemType Directory -Force -Path $pythonRoot | Out-Null
        Expand-Archive -LiteralPath $archive -DestinationPath $pythonRoot -Force
    }
    $pth = Join-Path $pythonRoot 'python314._pth'
    if (-not (Test-Path -LiteralPath $pth)) {
        throw 'The isolated Python runtime is missing python314._pth.'
    }
    @('python314.zip', '.', 'import site') | Set-Content -LiteralPath $pth -Encoding ascii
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
Write-ProgressLine 40 'Preparing the game-specific SpireNet host'
$builderArgs = @{
    GameDir = $GameDir
    OutputDir = $OutputDir
    WorkDir = $WorkDir
    PolicyDir = $PolicyDir
    PythonExe = $pythonExe
    DotnetExe = $dotnetExe
}
& $builder @builderArgs
if ($LASTEXITCODE -ne 0) {
    throw 'SpireNet host build failed with exit code ' + $LASTEXITCODE
}
Write-ProgressLine 100 'SpireNet host is installed and verified'
}
finally {
    Pop-Location
}
