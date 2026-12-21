[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$HostRoot
)

$ErrorActionPreference = "Stop"
$newline = [string][char]10
$crlf = [string][char]13 + $newline

function Replace-ExactOnce {
    param([string]$Source, [string]$Before, [string]$After, [string]$Label)
    $Source = $Source.Replace($crlf, $newline)
    $Before = $Before.Replace($crlf, $newline)
    $After = $After.Replace($crlf, $newline)
    $count = ([regex]::Matches($Source, [regex]::Escape($Before))).Count
    if ($count -ne 1) { throw ($Label + ": expected one upstream match, found " + $count + ".") }
    return $Source.Replace($Before, $After)
}

# SpireNet v1.1 is based on v0.113.1. The stable public v0.111.1 branch
# predates The Fool and has no MelodyCmd/CardTag.Wah API. Disable only that
# optional Fool HUD field; all other combat observations remain source-backed.
$assemblyPath = Join-Path $HostRoot "SpireHost.Core\Boot\GameAssemblies.cs"
if (-not (Test-Path $assemblyPath)) { throw "SpireNet GameAssemblies.cs is missing." }
$assembly = Get-Content -Raw -Path $assemblyPath
$assembly = Replace-ExactOnce $assembly 'public const string PinnedSts2Sha256 = "62ecbe91093e1fa862de4329aac865209dcb297804caf0f0520d92d8c0b4a9c3";' 'public const string PinnedSts2Sha256 = "3fb1fa1bf0249087b706a5d0f062a60579e2f5b08df4ee477ddd6f2607f654d5";' "v0.111.1 sts2.dll SHA-256 pin"
$assembly = Replace-ExactOnce $assembly 'public const string PinnedVersion = "v0.113.1";' 'public const string PinnedVersion = "v0.111.1";' "v0.111.1 version pin"
$assembly = Replace-ExactOnce $assembly 'public const string PinnedCommit = "d09d48e5";' 'public const string PinnedCommit = "cc1f9462";' "v0.111.1 commit pin"
if (-not $assembly.Contains("3fb1fa1bf0249087b706a5d0f062a60579e2f5b08df4ee477ddd6f2607f654d5") -or
    -not $assembly.Contains('PinnedVersion = "v0.111.1"') -or
    -not $assembly.Contains('PinnedCommit = "cc1f9462"')) {
    throw "SpireNet GameAssemblies v0.111.1 pin verification failed."
}
Set-Content -Path $assemblyPath -Value $assembly -NoNewline -Encoding utf8

$combatPath = Join-Path $HostRoot "SpireHost.Obs\Encoding\ObsEncoder.Combat.cs"
if (-not (Test-Path $combatPath)) { throw "SpireNet ObsEncoder.Combat.cs is missing." }
$combat = Get-Content -Raw -Path $combatPath
$oldMelody = @'
    /// <summary>MelodyCmd.PlayedThisTurn(player, Wah/Cho/Ki) (Commands/MelodyCmd.cs:33), shown as symbols by NFoolCombatUi.</summary>
    private static int MelodyBits(Player p)
    {
        if (p.Character.Id.Entry != "FOOL")
        {
            return 0; // only the Fool's combat UI shows the melody; the history query is pointless for others
        }
        int bits = 0;
        if (MelodyCmd.PlayedThisTurn(p, CardTag.Wah))
        {
            bits |= 1;
        }
        if (MelodyCmd.PlayedThisTurn(p, CardTag.Cho))
        {
            bits |= 2;
        }
        if (MelodyCmd.PlayedThisTurn(p, CardTag.Ki))
        {
            bits |= 4;
        }
        return bits;
    }
'@
$newMelody = @'
    /// <summary>The stable v0.111.1 build predates The Fool, so no melody HUD bits exist.</summary>
    private static int MelodyBits(Player p) => 0;
'@
$combat = Replace-ExactOnce $combat $oldMelody $newMelody "v0.111.1 Fool melody API removal"
if ($combat.Contains("MelodyCmd.PlayedThisTurn") -or $combat.Contains("CardTag.Wah") -or
    -not $combat.Contains("private static int MelodyBits(Player p) => 0;")) {
    throw "SpireNet Fool melody compatibility patch for v0.111.1 failed."
}
Set-Content -Path $combatPath -Value $combat -NoNewline -Encoding utf8

# v1.1's replay preflight retained its v0.113.0 literal. Keep fail-closed
# version/commit matching, but target the stable public v0.111.1 release.
$replayerPath = Join-Path $HostRoot "SpireHost.Replay\McrReplayer.cs"
if (-not (Test-Path $replayerPath)) { throw "SpireNet McrReplayer.cs is missing." }
$replayer = Get-Content -Raw -Path $replayerPath
$oldCondition = 'r.version != "v0.113.0" || r.gitCommit != "16ac0fe3"'
$newCondition = 'r.version != "v0.111.1" || r.gitCommit != "cc1f9462"'
$oldMessage = 'host is v0.113.0/16ac0fe3'
$newMessage = 'host is v0.111.1/cc1f9462'
if (-not $replayer.Contains($oldCondition) -or -not $replayer.Contains($oldMessage)) {
    throw "SpireNet replay preflight changed. Refusing to patch an unrecognized source file."
}
$replayer = $replayer.Replace($oldCondition, $newCondition).Replace($oldMessage, $newMessage)
if ($replayer.Contains($oldCondition) -or -not $replayer.Contains($newCondition)) {
    throw "SpireNet replay preflight v0.111.1 patch verification failed."
}
Set-Content -Path $replayerPath -Value $replayer -NoNewline -Encoding utf8

Write-Host "SpireNet v1.1 host source adapted for STS2 v0.111.1/cc1f9462."
