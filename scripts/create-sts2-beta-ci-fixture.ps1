[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$GameDir,
    [Parameter(Mandatory = $true)]
    [string]$OutputZip
)

$ErrorActionPreference = "Stop"
$gameRoot = (Resolve-Path -LiteralPath $GameDir).Path
$releasePath = Join-Path $gameRoot "release_info.json"
$pckPath = Join-Path $gameRoot "SlayTheSpire2.pck"
if (-not (Test-Path -LiteralPath $releasePath) -or -not (Test-Path -LiteralPath $pckPath)) {
    throw "GameDir must contain release_info.json and SlayTheSpire2.pck."
}
$release = Get-Content -Raw -LiteralPath $releasePath | ConvertFrom-Json
if ($release.version -ne "v0.115.0" -or $release.commit -ne "5b7e59a8") {
    throw "Expected STS2 v0.115.0/5b7e59a8, found $($release.version)/$($release.commit)."
}
$dataDirs = @(Get-ChildItem -LiteralPath $gameRoot -Directory | Where-Object { $_.Name -like "data_sts2_*" })
if ($dataDirs.Count -ne 1) { throw "Expected exactly one data_sts2_* directory." }
$dataDir = $dataDirs[0].FullName
$sts2Dll = Join-Path $dataDir "sts2.dll"
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $sts2Dll).Hash.ToLowerInvariant() -ne "395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0") {
    throw "The selected sts2.dll does not match the verified v0.115.0 beta build."
}

# Only package the game files used by prepare_game_dir.py. No executable,
# textures, audio, user data, save files, or unrelated game assets are included.
$assemblies = @(
    "0Harmony.dll",
    "GodotSharp.dll",
    "JetBrains.Annotations.dll",
    "MonoMod.Backports.dll",
    "MonoMod.ILHelpers.dll",
    "Sentry.Godot.dll",
    "Sentry.dll",
    "SharpGen.Runtime.COM.dll",
    "SharpGen.Runtime.dll",
    "SmartFormat.ZString.dll",
    "SmartFormat.dll",
    "Steamworks.NET.dll",
    "System.IO.Hashing.dll",
    "Vortice.DXGI.dll",
    "Vortice.DirectX.dll",
    "Vortice.Mathematics.dll",
    "sts2.dll"
)
$stage = Join-Path ([IO.Path]::GetTempPath()) ("reliquary-sts2-ci-fixture-" + [Guid]::NewGuid().ToString("N"))
try {
    $stageData = Join-Path $stage $dataDirs[0].Name
    New-Item -ItemType Directory -Force -Path $stageData | Out-Null
    Copy-Item -LiteralPath $releasePath -Destination (Join-Path $stage "release_info.json")
    Copy-Item -LiteralPath $pckPath -Destination (Join-Path $stage "SlayTheSpire2.pck")
    foreach ($name in $assemblies) {
        $source = Join-Path $dataDir $name
        if (-not (Test-Path -LiteralPath $source)) { throw "Required game assembly is missing: $source" }
        Copy-Item -LiteralPath $source -Destination (Join-Path $stageData $name)
    }

    $destination = [IO.Path]::GetFullPath($OutputZip)
    $parent = Split-Path -Parent $destination
    if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $destination -Force }
    Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $destination -CompressionLevel Optimal
    $info = Get-Item -LiteralPath $destination
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $destination).Hash.ToLowerInvariant()
    Write-Output "Archive: $destination"
    Write-Output "SizeBytes: $($info.Length)"
    Write-Output "SHA256: $hash"
} finally {
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
