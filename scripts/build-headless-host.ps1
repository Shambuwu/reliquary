[CmdletBinding()]
param(
    [string]$GameDir = $env:STS2_GAME_DIR
)

$ErrorActionPreference = "Stop"
if ([string]::IsNullOrWhiteSpace($GameDir)) {
    $defaultGameDir = "C:\Program Files (x86)\Steam\steamapps\common\Slay the Spire 2"
    if (Test-Path $defaultGameDir) { $GameDir = $defaultGameDir }
}
if ([string]::IsNullOrWhiteSpace($GameDir)) {
    throw "Set STS2_GAME_DIR or pass -GameDir with the Slay the Spire 2 installation path."
}
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$gameRoot = (Resolve-Path $GameDir).Path
$releaseInfoPath = Join-Path $gameRoot "release_info.json"
if (-not (Test-Path $releaseInfoPath)) {
    throw "release_info.json not found in $gameRoot"
}
$releaseInfo = Get-Content -Raw -Path $releaseInfoPath | ConvertFrom-Json
$expectedVersion = [string]$releaseInfo.version
$expectedCommit = [string]$releaseInfo.commit
$expectedHash = $null
$gameCompatPatchName = $null
switch ($expectedVersion) {
    "v0.111.1" {
        $expectedCommit = "cc1f9462"
        $expectedHash = "3fb1fa1bf0249087b706a5d0f062a60579e2f5b08df4ee477ddd6f2607f654d5"
        $gameCompatPatchName = "patch-spirenet-v111-compat.ps1"
    }
    "v0.115.0" {
        $expectedCommit = "5b7e59a8"
        $expectedHash = "395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0"
        $gameCompatPatchName = "patch-spirenet-v115-compat.ps1"
    }
    default {
        throw "Unsupported STS2 host profile '$expectedVersion'. Supported profiles: v0.111.1 public and v0.115.0 public-beta."
    }
}
if ($releaseInfo.commit -ne $expectedCommit) {
    throw "This bootstrap is pinned to STS2 $expectedVersion/$expectedCommit. Found $($releaseInfo.version)/$($releaseInfo.commit)."
}

$dataDirs = @(Get-ChildItem -Path $gameRoot -Directory | Where-Object { $_.Name -like "data_sts2_*" })
if ($dataDirs.Count -ne 1) {
    throw "Expected one data_sts2_* directory, found $($dataDirs.Count)."
}
$gameDataDir = $dataDirs[0].FullName
$sts2Dll = Join-Path $gameDataDir "sts2.dll"
if (-not (Test-Path $sts2Dll)) {
    throw "sts2.dll not found in $gameDataDir"
}
$actualHash = (Get-FileHash -Algorithm SHA256 -Path $sts2Dll).Hash.ToLowerInvariant()
if ($actualHash -ne $expectedHash) {
    throw "Wrong sts2.dll fingerprint. Expected $expectedHash, got $actualHash."
}

# Never let a host built for the previous Steam branch survive a failed rebuild.
# The output directory is branch-specific even though its package path is shared.
$resourceDir = Join-Path $repoRoot "resources\SpireNet"
if (Test-Path $resourceDir) { Remove-Item -Recurse -Force $resourceDir }

$dotnet = Get-Command dotnet -ErrorAction SilentlyContinue
if (-not $dotnet) { throw ".NET 9 SDK is required." }
$sdks = & dotnet --list-sdks
if ($LASTEXITCODE -ne 0 -or -not ($sdks -match "^9\.")) {
    throw ".NET 9 SDK was not found. Installed SDKs: $($sdks -join ', ')"
}
$python = Get-Command python -ErrorAction SilentlyContinue
if (-not $python) { throw "Python 3.10 or newer is required." }
$pythonVersion = & python --version 2>&1
if ($LASTEXITCODE -ne 0 -or $pythonVersion -notmatch "Python 3\.(1[0-9]|[2-9][0-9])") {
    throw "Python 3.10 or newer is required. Found: $pythonVersion"
}

$cacheRoot = Join-Path $repoRoot ".cache\headless\spirenet-v1.1"
$downloadRoot = Join-Path $cacheRoot "download"
$archivePath = Join-Path $downloadRoot "spirenet-v1.1.zip"
$extractRoot = Join-Path $downloadRoot "source"
$hostRoot = Join-Path $cacheRoot "host"
New-Item -ItemType Directory -Force -Path $downloadRoot | Out-Null
if (Test-Path $extractRoot) { Remove-Item -Recurse -Force $extractRoot }
if (Test-Path $hostRoot) { Remove-Item -Recurse -Force $hostRoot }
New-Item -ItemType Directory -Force -Path $extractRoot | Out-Null

$archiveUrl = "https://github.com/YuuLuo/spirenet/archive/refs/tags/v1.1.zip"
Write-Host "Downloading SpireNet v1.1 from $archiveUrl"
Invoke-WebRequest -Uri $archiveUrl -OutFile $archivePath
& tar.exe -xf $archivePath -C $extractRoot
if ($LASTEXITCODE -ne 0) { throw "SpireNet source archive extraction failed." }
$sourceRoot = Get-ChildItem -Path $extractRoot -Directory | Select-Object -First 1
if (-not $sourceRoot) { throw "SpireNet archive did not contain a source directory." }
$sourceHost = Join-Path $sourceRoot.FullName "host"
if (-not (Test-Path (Join-Path $sourceHost "SpireHost\SpireHost.csproj"))) {
    throw "SpireNet v1.1 host project was not found in the downloaded source."
}
Copy-Item -Recurse -Force $sourceHost $hostRoot

