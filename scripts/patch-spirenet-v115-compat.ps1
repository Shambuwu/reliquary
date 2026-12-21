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

# SpireNet v1.1 is the replay/search base used by Reliquary. Its pinned game
# constants target v0.113.1, so update the runtime assembly guard to the
# independently verified Windows x64 v0.115.0 binary.
$assemblyPath = Join-Path $HostRoot "SpireHost.Core\Boot\GameAssemblies.cs"
if (-not (Test-Path $assemblyPath)) { throw "SpireNet GameAssemblies.cs is missing." }
$assembly = Get-Content -Raw -Path $assemblyPath
$assembly = Replace-ExactOnce $assembly 'public const string PinnedSts2Sha256 = "62ecbe91093e1fa862de4329aac865209dcb297804caf0f0520d92d8c0b4a9c3";' 'public const string PinnedSts2Sha256 = "395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0";' "v0.115.0 sts2.dll SHA-256 pin"
$assembly = Replace-ExactOnce $assembly 'public const string PinnedVersion = "v0.113.1";' 'public const string PinnedVersion = "v0.115.0";' "v0.115.0 version pin"
$assembly = Replace-ExactOnce $assembly 'public const string PinnedCommit = "d09d48e5";' 'public const string PinnedCommit = "5b7e59a8";' "v0.115.0 commit pin"
if (-not $assembly.Contains("395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0") -or
    -not $assembly.Contains('PinnedVersion = "v0.115.0"') -or
    -not $assembly.Contains('PinnedCommit = "5b7e59a8"')) {
    throw "SpireNet GameAssemblies v0.115.0 pin verification failed."
}
Set-Content -Path $assemblyPath -Value $assembly -NoNewline -Encoding utf8

# v0.115.0 replaced MelodyCmd.PlayedThisTurn(Player, CardTag) with the public
# MelodyCmd.Walk(Player, null).Held view. This is the only removed API used by
# the v1.1 source base; newer APIs (YahPower, DamagePreviewTiming.Immediate,
# ValueProp.IsAoe and ConductorsBaton._triggeredCompletions) are not referenced
# by v1.1 and therefore require no speculative backports here.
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
    /// <summary>MelodyCmd.Walk(player, null).Held (Wah/Cho/Ki), shown as symbols by NFoolCombatUi.</summary>
    private static int MelodyBits(Player p)
    {
        if (p.Character.Id.Entry != "FOOL")
        {
            return 0; // only the Fool's combat UI shows the melody; the history query is pointless for others
        }
        IReadOnlySet<CardTag> held = MelodyCmd.Walk(p, null).Held;
        int bits = 0;
        if (held.Contains(CardTag.Wah))
        {
            bits |= 1;
        }
        if (held.Contains(CardTag.Cho))
        {
            bits |= 2;
        }
        if (held.Contains(CardTag.Ki))
        {
            bits |= 4;
        }
        return bits;
    }
'@
$combat = Replace-ExactOnce $combat $oldMelody $newMelody "v0.115.0 MelodyCmd API"
if ($combat.Contains("MelodyCmd.PlayedThisTurn") -or -not $combat.Contains("MelodyCmd.Walk(p, null).Held")) {
    throw "SpireNet MelodyCmd v0.115.0 compatibility patch verification failed."
}
Set-Content -Path $combatPath -Value $combat -NoNewline -Encoding utf8

# SpireNet v1.1's replay preflight still names v0.113.0/16ac0fe3. Keep its
# fail-closed behavior, but move the exact host profile to v0.115.0/5b7e59a8.
$replayerPath = Join-Path $HostRoot "SpireHost.Replay\McrReplayer.cs"
if (-not (Test-Path $replayerPath)) { throw "SpireNet McrReplayer.cs is missing." }
$replayer = Get-Content -Raw -Path $replayerPath
$oldCondition = 'r.version != "v0.113.0" || r.gitCommit != "16ac0fe3"'
$newCondition = 'r.version != "v0.115.0" || r.gitCommit != "5b7e59a8"'
$oldMessage = 'host is v0.113.0/16ac0fe3'
$newMessage = 'host is v0.115.0/5b7e59a8'
if (-not $replayer.Contains($oldCondition) -or -not $replayer.Contains($oldMessage)) {
    throw "SpireNet replay preflight changed. Refusing to patch an unrecognized source file."
}
$replayer = $replayer.Replace($oldCondition, $newCondition).Replace($oldMessage, $newMessage)
if ($replayer.Contains($oldCondition) -or -not $replayer.Contains($newCondition)) {
    throw "SpireNet replay preflight v0.115.0 patch verification failed."
}
Set-Content -Path $replayerPath -Value $replayer -NoNewline -Encoding utf8

Write-Host "SpireNet v1.1 host source adapted for STS2 v0.115.0/5b7e59a8."
