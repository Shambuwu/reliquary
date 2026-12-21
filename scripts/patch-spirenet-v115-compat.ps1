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


# v0.115.0 split CharacterStats totals into Standard/Blitz/Dread mode records
# and replaced ProgressState.NumberOfRuns with aggregate methods. Keep the
# v0.111.1 source path untouched by applying this adapter only to the v0.115.0
# profile. Reflection lets this one SpireNet source build against both layouts
# without compiling against members that exist in only one game version.
$profilePath = Join-Path $HostRoot "SpireHost.Core\Boot\VeteranProfile.cs"
if (-not (Test-Path $profilePath)) { throw "SpireNet VeteranProfile.cs is missing." }
$profile = Get-Content -Raw -Path $profilePath
$profile = Replace-ExactOnce $profile 'cs.TotalWins = 1;' 'SetStandardModeStat(cs, "TotalWins", 1);' "v0.115.0 standard-mode win statistic"
$profile = Replace-ExactOnce $profile 'cs.TotalLosses = 1;' 'SetStandardModeStat(cs, "TotalLosses", 1);' "v0.115.0 standard-mode loss statistic"
$profile = Replace-ExactOnce $profile 'if (p.NumberOfRuns <= 0 || p.EnableFtues' 'if (GetProgressRunCount(p) <= 0 || p.EnableFtues' "v0.115.0 restore run-count check"
$profile = Replace-ExactOnce $profile 'p.NumberOfRuns > 0' 'GetProgressRunCount(p) > 0' "v0.115.0 profile run-count invariant"
$profile = Replace-ExactOnce $profile 'cs.TotalWins + cs.TotalLosses > 0' 'GetCharacterRunCount(cs) > 0' "v0.115.0 character run-count invariant"

$helpers = @'
    private static object GetStandardModeStats(CharacterStats stats)
    {
        object? standardStats = ReadMember(stats, "StandardStats");
        if (standardStats != null)
        {
            return standardStats;
        }

        MethodInfo? getStatsForMode = stats.GetType()
            .GetMethods(BindingFlags.Instance | BindingFlags.Public)
            .FirstOrDefault(method =>
            {
                if (method.Name != "GetStatsForMode")
                {
                    return false;
                }
                ParameterInfo[] parameters = method.GetParameters();
                return parameters.Length == 1 &&
                    (parameters[0].ParameterType.IsEnum ||
                     Nullable.GetUnderlyingType(parameters[0].ParameterType)?.IsEnum == true);
            });
        if (getStatsForMode != null)
        {
            Type parameterType = getStatsForMode.GetParameters()[0].ParameterType;
            Type enumType = Nullable.GetUnderlyingType(parameterType) ?? parameterType;
            object standardMode = Enum.Parse(enumType, "Standard");
            object? result = getStatsForMode.Invoke(stats, new[] { standardMode });
            if (result != null)
            {
                return result;
            }
        }

        // v0.111.1 exposes the totals directly on CharacterStats.
        return stats;
    }

    private static object? ReadMember(object target, string name)
    {
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
        PropertyInfo? property = target.GetType().GetProperty(name, flags);
        if (property?.GetGetMethod(true) is MethodInfo getter)
        {
            return getter.Invoke(target, null);
        }
        FieldInfo? field = target.GetType().GetField(name, flags);
        return field?.GetValue(target);
    }

    private static void SetIntMember(object target, string name, int value)
    {
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
        PropertyInfo? property = target.GetType().GetProperty(name, flags);
        if (property?.GetSetMethod(true) is MethodInfo setter)
        {
            Type valueType = Nullable.GetUnderlyingType(property.PropertyType) ?? property.PropertyType;
            setter.Invoke(target, new[] { Convert.ChangeType(value, valueType) });
            return;
        }
        FieldInfo? field = target.GetType().GetField(name, flags);
        if (field != null)
        {
            Type valueType = Nullable.GetUnderlyingType(field.FieldType) ?? field.FieldType;
            field.SetValue(target, Convert.ChangeType(value, valueType));
            return;
        }
        throw new MissingMemberException(target.GetType().FullName, name);
    }

    private static bool TryReadIntMemberOrMethod(object target, string name, out int value)
    {
        object? memberValue = ReadMember(target, name);
        if (memberValue != null)
        {
            value = Convert.ToInt32(memberValue);
            return true;
        }

        MethodInfo? method = target.GetType()
            .GetMethods(BindingFlags.Instance | BindingFlags.Public)
            .FirstOrDefault(candidate => candidate.Name == name && candidate.GetParameters().Length == 0);
        if (method != null)
        {
            object? result = method.Invoke(target, null);
            if (result != null)
            {
                value = Convert.ToInt32(result);
                return true;
            }
        }

        value = 0;
        return false;
    }

    private static void SetStandardModeStat(CharacterStats stats, string name, int value)
    {
        SetIntMember(GetStandardModeStats(stats), name, value);
    }

    private static int GetCharacterRunCount(CharacterStats stats)
    {
        object modeStats = GetStandardModeStats(stats);
        TryReadIntMemberOrMethod(modeStats, "TotalWins", out int wins);
        TryReadIntMemberOrMethod(modeStats, "TotalLosses", out int losses);
        return wins + losses;
    }

    private static int GetProgressRunCount(ProgressState progress)
    {
        if (TryReadIntMemberOrMethod(progress, "GetTotalNumberOfRuns", out int totalRuns) ||
            TryReadIntMemberOrMethod(progress, "NumberOfRuns", out totalRuns))
        {
            return totalRuns;
        }

        TryReadIntMemberOrMethod(progress, "GetTotalNumberOfWins", out int wins);
        if (wins == 0)
        {
            TryReadIntMemberOrMethod(progress, "Wins", out wins);
        }
        TryReadIntMemberOrMethod(progress, "GetTotalNumberOfLosses", out int losses);
        if (losses == 0)
        {
            TryReadIntMemberOrMethod(progress, "Losses", out losses);
        }
        return wins + losses;
    }

