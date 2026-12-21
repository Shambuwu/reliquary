[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$GameDir
)

$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$gameRoot = (Resolve-Path $GameDir).Path
$releaseInfoPath = Join-Path $gameRoot "release_info.json"
if (-not (Test-Path $releaseInfoPath)) {
    throw "release_info.json not found in $gameRoot"
}
$releaseInfo = Get-Content -Raw -Path $releaseInfoPath | ConvertFrom-Json
$expectedVersion = "v0.113.1"
$expectedCommit = "d09d48e5"
# SHA-256 from SpireNet v1.1 GameAssemblies.cs.
$expectedHash = "62ecbe91093e1fa862de4329aac865209dcb297804caf0f0520d92d8c0b4a9c3"
if ($releaseInfo.version -ne $expectedVersion -or $releaseInfo.commit -ne $expectedCommit) {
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

$cacheRoot = Join-Path $repoRoot "out\headless\spirenet-v1.1"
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
Expand-Archive -LiteralPath $archivePath -DestinationPath $extractRoot -Force
$sourceRoot = Get-ChildItem -Path $extractRoot -Directory | Select-Object -First 1
if (-not $sourceRoot) { throw "SpireNet archive did not contain a source directory." }
$sourceHost = Join-Path $sourceRoot.FullName "host"
if (-not (Test-Path (Join-Path $sourceHost "SpireHost\SpireHost.csproj"))) {
    throw "SpireNet v1.1 host project was not found in the downloaded source."
}
Copy-Item -Recurse -Force $sourceHost $hostRoot

# Compile Reliquary's replay adapter into the pinned host and register its
# one-shot lifecycle after the normal production modules. The lifecycle is
# inert unless a shadow replay request arms it.
$patchRoot = Join-Path $repoRoot "headless\spirenet-patches"
$bootstrapSource = Join-Path $patchRoot "ShadowReplayBootstrap.cs"
$mappingSource = Join-Path $patchRoot "ShadowReplayMapping.cs"
if (-not (Test-Path $bootstrapSource) -or -not (Test-Path $mappingSource)) {
    throw "Reliquary SpireNet replay adapter sources are missing."
}
Copy-Item -Force $bootstrapSource (Join-Path $hostRoot "SpireHost.Driver\ShadowReplayBootstrap.cs")
Copy-Item -Force $mappingSource (Join-Path $hostRoot "SpireHost.Search\ShadowReplayMapping.cs")

$sessionPath = Join-Path $hostRoot "SpireHost.Driver\HostSession.cs"
$sessionSource = (Get-Content -Raw -Path $sessionPath).Replace("`r`n", "`n")
$moduleRegistration = @"
        foreach (IDriverModule module in options.Modules)
        {
            Registry.Register(module);
        }
"@
$registeredLifecycle = @"
        foreach (IDriverModule module in options.Modules)
        {
            Registry.Register(module);
        }
        Registry.SetLifecycle(new ShadowReplayBootstrapLifecycle());
"@
if (-not $sessionSource.Contains($moduleRegistration)) {
    throw "SpireNet HostSession module registration changed; refusing to inject replay lifecycle."
}
$sessionSource = $sessionSource.Replace($moduleRegistration, $registeredLifecycle)
if (-not $sessionSource.Contains("Registry.SetLifecycle(new ShadowReplayBootstrapLifecycle());")) {
    throw "SpireNet replay lifecycle registration verification failed."
}
Set-Content -Path $sessionPath -Value $sessionSource -NoNewline -Encoding utf8

# Add an explicit exact-replay switch to SpireNet's shadow worker. Normal
# shadow search keeps fair-play re-randomisation; exact replay skips only that
# transformation so the restored live RNG and pile order remain untouched.
$shadowServePath = Join-Path $hostRoot "SpireHost.Search\ShadowServe.cs"
$shadowServe = (Get-Content -Raw -Path $shadowServePath).Replace("`r`n", "`n")
$readMacro = 'bool resampleMacro = ReadBool(req, "resample_macro", false);'
$readExact = $readMacro + "`n        bool exactReplay = ReadBool(req, `"exact_replay`", false);"
if (-not $shadowServe.Contains($readMacro)) {
    throw "SpireNet ShadowServe request parser changed; refusing exact-replay patch."
}
$shadowServe = $shadowServe.Replace($readMacro, $readExact)

$ctorCall = @"
            resampleSeed,
            resampleMacro,
            forcedAction,
"@
$ctorCallPatched = @"
            resampleSeed,
            resampleMacro,
            exactReplay,
            forcedAction,
"@
if (-not $shadowServe.Contains($ctorCall)) {
    throw "SpireNet ShadowServe driver call changed; refusing exact-replay patch."
}
$shadowServe = $shadowServe.Replace($ctorCall, $ctorCallPatched)

$field = '        private readonly bool _resampleMacro;'
if (-not $shadowServe.Contains($field)) {
    throw "SpireNet ShadowServe driver fields changed; refusing exact-replay patch."
}
$shadowServe = $shadowServe.Replace($field, $field + "`n        private readonly bool _exactReplay;")

$ctorParameter = '            bool resampleMacro,'
if (-not $shadowServe.Contains($ctorParameter)) {
    throw "SpireNet ShadowServe constructor changed; refusing exact-replay patch."
}
$shadowServe = $shadowServe.Replace($ctorParameter, $ctorParameter + "`n            bool exactReplay,")

$assignment = '            _resampleMacro = resampleMacro;'
if (-not $shadowServe.Contains($assignment)) {
    throw "SpireNet ShadowServe constructor assignments changed; refusing exact-replay patch."
}
$shadowServe = $shadowServe.Replace($assignment, $assignment + "`n            _exactReplay = exactReplay;")

$resampleBlock = @"
                bool doMacroResample = _resampleMacro || _mode == "macro";
                Resampler.Rerandomise(ctx, _enc, _resampleSeed, PileOrder.Canonical, resampleMacroState: doMacroResample);
                _enc.EncodeDecision(decision, _episodeId, stepId, autoSteps);
                if (!SearchExtension.SameFrame(_enc.Payload, beforeObs))
                {
                    Status = "error";
                    Detail = "resampler altered public OBS frame";
                    throw new PolicyStopException("resample_invariant");
                }
"@
$resampleBlockPatched = @"
                if (!_exactReplay)
                {
                    bool doMacroResample = _resampleMacro || _mode == "macro";
                    Resampler.Rerandomise(ctx, _enc, _resampleSeed, PileOrder.Canonical, resampleMacroState: doMacroResample);
                    _enc.EncodeDecision(decision, _episodeId, stepId, autoSteps);
                    if (!SearchExtension.SameFrame(_enc.Payload, beforeObs))
                    {
                        Status = "error";
                        Detail = "resampler altered public OBS frame";
                        throw new PolicyStopException("resample_invariant");
                    }
                }
"@
if (-not $shadowServe.Contains($resampleBlock)) {
    throw "SpireNet ShadowServe resampler block changed; refusing exact-replay patch."
}
$shadowServe = $shadowServe.Replace($resampleBlock, $resampleBlockPatched)
if (-not $shadowServe.Contains('bool exactReplay = ReadBool(req, "exact_replay", false);') -or
    -not $shadowServe.Contains('if (!_exactReplay)')) {
    throw "SpireNet exact-replay patch verification failed."
}
Set-Content -Path $shadowServePath -Value $shadowServe -NoNewline -Encoding utf8
$sourceNotes = Join-Path $sourceRoot.FullName "notes"
if (-not (Test-Path $sourceNotes)) {
    throw "SpireNet v1.1 notes directory was not found."
}
Copy-Item -Recurse -Force $sourceNotes (Join-Path $cacheRoot "notes")

# SpireNet v1.1's runtime boot pin is v0.113.1/d09d48e5, but its replay
# preflight retained the v0.113.0/16ac0fe3 literal. Patch only that exact
# preflight and fail closed if upstream changes the expected source.
$replayerPath = Join-Path $hostRoot "SpireHost.Replay\McrReplayer.cs"
$replayer = Get-Content -Raw -Path $replayerPath
$oldCondition = 'r.version != "v0.113.0" || r.gitCommit != "16ac0fe3"'
$newCondition = 'r.version != "v0.113.1" || r.gitCommit != "d09d48e5"'
$oldMessage = 'host is v0.113.0/16ac0fe3'
$newMessage = 'host is v0.113.1/d09d48e5'
if (-not $replayer.Contains($oldCondition) -or -not $replayer.Contains($oldMessage)) {
    throw "SpireNet replay preflight changed. Refusing to patch an unrecognized source file."
}
$replayer = $replayer.Replace($oldCondition, $newCondition).Replace($oldMessage, $newMessage)
if ($replayer.Contains($oldCondition) -or -not $replayer.Contains($newCondition)) {
    throw "SpireNet replay preflight patch verification failed."
}
Set-Content -Path $replayerPath -Value $replayer -NoNewline -Encoding utf8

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

Write-Host ""
Write-Host "Headless host build complete."
Write-Host "SpireNet: YuuLuo/spirenet v1.1"
Write-Host "STS2: $expectedVersion/$expectedCommit ($actualHash)"
Write-Host "Replay preflight: patched and verified for $expectedVersion/$expectedCommit"
Write-Host "Host executable: $distExe"
Write-Host "Distribution: $($dist.FullName)"
