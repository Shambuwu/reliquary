[CmdletBinding()]
param(
    [string]$GameDir = $env:STS2_GAME_DIR,
    [string]$OutputDir,
    [string]$WorkDir,
    [string]$PolicyDir,
    [string]$PythonExe = "python",
    [string]$DotnetExe = "dotnet"
)

$ErrorActionPreference = "Stop"

function Write-ProgressLine([int]$Percent, [string]$Message) {
    $boundedPercent = [Math]::Max(0, [Math]::Min(100, $Percent))
    Write-Output ("PROGRESS:{0}:{1}" -f $boundedPercent, $Message)
}

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
if ([string]::IsNullOrWhiteSpace($GameDir)) {
    $defaultGameDir = "C:\Program Files (x86)\Steam\steamapps\common\Slay the Spire 2"
    if (Test-Path $defaultGameDir) { $GameDir = $defaultGameDir }
}
if ([string]::IsNullOrWhiteSpace($GameDir)) {
    throw "Select the Slay the Spire 2 installation folder in Reliquary."
}
if ([string]::IsNullOrWhiteSpace($OutputDir)) {
    $OutputDir = Join-Path $repoRoot "resources\SpireNet"
}
if ([string]::IsNullOrWhiteSpace($WorkDir)) {
    $WorkDir = Join-Path $repoRoot ".cache\headless"
}
if ([string]::IsNullOrWhiteSpace($PolicyDir)) {
    $PolicyDir = Join-Path $WorkDir "spire-advisor-policy"
}
$OutputDir = [IO.Path]::GetFullPath($OutputDir)
$WorkDir = [IO.Path]::GetFullPath($WorkDir)
$PolicyDir = [IO.Path]::GetFullPath($PolicyDir)
$gameRoot = (Resolve-Path $GameDir).Path
$releaseInfoPath = Join-Path $gameRoot "release_info.json"
if (-not (Test-Path $releaseInfoPath)) {
    throw "release_info.json not found in $gameRoot. Select the folder containing release_info.json."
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
        $sourceTag = "v1.1"
        $cacheName = "spirenet-v1.1"
        $shadowReplayPatchName = "patch-spirenet-shadow-replay.ps1"
        $hostEngine = "SpireNet v1.1"
    }
    "v0.115.0" {
        $expectedCommit = "5b7e59a8"
        $expectedHash = "395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0"
        $gameCompatPatchName = "patch-spirenet-v115-compat-v22.ps1"
        $sourceTag = "v2.2"
        $cacheName = "spirenet-v2.2"
        $shadowReplayPatchName = "patch-spirenet-shadow-replay-v22.ps1"
        $hostEngine = "SpireNet v2.2"
    }
    default {
        throw "Unsupported STS2 host profile '$expectedVersion'. Supported profiles: v0.111.1/cc1f9462 and v0.115.0/5b7e59a8."
    }
}
if ($releaseInfo.commit -ne $expectedCommit) {
    throw "Unsupported STS2 profile. Expected $expectedVersion/$expectedCommit, found $($releaseInfo.version)/$($releaseInfo.commit)."
}

$dataDirs = @(Get-ChildItem -Path $gameRoot -Directory | Where-Object { $_.Name -like "data_sts2_*" })
if ($dataDirs.Count -ne 1) {
    throw "Expected one data_sts2_* directory in $gameRoot, found $($dataDirs.Count)."
}
$gameDataDir = $dataDirs[0].FullName
$sts2Dll = Join-Path $gameDataDir "sts2.dll"
if (-not (Test-Path $sts2Dll)) {
    throw "sts2.dll not found in $gameDataDir"
}
$actualHash = (Get-FileHash -Algorithm SHA256 -Path $sts2Dll).Hash.ToLowerInvariant()
if ($actualHash -ne $expectedHash) {
    throw "This game build is not a verified SpireNet profile. Expected sts2.dll SHA-256 $expectedHash, found $actualHash."
}