'@
$profile = Replace-ExactOnce $profile '    private static ProgressState Build()' ($helpers + '    private static ProgressState Build()') "v0.115.0 statistics compatibility helpers"
if ($profile.Contains('cs.TotalWins') -or $profile.Contains('cs.TotalLosses') -or
    $profile.Contains('p.NumberOfRuns')) {
    throw "SpireNet VeteranProfile still contains removed v0.115.0 statistics members."
}
if (-not $profile.Contains('SetStandardModeStat(cs, "TotalWins", 1)') -or
    -not $profile.Contains('GetTotalNumberOfRuns') -or
    -not $profile.Contains('GetCharacterRunCount(cs) > 0')) {
    throw "SpireNet v0.115.0 VeteranProfile compatibility verification failed."
}
Set-Content -Path $profilePath -Value $profile -NoNewline -Encoding utf8


# v0.115.0 added a required round token to PickRelicAction. Read the active
# synchronizer token instead of guessing, so delayed votes from an earlier
# relic-picking round cannot be applied to a later round.
$treasurePath = Join-Path $HostRoot "SpireHost.Driver.Rooms\Treasure.cs"
if (-not (Test-Path $treasurePath)) { throw "SpireNet Treasure.cs is missing." }
$treasure = Get-Content -Raw -Path $treasurePath
$treasure = Replace-ExactOnce $treasure 'using System.Collections.Generic;' ("using System.Collections.Generic;" + [string][char]10 + "using System.Linq;" + [string][char]10 + "using System.Reflection;") "v0.115.0 relic-pick round reflection namespace"
$roundHelper = @'
    private static int GetCurrentRelicPickRoundIndex(TreasureRoomRelicSynchronizer synchronizer)
    {
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
        Type type = synchronizer.GetType();
        string[] knownNames =
        {
            "CurrentRoundIndex", "RoundIndex", "_currentRoundIndex", "_roundIndex",
            "currentRoundIndex", "roundIndex", "RelicPickRoundIndex", "_relicPickRoundIndex"
        };
        foreach (string name in knownNames)
        {
            PropertyInfo? property = type.GetProperty(name, flags);
            if (property != null && property.PropertyType == typeof(int) &&
                property.GetIndexParameters().Length == 0)
            {
                return (int)(property.GetValue(synchronizer) ??
                    throw new InvalidOperationException("The active relic-pick round index is null."));
            }
            FieldInfo? field = type.GetField(name, flags);
            if (field != null && field.FieldType == typeof(int))
            {
                return (int)(field.GetValue(synchronizer) ??
                    throw new InvalidOperationException("The active relic-pick round index is null."));
            }
        }

        // Accept an upstream rename only when it leaves exactly one integer
        // member whose name identifies it as the round counter.
        List<MemberInfo> candidates = new List<MemberInfo>();
        candidates.AddRange(type.GetProperties(flags)
            .Where(member => member.PropertyType == typeof(int) &&
                member.GetIndexParameters().Length == 0 &&
                member.Name.IndexOf("round", StringComparison.OrdinalIgnoreCase) >= 0));
        candidates.AddRange(type.GetFields(flags)
            .Where(member => member.FieldType == typeof(int) &&
                member.Name.IndexOf("round", StringComparison.OrdinalIgnoreCase) >= 0 &&
                !member.Name.StartsWith("<", StringComparison.Ordinal)));
        if (candidates.Count == 1)
        {
            MemberInfo member = candidates[0];
            object? value = member is PropertyInfo property
                ? property.GetValue(synchronizer)
                : ((FieldInfo)member).GetValue(synchronizer);
            return (int)(value ??
                throw new InvalidOperationException("The active relic-pick round index is null."));
        }

        throw new MissingMemberException(
            type.FullName,
            "unique current relic-pick round index (found " + candidates.Count + " candidates)");
    }

