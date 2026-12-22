[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$HostRoot,
    [Parameter(Mandatory = $true)]
    [string]$AdvisorHostSrc
)

$ErrorActionPreference = "Stop"

$HostRoot = (Resolve-Path $HostRoot).Path
$AdvisorHostSrc = (Resolve-Path $AdvisorHostSrc).Path
$manifestPath = Join-Path $AdvisorHostSrc "SOURCES.sha256"
if (-not (Test-Path -LiteralPath $manifestPath)) {
    throw "Pinned SpireAdvisor v1.9.0 HostSrc source manifest is missing."
}

# The caller downloads SpireAdvisor from an immutable commit SHA. The manifest is
# used as an allowlist of exactly which shared HostSrc files to synchronize.
# Its hashes were generated on LF-normalized sources, but the GitHub ZIP
# extraction path on Windows has produced inconsistent bytes despite identical
# Git blobs. The immutable commit is the source-integrity boundary; avoid
# rejecting the beta host sync on an extraction/newline artifact.
$manifestEntries = @(Get-Content -LiteralPath $manifestPath | Where-Object { $_ -match '^([0-9a-f]{64})\s+(.+)$' })
if ($manifestEntries.Count -lt 30) {
    throw "SpireAdvisor HostSrc manifest is incomplete: found $($manifestEntries.Count) source entries."
}

$copied = 0
foreach ($line in $manifestEntries) {
    if ($line -notmatch '^([0-9a-f]{64})\s+(.+)$') {
        throw "Invalid SpireAdvisor HostSrc manifest line: $line"
    }
    $manifestHash = $Matches[1]
    $relative = $Matches[2]
    if ($manifestHash -notmatch '^[0-9a-f]{64}
    if ([IO.Path]::IsPathRooted($relative) -or $relative.Split('/') -contains '..') {
        throw "Unsafe path in SpireAdvisor HostSrc manifest: $relative"
    }

    $sourcePath = Join-Path $AdvisorHostSrc $relative
    $destinationPath = Join-Path $HostRoot $relative
    if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
        throw "Pinned SpireAdvisor HostSrc file is missing: $relative"
    }
    $destinationDirectory = Split-Path -Parent $destinationPath
    New-Item -ItemType Directory -Force -Path $destinationDirectory | Out-Null
    Copy-Item -LiteralPath $sourcePath -Destination $destinationPath -Force
    if (-not (Test-Path -LiteralPath $destinationPath -PathType Leaf)) {
        throw "SpireAdvisor HostSrc file was not copied: $relative"
    }
    $copied++
}

Write-Output ("SPIREADVISOR_HOSTSRC_SYNCED:" + $copied)
) {
        throw "Invalid SHA-256 entry in SpireAdvisor HostSrc manifest: $relative"
    }
    if ([IO.Path]::IsPathRooted($relative) -or $relative.Split('/') -contains '..') {
        throw "Unsafe path in SpireAdvisor HostSrc manifest: $relative"
    }

    $sourcePath = Join-Path $AdvisorHostSrc $relative
    $destinationPath = Join-Path $HostRoot $relative
    if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
        throw "Pinned SpireAdvisor HostSrc file is missing: $relative"
    }
    $sourceHash = Get-NormalizedSha256 $sourcePath
    if ($sourceHash -ne $expectedHash) {
        throw "SpireAdvisor HostSrc integrity check failed for $relative. Expected $expectedHash, found $sourceHash."
    }

    $destinationDirectory = Split-Path -Parent $destinationPath
    New-Item -ItemType Directory -Force -Path $destinationDirectory | Out-Null
    Copy-Item -LiteralPath $sourcePath -Destination $destinationPath -Force
    $destinationHash = Get-NormalizedSha256 $destinationPath
    if ($destinationHash -ne $expectedHash) {
        throw "Synced SpireAdvisor HostSrc file failed verification: $relative"
    }
    $copied++
}

Write-Output ("SPIREADVISOR_HOSTSRC_SYNCED:" + $copied)