$dotnetCommand = Get-Command $DotnetExe -ErrorAction SilentlyContinue
if (-not $dotnetCommand -and -not (Test-Path -LiteralPath $DotnetExe)) { throw ".NET 9 SDK executable was not found: $DotnetExe" }
$sdks = & $DotnetExe --list-sdks
if ($LASTEXITCODE -ne 0 -or -not ($sdks -match "(?m)^9\.")) {
    throw ".NET 9 SDK was not found. Installed SDKs: $($sdks -join ', ')"
}
$pythonVersion = & $PythonExe --version 2>&1
if ($LASTEXITCODE -ne 0 -or $pythonVersion -notmatch "Python 3\.") {
    throw "Python standard-library helper could not run. Found: $pythonVersion"
}

# Build artifacts are deliberately outside the installed application directory.
# The prepared game assemblies remain in WorkDir and are never copied into the app.
$cacheRoot = Join-Path $WorkDir $cacheName
$downloadRoot = Join-Path $cacheRoot "download"
$archivePath = Join-Path $downloadRoot ("spirenet-" + $sourceTag + ".zip")
$extractRoot = Join-Path $downloadRoot "source"
$hostRoot = Join-Path $cacheRoot "host"
New-Item -ItemType Directory -Force -Path $downloadRoot | Out-Null
if (Test-Path $extractRoot) { Remove-Item -Recurse -Force $extractRoot }
if (Test-Path $hostRoot) { Remove-Item -Recurse -Force $hostRoot }
New-Item -ItemType Directory -Force -Path $extractRoot | Out-Null

$archiveUrl = "https://github.com/YuuLuo/spirenet/archive/refs/tags/" + $sourceTag + ".zip"
Write-ProgressLine 45 ("Downloading the pinned SpireNet " + $sourceTag + " source")
Invoke-WebRequest -Uri $archiveUrl -OutFile $archivePath -UseBasicParsing
& tar.exe -xf $archivePath -C $extractRoot
if ($LASTEXITCODE -ne 0) { throw "SpireNet source archive extraction failed." }
$sourceRoot = Get-ChildItem -Path $extractRoot -Directory | Select-Object -First 1
if (-not $sourceRoot) { throw "SpireNet archive did not contain a source directory." }
$sourceHost = Join-Path $sourceRoot.FullName "host"
if (-not (Test-Path (Join-Path $sourceHost "SpireHost\SpireHost.csproj"))) {
    throw ("SpireNet " + $sourceTag + " host project was not found in the downloaded source.")
}
Copy-Item -Recurse -Force $sourceHost $hostRoot

$advisorSource = $null
if ($expectedVersion -eq "v0.115.0") {
    # SpireAdvisor v1.9.0 carries the beta-compatible shared encoder/driver
    # implementation. Sync only its manifest-listed HostSrc files into the
    # standalone SpireNet host; retain SpireNet replay/search/worker projects.
    $advisorCommit = "e4e55d5c72b6e3ef425ffd2249d6d971ad799e6a"
    $advisorRoot = Join-Path $downloadRoot "spire-advisor-v1.9.0"
    $advisorArchive = Join-Path $downloadRoot "spire-advisor-v1.9.0.zip"
    if (Test-Path $advisorRoot) { Remove-Item -Recurse -Force $advisorRoot }
    New-Item -ItemType Directory -Force -Path $advisorRoot | Out-Null
    $advisorUrl = "https://github.com/YuuLuo/spire-advisor/archive/" + $advisorCommit + ".zip"
    Write-ProgressLine 50 "Downloading pinned SpireAdvisor v1.9.0 beta-compatible host sources"
    Invoke-WebRequest -Uri $advisorUrl -OutFile $advisorArchive -UseBasicParsing
    & tar.exe -xf $advisorArchive -C $advisorRoot
    if ($LASTEXITCODE -ne 0) { throw "SpireAdvisor source archive extraction failed." }
    $advisorSource = Get-ChildItem -Path $advisorRoot -Directory | Select-Object -First 1
    if (-not $advisorSource) { throw "SpireAdvisor archive did not contain its pinned source directory." }
    $advisorHostSrc = Join-Path $advisorSource.FullName "mod\HostSrc"
    if (-not (Test-Path (Join-Path $advisorHostSrc "SOURCES.sha256"))) {
        throw "Pinned SpireAdvisor v1.9.0 shared HostSrc source manifest is missing."
    }
    $syncHostSrc = Join-Path $repoRoot "scripts\sync-spireadvisor-hostsrc-v19.ps1"
    & $syncHostSrc -HostRoot $hostRoot -AdvisorHostSrc $advisorHostSrc
    if ($LASTEXITCODE -ne 0) { throw "SpireAdvisor v1.9.0 shared host source synchronization failed." }
}