'@
$treasure = Replace-ExactOnce $treasure '    public void Apply(RunContext ctx, Decision decision, int actionIndex)' ($roundHelper + '    public void Apply(RunContext ctx, Decision decision, int actionIndex)') "v0.115.0 relic-pick round adapter"
$treasure = Replace-ExactOnce $treasure 'new PickRelicAction(client.Player, a.Source.Index)' 'new PickRelicAction(client.Player, a.Source.Index, GetCurrentRelicPickRoundIndex(sync))' "v0.115.0 relic-pick round argument"
if (-not $treasure.Contains('new PickRelicAction(client.Player, a.Source.Index, GetCurrentRelicPickRoundIndex(sync))') -or
    -not $treasure.Contains('private static int GetCurrentRelicPickRoundIndex(TreasureRoomRelicSynchronizer synchronizer)') -or
    $treasure.Contains('new PickRelicAction(client.Player, a.Source.Index)')) {
    throw "SpireNet v0.115.0 treasure relic-pick round compatibility verification failed."
}
Set-Content -Path $treasurePath -Value $treasure -NoNewline -Encoding utf8

# v0.115.0 RunManager.CleanUp() graceful mode enters the game's abandon UI path.
# Headless episodes are disposable: use the same non-graceful cleanup already used
# by RunDriver recovery so teardown does not invoke UI-dependent AbandonInternal().
$runDriverPath = Join-Path $HostRoot "SpireHost.Driver\RunDriver.cs"
if (-not (Test-Path $runDriverPath)) { throw "SpireNet RunDriver.cs is missing." }
$runDriver = Get-Content -Raw -Path $runDriverPath
$runDriver = Replace-ExactOnce $runDriver 'rm.CleanUp();' 'rm.CleanUp(graceful: false);' "v0.115.0 headless run teardown"
if ($runDriver.Contains('rm.CleanUp();') -or
    -not $runDriver.Contains('rm.CleanUp(graceful: false);')) {
    throw "SpireNet v0.115.0 run teardown still uses graceful game abandonment."
}
Set-Content -Path $runDriverPath -Value $runDriver -NoNewline -Encoding utf8

# The v1.1 HookCache replicas were audited against the older game hook implementations.
# On the exact v0.115.0 binary, obs --selftest reports byte mismatches between the
# cached and direct game-call encoders across real Combat and synthetic card-select
# frames. Prefer the game's methods for this profile until the cache is re-audited.
$obsEncoderPath = Join-Path $HostRoot "SpireHost.Obs\Encoding\ObsEncoder.cs"
if (-not (Test-Path $obsEncoderPath)) { throw "SpireNet ObsEncoder.cs is missing." }
$obsEncoder = Get-Content -Raw -Path $obsEncoderPath
$cacheBefore = @'
        _hasUpgradePreview = false;
        _hasTargetPreview = false;
        _hooks.Exact = Options.ExactGameCalls;
        _hooks.Begin(_cs);
'@
$cacheAfter = @'
        _hasUpgradePreview = false;
        _hasTargetPreview = false;
        if (string.Equals(SpireHost.Boot.GameAssemblies.Sts2Sha256,
            "395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0",
            StringComparison.OrdinalIgnoreCase))
        {
            Options.ExactGameCalls = true;
        }
        _hooks.Exact = Options.ExactGameCalls;
        _hooks.Begin(_cs);