# Adapt the pinned v1.1 source to the exact installed game profile before
# injecting Reliquary exact-replay support. Each adapter patches exact source anchors.
$gameCompatPatch = Join-Path $repoRoot ("scripts\" + $gameCompatPatchName)
& $gameCompatPatch -HostRoot $hostRoot
if ($LASTEXITCODE -ne 0) { throw "SpireNet game API compatibility patch failed for $expectedVersion/$expectedCommit." }

# Inject the version-specific replay bootstrap and typed MCR-to-host adapter.
$patchRoot = Join-Path $repoRoot "headless\spirenet-patches"
$shadowReplayPatch = Join-Path $repoRoot "scripts\patch-spirenet-shadow-replay.ps1"
if (-not (Test-Path $shadowReplayPatch)) {
    throw "Reliquary SpireNet replay patch script is missing."
}
& $shadowReplayPatch -HostRoot $hostRoot -PatchRoot $patchRoot -GameVersion $expectedVersion -GameCommit $expectedCommit

$sourceNotes = Join-Path $sourceRoot.FullName "notes"
if (-not (Test-Path $sourceNotes)) {
    throw "SpireNet v1.1 notes directory was not found."
}
Copy-Item -Recurse -Force $sourceNotes (Join-Path $cacheRoot "notes")

$prepare = Join-Path $hostRoot "tools\prepare_game_dir.py"
& python $prepare $gameRoot
if ($LASTEXITCODE -ne 0) { throw "SpireNet game directory preparation failed." }

$publicize = Join-Path $hostRoot "make-publicized.ps1"
& $publicize
if ($LASTEXITCODE -ne 0) { throw "SpireNet publicized reference generation failed." }

$project = Join-Path $hostRoot "SpireHost\SpireHost.csproj"
& dotnet build $project --configuration Release --nodeReuse:false -p:UseSharedCompilation=false
if ($LASTEXITCODE -ne 0) { throw "SpireHost compilation failed." }

$exe = Join-Path $hostRoot "out\bin\SpireHost\release\SpireHost.exe"
$vocabExport = Join-Path $hostRoot "out\vocab-export"
$vocabFile = Join-Path $hostRoot "vocab\vocab.json"
& $exe --export-vocab $vocabExport --merge $vocabFile
if ($LASTEXITCODE -ne 0) { throw "SpireHost vocabulary export failed." }
$catalog = Join-Path $vocabExport "catalog.json"
if (-not (Test-Path $catalog)) { throw "SpireHost did not export catalog.json." }
Copy-Item -Force $catalog (Join-Path $hostRoot "vocab\catalog.json")

# Exercise the exact pinned game assembly and the generated host before packaging.
# These smoke tests run only on the developer's installation, after the strict
# release metadata and SHA-256 checks above have succeeded.
& $exe --boot
if ($LASTEXITCODE -ne 0) { throw "SpireHost boot self-test failed." }
& $exe --selftest-driver
if ($LASTEXITCODE -ne 0) { throw "SpireHost driver self-test failed." }
& $exe --shadow-selftest
if ($LASTEXITCODE -ne 0) { throw "SpireHost shadow worker self-test failed." }
& $exe obs --selftest --quick
if ($LASTEXITCODE -ne 0) { throw "SpireHost observation self-test failed." }

$makeDist = Join-Path $hostRoot "make-dist.ps1"
& $makeDist -Label "reliquary"
if ($LASTEXITCODE -ne 0) { throw "SpireHost immutable distribution build failed." }
$dist = Get-ChildItem -Path (Join-Path $hostRoot "dist") -Directory |
    Where-Object { $_.Name -like "*-reliquary" } |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1
if (-not $dist) { throw "SpireHost did not produce a reliquary dist directory." }
$distExe = Join-Path $dist.FullName "SpireHost.exe"
& $distExe --verify-dist
if ($LASTEXITCODE -ne 0) { throw "SpireHost distribution verification failed." }

# Ship only the immutable host distribution and its vocabulary with Reliquary.
# The build cache and downloaded source stay outside the packaged resources.
$resourceDir = Join-Path $repoRoot "resources\SpireNet"
if (Test-Path $resourceDir) { Remove-Item -Recurse -Force $resourceDir }
New-Item -ItemType Directory -Force -Path $resourceDir | Out-Null
Copy-Item -Recurse -Force (Join-Path $dist.FullName "*") $resourceDir
$packagedExe = Join-Path $resourceDir "SpireHost.exe"
if (-not (Test-Path $packagedExe) -or
    -not (Test-Path (Join-Path $resourceDir "vocab\vocab.json")) -or
    -not (Test-Path (Join-Path $resourceDir "dist.json"))) {
    throw "The packaged SpireNet resource is missing its executable, vocabulary or dist manifest."
}
& $packagedExe --verify-dist
if ($LASTEXITCODE -ne 0) { throw "Packaged SpireNet distribution verification failed." }

Write-Host ""
Write-Host "Headless host build complete."
Write-Host "SpireNet: YuuLuo/spirenet v1.1"
Write-Host "Game profile: $expectedVersion/$expectedCommit"
Write-Host "STS2: $expectedVersion/$expectedCommit ($actualHash)"
Write-Host "Replay preflight: patched and verified for $expectedVersion/$expectedCommit"
Write-Host "Host executable: $distExe"
Write-Host "Distribution: $($dist.FullName)"
Write-Host "Packaged host: $packagedExe"