function Replace-ExactOnce {
    param([string]$Source, [string]$Before, [string]$After, [string]$Label)
    $newline = [string][char]10
    $crlf = [string][char]13 + $newline
    $Source = $Source.Replace($crlf, $newline)
    $Before = $Before.Replace($crlf, $newline)
    $After = $After.Replace($crlf, $newline)
    $count = ([regex]::Matches($Source, [regex]::Escape($Before))).Count
    if ($count -ne 1) { throw ($Label + ": expected one source match, found " + $count + ".") }
    return $Source.Replace($Before, $After)
}

# Adapt the pinned SpireNet source to the exact installed game profile before
# injecting Reliquary exact-replay support.
$gameCompatPatch = Join-Path $repoRoot ("scripts\" + $gameCompatPatchName)
& $gameCompatPatch -HostRoot $hostRoot
if ($LASTEXITCODE -ne 0) { throw "SpireNet game API compatibility patch failed for $expectedVersion/$expectedCommit." }

$patchRoot = Join-Path $repoRoot "headless\spirenet-patches"
$shadowReplayPatch = Join-Path $repoRoot ("scripts\" + $shadowReplayPatchName)
if (-not (Test-Path $shadowReplayPatch)) {
    throw "Reliquary SpireNet replay patch script is missing."
}
& $shadowReplayPatch -HostRoot $hostRoot -PatchRoot $patchRoot -GameVersion $expectedVersion -GameCommit $expectedCommit
if ($LASTEXITCODE -ne 0) { throw "Reliquary exact-replay patch failed." }

# Retarget the host's local-game preparation script to the verified assembly.
# For the v2.2 host, localization hashes are bound dynamically to this install.
$prepare = Join-Path $hostRoot "tools\prepare_game_dir.py"
$prepareSource = Get-Content -Raw -Path $prepare
if ($expectedVersion -eq "v0.115.0") {
    $prepareSource = Replace-ExactOnce $prepareSource 'PINNED_VERSION = "v0.114.0"' ('PINNED_VERSION = "' + $expectedVersion + '"') "v2.2 game preparation version"
    $prepareSource = Replace-ExactOnce $prepareSource 'PINNED_STS2_SHA256 = "ddceb87905b6096deb7be975922e24a53992453675df26df545b1c46b1826c5d"' ('PINNED_STS2_SHA256 = "' + $expectedHash + '"') "v2.2 game preparation assembly hash"
    $prepareSource = Replace-ExactOnce $prepareSource 'PINNED_BUNDLE_SHA256 = "930ad636b677c4088f68aa3490191884b474cc43877fa27d872951e9524fd6eb"' 'PINNED_BUNDLE_SHA256 = None' "v2.2 localization hash pin"
    $prepareSource = Replace-ExactOnce $prepareSource 'if bundle_sha != PINNED_BUNDLE_SHA256:' 'if PINNED_BUNDLE_SHA256 is not None and bundle_sha != PINNED_BUNDLE_SHA256:' "v2.2 localization hash validation"
} else {
    $prepareSource = Replace-ExactOnce $prepareSource 'PINNED_VERSION = "v0.113.1"' ('PINNED_VERSION = "' + $expectedVersion + '"') "game preparation version"
    $prepareSource = Replace-ExactOnce $prepareSource 'PINNED_STS2_SHA256 = "62ecbe91093e1fa862de4329aac865209dcb297804caf0f0520d92d8c0b4a9c3"' ('PINNED_STS2_SHA256 = "' + $expectedHash + '"') "game preparation assembly hash"
    $prepareSource = Replace-ExactOnce $prepareSource 'PINNED_BUNDLE_SHA256 = "7ed2a457ca4073b5f7b2b8abe497b53da428e63a02b838aefb6230106ccb669e"' 'PINNED_BUNDLE_SHA256 = None' "game preparation localization bundle pin"
    $prepareSource = Replace-ExactOnce $prepareSource 'if bundle_sha != PINNED_BUNDLE_SHA256:' 'if PINNED_BUNDLE_SHA256 is not None and bundle_sha != PINNED_BUNDLE_SHA256:' "game preparation bundle verification"
}
Set-Content -Path $prepare -Value $prepareSource -NoNewline -Encoding utf8
Write-ProgressLine 58 "Reading the game assemblies and English localization from your install"
& $PythonExe $prepare $gameRoot
if ($LASTEXITCODE -ne 0) { throw "SpireNet game directory preparation failed." }

# The prepared localization comes directly from the selected game's own PCK.
# Pin that exact generated bundle hash into this host build, rather than accepting
# arbitrary localization files or shipping any game assets.
$bundlePath = Join-Path $hostRoot "game\fair-localization-eng.json"
if (-not (Test-Path $bundlePath)) { throw "The game localization bundle was not generated." }
$bundleHash = (Get-FileHash -Algorithm SHA256 -Path $bundlePath).Hash.ToLowerInvariant()
$bootstrapsPath = Join-Path $hostRoot "SpireHost.Core\Boot\Bootstraps.cs"
$bootstraps = Get-Content -Raw -Path $bootstrapsPath
if ($expectedVersion -eq "v0.115.0") {
    $bundleBytes = [IO.File]::ReadAllBytes($bundlePath)
    $noLfLength = $bundleBytes.Length
    if ($noLfLength -gt 0 -and $bundleBytes[$noLfLength - 1] -eq 10) { $noLfLength-- }
    $noLfBytes = New-Object byte[] $noLfLength
    [Array]::Copy($bundleBytes, $noLfBytes, $noLfLength)
    $shaProvider = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bundleHashNoLf = [BitConverter]::ToString($shaProvider.ComputeHash($noLfBytes)).Replace("-", "").ToLowerInvariant()
    } finally { $shaProvider.Dispose() }
    $bootstraps = Replace-ExactOnce $bootstraps '__BUNDLE_SHA256__' $bundleHash "v0.115.0 localization bundle SHA-256"
    $bootstraps = Replace-ExactOnce $bootstraps '__BUNDLE_SHA256_NO_LF__' $bundleHashNoLf "v0.115.0 localization bundle SHA-256 without LF"
} else {
    $acceptedBefore = @'
public static readonly IReadOnlyDictionary<string, string> AcceptedBundles = new Dictionary<string, string>
    {
        { "3c157b72e3f2f3a462b0caf854168a65ca165ddb1891ef6d425c39db41c9eae1", "v0.113.0" },
        { "7ed2a457ca4073b5f7b2b8abe497b53da428e63a02b838aefb6230106ccb669e", "v0.113.1" },
    };
'@
    $acceptedAfter = @"
public static readonly IReadOnlyDictionary<string, string> AcceptedBundles = new Dictionary<string, string>
    {
        { "$bundleHash", "$expectedVersion" },
    };
"@
    $bootstraps = Replace-ExactOnce $bootstraps $acceptedBefore $acceptedAfter "game localization bundle profile"
}
Set-Content -Path $bootstrapsPath -Value $bootstraps -NoNewline -Encoding utf8

# Publicize the exact game assembly copied to WorkDir, not the upstream v0.113.1 pin.
$publicize = Join-Path $hostRoot "make-publicized.ps1"
$publicizeSource = Get-Content -Raw -Path $publicize
$publicizerPinnedHash = if ($expectedVersion -eq "v0.115.0") { "ddceb87905b6096deb7be975922e24a53992453675df26df545b1c46b1826c5d" } else { "62ecbe91093e1fa862de4329aac865209dcb297804caf0f0520d92d8c0b4a9c3" }
$publicizeSource = Replace-ExactOnce $publicizeSource $publicizerPinnedHash $expectedHash "publicizer assembly pin"
Set-Content -Path $publicize -Value $publicizeSource -NoNewline -Encoding utf8
Write-ProgressLine 69 "Generating the host's public game API references"
& $publicize
if ($LASTEXITCODE -ne 0) { throw "SpireNet publicized reference generation failed." }

$project = Join-Path $hostRoot "SpireHost\SpireHost.csproj"
Write-ProgressLine 79 "Compiling SpireNet against $expectedVersion/$expectedCommit"
& $DotnetExe build $project --configuration Release --nodeReuse:false -p:UseSharedCompilation=false
if ($LASTEXITCODE -ne 0) { throw "SpireHost compilation failed." }

$exe = Join-Path $hostRoot "out\bin\SpireHost\release\SpireHost.exe"
$vocabExport = Join-Path $hostRoot "out\vocab-export"
$vocabFile = Join-Path $hostRoot "vocab\vocab.json"
if ($expectedVersion -eq "v0.115.0") {
    # SpireNet v2.2 checkpoints were trained against the released v0.114.0
    # vocabulary/catalog pair. Preserve those exact files and their hashes.
    # The v0.115.0 export is diagnostic only; newly introduced names map to UNK
    # instead of changing token IDs or making the pretrained checkpoints unloadable.
    & $exe --export-vocab $vocabExport --fresh
} else {
    & $exe --export-vocab $vocabExport --merge $vocabFile
}
if ($LASTEXITCODE -ne 0) { throw "SpireHost vocabulary export failed." }

$exportedVocab = Join-Path $vocabExport "vocab.json"
if (-not (Test-Path $exportedVocab)) { throw "SpireHost did not export vocab.json." }
$exportedVocabData = Get-Content -Raw -Path $exportedVocab | ConvertFrom-Json
if ($exportedVocabData.sts2_sha256 -ne $actualHash) {
    throw "Generated vocab.json fingerprint does not match the selected game's sts2.dll."
}
if ($exportedVocabData.game_version -ne $expectedVersion) {
    throw "Generated vocab.json game version does not match the selected game profile."
}

$catalog = Join-Path $vocabExport "catalog.json"
if (-not (Test-Path $catalog)) { throw "SpireHost did not export catalog.json." }

if ($expectedVersion -eq "v0.115.0") {
    # The v2.2 source repository intentionally omits catalog.json. The matching
    # v0.114.0 catalog is published with SpireAdvisor v1.9.0, pinned to this commit.
    # Load it before host self-tests, and never substitute the v0.115.0 diagnostic export.
    # Reuse the already downloaded, commit-pinned source used for HostSrc synchronization.
    if (-not $advisorSource) { throw "Pinned SpireAdvisor v1.9.0 source was not prepared before host compilation." }
    Write-ProgressLine 88 "Verifying the checkpoint-matched SpireNet v2.2 catalog"
    $advisorVocabSource = Join-Path $advisorSource.FullName "vocab\vocab.json"
    $advisorCatalogSource = Join-Path $advisorSource.FullName "vocab\catalog.json"
    if (-not (Test-Path $advisorVocabSource) -or -not (Test-Path $advisorCatalogSource)) {
        throw "The pinned SpireAdvisor v1.9.0 checkpoint vocabulary/catalog files are incomplete."
    }
    $advisorVocabData = Get-Content -Raw -Path $advisorVocabSource | ConvertFrom-Json
    $advisorCatalogData = Get-Content -Raw -Path $advisorCatalogSource | ConvertFrom-Json
    if ($advisorVocabData.game_version -ne "v0.114.0" -or
        $advisorVocabData.vocab_version -ne 4 -or
        $advisorVocabData.sts2_sha256 -ne "ddceb87905b6096deb7be975922e24a53992453675df26df545b1c46b1826c5d" -or
        $advisorCatalogData.game_version -ne "v0.114.0" -or
        $advisorCatalogData.vocab_version -ne 4 -or
        $advisorCatalogData.vocab_hash -ne -2099757099) {
        throw "SpireAdvisor v1.9.0 does not contain the exact SpireNet v2.2 checkpoint vocabulary/catalog contract."
    }
    # The upstream SpireNet v2.2 host archive may carry a vocab file for a
    # different export. Explicitly replace BOTH files with the checkpoint-pinned
    # SpireAdvisor pair before validating or packaging the host.
    Copy-Item -Force $advisorVocabSource $vocabFile
    Copy-Item -Force $advisorCatalogSource (Join-Path $hostRoot "vocab\catalog.json")
}

if ($expectedVersion -eq "v0.115.0") {
    $policyVocabData = Get-Content -Raw -Path $vocabFile | ConvertFrom-Json
    $policyCatalogData = Get-Content -Raw -Path (Join-Path $hostRoot "vocab\catalog.json") | ConvertFrom-Json
    if ($policyVocabData.game_version -ne "v0.114.0" -or
        $policyVocabData.vocab_version -ne 4 -or
        $policyVocabData.sts2_sha256 -ne "ddceb87905b6096deb7be975922e24a53992453675df26df545b1c46b1826c5d" -or
        $policyCatalogData.vocab_hash -ne -2099757099) {
        throw "SpireNet v2.2 checkpoint vocabulary/catalog contract changed; refusing to build an incompatible policy host."
    }
} else {
    Copy-Item -Force $exportedVocab $vocabFile
    Copy-Item -Force $catalog (Join-Path $hostRoot "vocab\catalog.json")
}

# The executable reads the policy vocabulary/catalog beside itself. The first
# build copied the upstream files; only the legacy v1.1 profile replaces them.
$outputVocab = Join-Path (Split-Path -Parent $exe) "vocab"
New-Item -ItemType Directory -Force -Path $outputVocab | Out-Null
if ($expectedVersion -eq "v0.115.0") {
    Copy-Item -Force $vocabFile (Join-Path $outputVocab "vocab.json")
    Copy-Item -Force (Join-Path $hostRoot "vocab\catalog.json") (Join-Path $outputVocab "catalog.json")
} else {
    Copy-Item -Force $exportedVocab (Join-Path $outputVocab "vocab.json")
    Copy-Item -Force $catalog (Join-Path $outputVocab "catalog.json")
}
if ($expectedVersion -eq "v0.115.0") {
    # SpireAdvisor resolves removal ratings independently from vocab/catalog.
    # The v2.2 checkpoints require the exact v0.114.0 table with vocab hash -2099757099.
    $advisorRemovalRatingsSource = Join-Path $advisorSource.FullName "vocab\\removal-ratings.json"
    if (-not (Test-Path $advisorRemovalRatingsSource)) {
        throw "Pinned SpireAdvisor v1.9.0 removal-ratings.json is missing."
    }
    $advisorRemovalRatingsData = Get-Content -Raw -Path $advisorRemovalRatingsSource | ConvertFrom-Json
    if ($advisorRemovalRatingsData.version -ne 1 -or
        $advisorRemovalRatingsData.game_version -ne "v0.114.0" -or
        $advisorRemovalRatingsData.vocab_hash -ne -2099757099) {
        throw "SpireAdvisor v1.9.0 removal-ratings.json does not match the SpireNet v2.2 checkpoint vocabulary."
    }
    Copy-Item -Force $advisorRemovalRatingsSource (Join-Path $outputVocab "removal-ratings.json")
}
$outputVocabData = Get-Content -Raw -Path (Join-Path $outputVocab "vocab.json") | ConvertFrom-Json
$outputCatalogData = Get-Content -Raw -Path (Join-Path $outputVocab "catalog.json") | ConvertFrom-Json
if ($expectedVersion -eq "v0.115.0") {
    $outputRemovalRatingsPath = Join-Path $outputVocab "removal-ratings.json"
    if (-not (Test-Path $outputRemovalRatingsPath)) {
        throw "The SpireNet v2.2 removal-ratings.json was not copied beside the host executable."
    }
    $outputRemovalRatingsData = Get-Content -Raw -Path $outputRemovalRatingsPath | ConvertFrom-Json
    if ($outputVocabData.game_version -ne "v0.114.0" -or
        $outputVocabData.vocab_version -ne 4 -or
        $outputCatalogData.vocab_hash -ne -2099757099 -or
        $outputRemovalRatingsData.version -ne 1 -or
        $outputRemovalRatingsData.game_version -ne "v0.114.0" -or
        $outputRemovalRatingsData.vocab_hash -ne $outputCatalogData.vocab_hash) {
        throw "The SpireNet v2.2 checkpoint vocabulary/catalog/removal-ratings bundle is inconsistent."
    }
} elseif ($outputVocabData.sts2_sha256 -ne $actualHash -or
    $outputVocabData.game_version -ne $expectedVersion) {
    throw "Generated vocabulary and catalog were not copied correctly beside the SpireHost executable."
}

Write-ProgressLine 93 "Running SpireNet startup and simulation self-checks"
& $exe --boot
if ($LASTEXITCODE -ne 0) { throw "SpireHost boot self-test failed." }
& $exe --selftest-driver
if ($LASTEXITCODE -ne 0) { throw "SpireHost driver self-test failed." }
& $exe --shadow-selftest
if ($LASTEXITCODE -ne 0) { throw "SpireHost shadow worker self-test failed." }
$obsReport = Join-Path $hostRoot "out\obs-selftest.json"
& $exe obs --selftest --quick --out $obsReport
$obsExit = $LASTEXITCODE
if (-not (Test-Path $obsReport)) {
    throw "SpireHost observation self-test did not write its JSON report (exit $obsExit)."
}
$obsResult = Get-Content -Raw -Path $obsReport | ConvertFrom-Json
$failedObsCases = @($obsResult.cases | Where-Object { -not $_.Ok })
if ($obsExit -ne 0 -or -not $obsResult.ok) {
    $failedDetails = @($failedObsCases | ForEach-Object {
        $detail = ConvertTo-Json -InputObject $_.Detail -Compress -Depth 16
        if ($detail.Length -gt 2400) { $detail = $detail.Substring(0, 2400) + "..." }
        "$($_.Name): $detail"
    })
    if ($failedDetails.Count -eq 0) { $failedDetails = @("No failed case details were present in the JSON report.") }
    throw ("SpireHost observation self-test failed (exit {0}); failed cases: {1}; report: {2}" -f
        $obsExit, ($failedDetails -join " | "), $obsReport)
}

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

if (Test-Path $OutputDir) { Remove-Item -Recurse -Force $OutputDir }
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
Copy-Item -Recurse -Force (Join-Path $dist.FullName "*") $OutputDir
# SpireAdvisorRuntime passes OutputDir\vocab as --vocab-dir. The server-side
# PolicyDir\vocab copy above is not the directory used by inference. Ensure
# the sidecar is present in the exact installed runtime directory after dist
# staging, then validate it against the catalog shipped beside SpireHost.exe.
if ($expectedVersion -eq "v0.115.0") {
    $runtimeVocab = Join-Path $OutputDir "vocab"
    $runtimeCatalogPath = Join-Path $runtimeVocab "catalog.json"
    $runtimeRemovalRatingsPath = Join-Path $runtimeVocab "removal-ratings.json"
    if (-not (Test-Path -LiteralPath $runtimeCatalogPath) -or
        -not (Test-Path -LiteralPath (Join-Path $runtimeVocab "vocab.json"))) {
        throw "The installed SpireAdvisor runtime vocabulary directory is incomplete."
    }
    Copy-Item -Force $advisorRemovalRatingsSource $runtimeRemovalRatingsPath
    $runtimeCatalogData = Get-Content -Raw -Path $runtimeCatalogPath | ConvertFrom-Json
    $runtimeRemovalRatingsData = Get-Content -Raw -Path $runtimeRemovalRatingsPath | ConvertFrom-Json
    if ($runtimeCatalogData.vocab_hash -ne -2099757099 -or
        $runtimeRemovalRatingsData.vocab_hash -ne $runtimeCatalogData.vocab_hash) {
        throw "The installed SpireAdvisor runtime removal-ratings sidecar does not match its catalog."
    }
}
$packagedExe = Join-Path $OutputDir "SpireHost.exe"
if (-not (Test-Path $packagedExe) -or
    -not (Test-Path (Join-Path $OutputDir "vocab\vocab.json")) -or
    -not (Test-Path (Join-Path $OutputDir "dist.json"))) {
    throw "The SpireNet host distribution is missing its executable, vocabulary or dist manifest."
}
& $packagedExe --verify-dist --game-dir (Join-Path $hostRoot "game")
if ($LASTEXITCODE -ne 0) { throw "Installed SpireNet distribution verification failed." }

$installProfile = [ordered]@{
    engine = $hostEngine
    gameVersion = $expectedVersion
    gameCommit = $expectedCommit
    sts2Sha256 = $actualHash
    localizationSha256 = $bundleHash
    hostGameDir = (Join-Path $hostRoot "game")
    hostExecutable = $packagedExe
    dotnetRoot = (Split-Path -Parent $DotnetExe)
    installedAt = [DateTime]::UtcNow.ToString("o")
}
# reliquary-profile.json is Reliquary metadata, not part of SpireNet's immutable
# dist. Keep it beside the host directory so DistManifest.VerifyAtStartup sees
# exactly the file set recorded in dist.json on every runtime launch.
$profilePath = Join-Path (Split-Path -Parent $OutputDir) "reliquary-profile.json"
$installProfile | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $profilePath -Encoding utf8

# Verify again after writing the sidecar. This catches accidental additions to
# the executable directory before the app reports the engine as installed.
& $packagedExe --verify-dist --game-dir (Join-Path $hostRoot "game")
if ($LASTEXITCODE -ne 0) { throw "SpireNet distribution was modified by Reliquary install metadata." }


if ($expectedVersion -eq "v0.115.0") {
    # Reuse the already downloaded, commit-pinned source used for its catalog.
    # The sidecar and catalog therefore cannot silently drift between versions.
    $serverSource = Join-Path $advisorSource.FullName "server"
    if (-not (Test-Path (Join-Path $serverSource "start_server.ps1")) -or
        -not (Test-Path (Join-Path $serverSource "advisor_server.py"))) {
        throw "The pinned SpireAdvisor v1.9.0 inference server files are incomplete."
    }
    if (Test-Path $PolicyDir) { Remove-Item -Recurse -Force $PolicyDir }
    New-Item -ItemType Directory -Force -Path $PolicyDir | Out-Null
    Copy-Item -Recurse -Force $serverSource (Join-Path $PolicyDir "server")
    # start_server.ps1 sets repoDir to the parent of server/ and defaults
    # VocabDir to repoDir/vocab. The Python resolver uses that same directory.
    # Putting this file under server/vocab is incorrect and leaves all six
    # checkpoint loads without a matching removal-ratings table.
    $policyVocab = Join-Path $PolicyDir "vocab"
    New-Item -ItemType Directory -Force -Path $policyVocab | Out-Null
    Copy-Item -Force $advisorVocabSource (Join-Path $policyVocab "vocab.json")
    Copy-Item -Force $advisorCatalogSource (Join-Path $policyVocab "catalog.json")
    Copy-Item -Force $advisorRemovalRatingsSource (Join-Path $policyVocab "removal-ratings.json")
    $serverRemovalRatings = Get-Content -Raw -Path (Join-Path $policyVocab "removal-ratings.json") | ConvertFrom-Json
    $serverPolicyVocab = Get-Content -Raw -Path (Join-Path $policyVocab "vocab.json") | ConvertFrom-Json
    $serverPolicyCatalog = Get-Content -Raw -Path (Join-Path $policyVocab "catalog.json") | ConvertFrom-Json
    if ($serverRemovalRatings.vocab_hash -ne -2099757099 -or
        $serverPolicyCatalog.vocab_hash -ne -2099757099 -or
        $serverPolicyVocab.game_version -ne "v0.114.0" -or
        $serverPolicyVocab.vocab_version -ne 4 -or
        $serverPolicyVocab.sts2_sha256 -ne "ddceb87905b6096deb7be975922e24a53992453675df26df545b1c46b1826c5d") {
        throw "The SpireAdvisor server vocab/catalog/removal-ratings files do not share the v2.2 checkpoint hash."
    }
    if ($serverRemovalRatings.version -ne 1 -or
        $serverRemovalRatings.game_version -ne "v0.114.0" -or
        $serverRemovalRatings.vocab_hash -ne -2099757099) {
        throw "The SpireAdvisor server removal-ratings sidecar does not match the SpireNet v2.2 checkpoint vocabulary."
    }
    Copy-Item -Force (Join-Path $advisorSource.FullName "LICENSE") (Join-Path $PolicyDir "LICENSE")
    if (-not (Test-Path (Join-Path $PolicyDir "server\requirements.txt"))) {
        throw "The pinned SpireAdvisor Python requirements file was not installed."
    }
}

Write-ProgressLine 98 "SpireNet host build and self-checks passed"
Write-Output ("SpireNet: YuuLuo/spirenet " + $sourceTag)
Write-Output "Game profile: $expectedVersion/$expectedCommit"
Write-Output "STS2 SHA-256: $actualHash"
Write-Output "Host executable: $packagedExe"
Write-Output "Prepared game references (local only): $(Join-Path $hostRoot 'game')"