'@
$obsEncoder = Replace-ExactOnce $obsEncoder $cacheBefore $cacheAfter "v0.115.0 exact game-hook encoder fallback"
if (-not $obsEncoder.Contains('SpireHost.Boot.GameAssemblies.Sts2Sha256') -or
    -not $obsEncoder.Contains('Options.ExactGameCalls = true;') -or
    -not $obsEncoder.Contains('395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0')) {
    throw "SpireNet v0.115.0 exact game-hook encoder fallback verification failed."
}
Set-Content -Path $obsEncoderPath -Value $obsEncoder -NoNewline -Encoding utf8

# v1.1's fidelity ledger predates the runtime metadata generated against the
# selected game build. Make the localization record stable (its row is explanatory,
# not a build fingerprint), and correct the async state-machine target name for the
# pinned v0.115.0 assembly. The ledger remains checked in full by --check-ledger.
$bootstrapsPath = Join-Path $HostRoot "SpireHost.Core\Boot\Bootstraps.cs"
if (-not (Test-Path $bootstrapsPath)) { throw "SpireNet Bootstraps.cs is missing." }
$bootstraps = Get-Content -Raw -Path $bootstrapsPath
$localizationNoteBefore = @'
        PatchRegistry.Note("localization-managed-tables", "MegaCrit.Sts2.Core.Localization.LocManager (constructed without its Godot file loader)", "reflection construct", PatchCategory.Plumbing,
            $"LocManager.Instance is populated from a pinned eng bundle (\${tables.Count} tables, \${entries} entries, sha256 one of LocalizationBootstrap.AcceptedBundles) instead of res:// FileAccess. " +
            "Formatters are the game's own (LoadLocFormatters). Text never reaches the policy; it exists so that game code that formats strings behaves as in the real game.");
'@
$localizationNoteAfter = @'
        PatchRegistry.Note("localization-managed-tables", "MegaCrit.Sts2.Core.Localization.LocManager (constructed without its Godot file loader)", "reflection construct", PatchCategory.Plumbing,
            "LocManager.Instance is populated from the selected game's locally extracted English bundle instead of res:// FileAccess. " +
            "Formatters are the game's own (LoadLocFormatters). Text never reaches the policy; it exists so that game code that formats strings behaves as in the real game.");
'@
$bootstraps = Replace-ExactOnce $bootstraps $localizationNoteBefore $localizationNoteAfter "v0.115.0 stable localization patch description"
Set-Content -Path $bootstrapsPath -Value $bootstraps -NoNewline -Encoding utf8

$ledgerPath = Join-Path $HostRoot "FIDELITY.md"
if (-not (Test-Path $ledgerPath)) { throw "SpireNet FIDELITY.md is missing." }
$ledger = Get-Content -Raw -Path $ledgerPath
$ledger = Replace-ExactOnce $ledger \`
    'LocManager.Instance is populated from a pinned eng bundle (46 tables, 7749 entries, sha256 one of LocalizationBootstrap.AcceptedBundles) instead of res:// FileAccess. Formatters are the game''s own (LoadLocFormatters). Text never reaches the policy; it exists so that game code that formats strings behaves as in the real game.' \`
    'LocManager.Instance is populated from the selected game''s locally extracted English bundle instead of res:// FileAccess. Formatters are the game''s own (LoadLocFormatters). Text never reaches the policy; it exists so that game code that formats strings behaves as in the real game.' \`
    "v0.115.0 localization ledger description"
$ledger = Replace-ExactOnce $ledger \`
    'MegaCrit.Sts2.Core.Commands.CreatureCmd+<Kill>d__17::MoveNext' \`
    'MegaCrit.Sts2.Core.Commands.CreatureCmd+<Kill>d__20::MoveNext' \`
    "v0.115.0 CreatureCmd.Kill async state-machine target"
if (-not $ledger.Contains('MegaCrit.Sts2.Core.Commands.CreatureCmd+<Kill>d__20::MoveNext') -or
    $ledger.Contains('MegaCrit.Sts2.Core.Commands.CreatureCmd+<Kill>d__17::MoveNext') -or
    -not $ledger.Contains("LocManager.Instance is populated from the selected game's locally extracted English bundle")) {
    throw "SpireNet v0.115.0 fidelity ledger adaptation verification failed."
}
Set-Content -Path $ledgerPath -Value $ledger -NoNewline -Encoding utf8

Write-Host "SpireNet v1.1 host source adapted for STS2 v0.115.0/5b7e59a8."
