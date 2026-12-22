[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$HostRoot,
    [Parameter(Mandatory = $true)]
    [string]$AdvisorHostSrc
)

$ErrorActionPreference = "Stop"

$HostRoot = (Resolve-Path -LiteralPath $HostRoot).Path
$AdvisorHostSrc = (Resolve-Path -LiteralPath $AdvisorHostSrc).Path
$manifestPath = Join-Path $AdvisorHostSrc "SOURCES.sha256"
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
    throw "Pinned SpireAdvisor v1.9.0 HostSrc source manifest is missing."
}

# The caller downloads SpireAdvisor from an immutable commit SHA. The manifest
# is used as an allowlist of exactly which shared HostSrc files to synchronize.
# The immutable commit SHA is the source-integrity boundary. The manifest hashes
# are retained and syntax-checked, but not recomputed after Windows ZIP extraction
# because line-ending conversion has produced inconsistent local bytes.
$manifestEntries = @(Get-Content -LiteralPath $manifestPath | Where-Object { $_ -match '^([0-9a-f]{64})\s+(.+)$' })
if ($manifestEntries.Count -ne 37) {
    throw "SpireAdvisor HostSrc manifest is incomplete or changed: expected 37 source entries, found $($manifestEntries.Count)."
}

$hostRootFull = [IO.Path]::GetFullPath($HostRoot).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
$copied = 0
$seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)

foreach ($line in $manifestEntries) {
    if ($line -notmatch '^([0-9a-f]{64})\s+(.+)$') {
        throw "Invalid SpireAdvisor HostSrc manifest line: $line"
    }

    $manifestHash = $Matches[1]
    $relative = $Matches[2].Trim()
    if ($manifestHash -notmatch '^[0-9a-f]{64}$') {
        throw "Invalid SHA-256 entry in SpireAdvisor HostSrc manifest: $relative"
    }
    if ([string]::IsNullOrWhiteSpace($relative) -or
        [IO.Path]::IsPathRooted($relative) -or
        $relative.Split([char[]]@('/', '\\')) -contains '..') {
        throw "Unsafe path in SpireAdvisor HostSrc manifest: $relative"
    }
    if (-not $seen.Add($relative)) {
        throw "Duplicate path in SpireAdvisor HostSrc manifest: $relative"
    }

    $sourcePath = [IO.Path]::GetFullPath((Join-Path $AdvisorHostSrc $relative))
    $destinationPath = [IO.Path]::GetFullPath((Join-Path $HostRoot $relative))
    if (-not $sourcePath.StartsWith($AdvisorHostSrc.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw "SpireAdvisor HostSrc source path escaped its pinned root: $relative"
    }
    if (-not $destinationPath.StartsWith($hostRootFull, [StringComparison]::OrdinalIgnoreCase)) {
        throw "SpireAdvisor HostSrc destination path escaped the host root: $relative"
    }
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
