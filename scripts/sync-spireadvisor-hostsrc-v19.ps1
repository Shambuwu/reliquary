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

function Get-NormalizedSha256([string]$Path) {
    # Normalize line endings at the byte level so the manifest check does not
    # depend on PowerShell's text decoding or the archive's checkout settings.
    $source = [IO.File]::ReadAllBytes($Path)
    $stream = New-Object IO.MemoryStream
    try {
        for ($i = 0; $i -lt $source.Length; $i++) {
            if ($source[$i] -eq 13) {
                if ($i + 1 -lt $source.Length -and $source[$i + 1] -eq 10) { $i++ }
                $stream.WriteByte(10)
            } else {
                $stream.WriteByte($source[$i])
            }
        }
        $sha = [Security.Cryptography.SHA256]::Create()
        try {
            return [BitConverter]::ToString($sha.ComputeHash($stream.ToArray())).Replace("-", "").ToLowerInvariant()
        } finally {
            $sha.Dispose()
        }
    } finally {
        $stream.Dispose()
    }
}

$manifestEntries = @(Get-Content -LiteralPath $manifestPath | Where-Object { $_ -match '^([0-9a-f]{64})\s+(.+)$' })
if ($manifestEntries.Count -lt 30) {
    throw "SpireAdvisor HostSrc manifest is incomplete: found $($manifestEntries.Count) source entries."
}

$copied = 0
foreach ($line in $manifestEntries) {
    if ($line -notmatch '^([0-9a-f]{64})\s+(.+)$') {
        throw "Invalid SpireAdvisor HostSrc manifest line: $line"
    }
    $expectedHash = $Matches[1]
    $relative = $Matches[2]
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
