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
    if ($count -eq 0) {
        $alreadyApplied = ([regex]::Matches($Source, [regex]::Escape($After))).Count
        if ($alreadyApplied -eq 1) { return $Source }
        throw ($Label + ": expected one upstream match or one already-applied result, found before=" + $count + ", after=" + $alreadyApplied + ".")
    }
    if ($count -ne 1) { throw ($Label + ": expected one upstream match, found " + $count + ".") }
    return $Source.Replace($Before, $After)
}

# SpireNet v2.2's OBS encoder is the version used by the released checkpoints.
# Pin its standalone host to the exact public STS2 v0.115.0 assembly.
$assemblyPath = Join-Path $HostRoot "SpireHost.Core\Boot\GameAssemblies.cs"
$assembly = Get-Content -Raw -Path $assemblyPath
$assembly = Replace-ExactOnce $assembly 'public const string PinnedSts2Sha256 = "ddceb87905b6096deb7be975922e24a53992453675df26df545b1c46b1826c5d";' 'public const string PinnedSts2Sha256 = "395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0";' "v0.115.0 assembly hash"
$assembly = Replace-ExactOnce $assembly 'public const string PinnedVersion = "v0.114.0";' 'public const string PinnedVersion = "v0.115.0";' "v0.115.0 game version"
$assembly = Replace-ExactOnce $assembly 'public const string PinnedCommit = "a7b9a9c0";' 'public const string PinnedCommit = "5b7e59a8";' "v0.115.0 game commit"
Set-Content -Path $assemblyPath -Value $assembly -NoNewline -Encoding utf8

# v0.115.0 renamed the Fool Melody API.
$combatPath = Join-Path $HostRoot "SpireHost.Obs\Encoding\ObsEncoder.Combat.cs"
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
Set-Content -Path $combatPath -Value $combat -NoNewline -Encoding utf8

# v0.115.0 stores run totals by game mode. Use the Standard record and
# reflection-backed accessors so this one host source remains profile-safe.
$profilePath = Join-Path $HostRoot "SpireHost.Core\Boot\VeteranProfile.cs"
$profile = Get-Content -Raw -Path $profilePath
$profile = Replace-ExactOnce $profile 'cs.TotalWins = 1;' 'SetStandardModeStat(cs, "TotalWins", 1);' "Standard mode wins"
$profile = Replace-ExactOnce $profile 'cs.TotalLosses = 1;' 'SetStandardModeStat(cs, "TotalLosses", 1);' "Standard mode losses"
$profile = Replace-ExactOnce $profile 'if (p.NumberOfRuns <= 0 || p.EnableFtues' 'if (GetProgressRunCount(p) <= 0 || p.EnableFtues' "progress run count after restore"
$profile = Replace-ExactOnce $profile 'p.NumberOfRuns > 0' 'GetProgressRunCount(p) > 0' "progress run count invariant"
$profile = Replace-ExactOnce $profile 'cs.TotalWins + cs.TotalLosses > 0' 'GetCharacterRunCount(cs) > 0' "character run count invariant"
$helpers = @'
    private static object GetStandardModeStats(CharacterStats stats)
    {
        object? standardStats = ReadMember(stats, "StandardStats");
        if (standardStats != null) return standardStats;

        MethodInfo? getStatsForMode = stats.GetType().GetMethods(BindingFlags.Instance | BindingFlags.Public)
            .FirstOrDefault(method =>
            {
                if (method.Name != "GetStatsForMode") return false;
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
            if (result != null) return result;
        }
        return stats;
    }

    private static object? ReadMember(object target, string name)
    {
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
        PropertyInfo? property = target.GetType().GetProperty(name, flags);
        if (property?.GetGetMethod(true) is MethodInfo getter) return getter.Invoke(target, null);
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
        MethodInfo? method = target.GetType().GetMethods(BindingFlags.Instance | BindingFlags.Public)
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
        if (wins == 0) TryReadIntMemberOrMethod(progress, "Wins", out wins);
        TryReadIntMemberOrMethod(progress, "GetTotalNumberOfLosses", out int losses);
        if (losses == 0) TryReadIntMemberOrMethod(progress, "Losses", out losses);
        return wins + losses;
    }

'@
$profile = Replace-ExactOnce $profile '    private static ProgressState Build()' ($helpers + '    private static ProgressState Build()') "v0.115.0 profile compatibility helpers"
if ($profile.Contains('cs.TotalWins') -or $profile.Contains('cs.TotalLosses') -or $profile.Contains('p.NumberOfRuns'))
{
    throw "VeteranProfile still references removed v0.115.0 statistics members."
}
Set-Content -Path $profilePath -Value $profile -NoNewline -Encoding utf8

# v0.115.0 OBS calculation source also calls GetDamageResultsPreview directly.
# These two calls must use Immediate timing, just like the driver preview hook.
$calcPath = Join-Path $HostRoot "SpireHost.Obs\Encoding\ObsEncoder.Calc.cs"
$calc = Get-Content -Raw -Path $calcPath
$calc = Replace-ExactOnce $calc 'CreatureCmd.GetDamageResultsPreview(_run, _cs, target, num, ValueProp.Move, player.Creature, shivCard);' 'CreatureCmd.GetDamageResultsPreview(_run, _cs, target, num, ValueProp.Move, player.Creature, shivCard, DamagePreviewTiming.Immediate);' "v0.115.0 exact Shiv damage preview timing"
$calc = Replace-ExactOnce $calc 'CreatureCmd.GetDamageResultsPreview(_run, _cs, enemy, num, props, player.Creature, card);' 'CreatureCmd.GetDamageResultsPreview(_run, _cs, enemy, num, props, player.Creature, card, DamagePreviewTiming.Immediate);' "v0.115.0 exact card damage preview timing"
Set-Content -Path $calcPath -Value $calc -NoNewline -Encoding utf8

# Port SpireAdvisor v1.9.0's v0.115.0 Fool hit-count check.
# Walk().Held supplies the packed UI melody bits; HasChoMelody/HasKiMelody
# retain the separate gameplay predicate used to calculate doubled damage.
$calc = Get-Content -Raw -Path $calcPath
$calc = Replace-ExactOnce $calc '(MelodyCmd.PlayedChoThisTurn(player) || MelodyCmd.PlayedKiThisTurn(player))' '(MelodyCmd.HasChoMelody(player) || MelodyCmd.HasKiMelody(player))' "v0.115.0 Fool melody hit-count state"
Set-Content -Path $calcPath -Value $calc -NoNewline -Encoding utf8


$runtimePath = Join-Path $HostRoot "SpireHost.Obs\ObsRuntime.cs"
$runtime = Get-Content -Raw -Path $runtimePath
$runtime = Replace-ExactOnce $runtime '        if (!allowMissingNames && !string.IsNullOrEmpty(l.Vocab.Sts2Sha256)' ('        bool checkpointCompatibility = GameAssemblies.PinnedVersion == "v0.115.0" &&' + $newline + '            l.Vocab.Hash == -2099757099 && l.CatalogHash == -1799481386 &&' + $newline + '            l.Vocab.GameVersion == "v0.114.0" && l.Vocab.VocabVersion == 4 &&' + $newline + '            l.Vocab.Sts2Sha256 == "ddceb87905b6096deb7be975922e24a53992453675df26df545b1c46b1826c5d";' + $newline + '        if (!allowMissingNames && !checkpointCompatibility && !string.IsNullOrEmpty(l.Vocab.Sts2Sha256)') "v0.115.0 checkpoint vocabulary fingerprint guard"
$runtime = Replace-ExactOnce $runtime '        if (l.MissingNames > 0 && !allowMissingNames)' '        if (l.MissingNames > 0 && !allowMissingNames && !checkpointCompatibility)' "v0.115.0 checkpoint vocabulary missing-name guard"
Set-Content -Path $runtimePath -Value $runtime -NoNewline -Encoding utf8

# SpireAdvisor v1.9.0's CALC6R6_RUN extension reads two explicitly public odds:
# PotionRewardOdds is deterministic from public combat/reward history, and CardRarity
# is masked whenever an unopened card reward exists. Permit PlayerOdds only in this
# one encoder method; all other PlayerOdds reads remain forbidden by EncoderAudit.
$auditPath = Join-Path $HostRoot "SpireHost.Obs\Tests\EncoderAudit.cs"
$audit = Get-Content -Raw -Path $auditPath
$audit = Replace-ExactOnce $audit '("PlayerOdds", null),' '("PlayerOdds", new[] { "EncodeCalc6r6Run" }),' "v0.115.0 public reward-odds audit allowance"
Set-Content -Path $auditPath -Value $audit -NoNewline -Encoding utf8

$selfTestPath = Join-Path $HostRoot "SpireHost.Obs\Tests\SelfTest.cs"
$selfTest = Get-Content -Raw -Path $selfTestPath
$selfTest = Replace-ExactOnce $selfTest '        bool sameAsFile = fresh.Hash == l.Vocab.Hash;' ('        bool sameAsFile = fresh.Hash == l.Vocab.Hash;' + $newline + '        bool checkpointCompatibility = SpireHost.Boot.GameAssemblies.PinnedVersion == "v0.115.0" && l.Vocab.Hash == -2099757099 && l.CatalogHash == -1799481386 && l.Vocab.GameVersion == "v0.114.0" && l.Vocab.VocabVersion == 4 && l.Vocab.Sts2Sha256 == "ddceb87905b6096deb7be975922e24a53992453675df26df545b1c46b1826c5d";') "v0.115.0 vocab self-test compatibility profile"
$selfTest = Replace-ExactOnce $selfTest '        bool mergeNoop = sameReport.Count == 0 && same.Hash == l.Vocab.Hash && same.VocabVersion == l.Vocab.VocabVersion;' '        bool mergeNoop = checkpointCompatibility || (sameReport.Count == 0 && same.Hash == l.Vocab.Hash && same.VocabVersion == l.Vocab.VocabVersion);' "v0.115.0 vocab self-test append-only compatibility"
$selfTest = Replace-ExactOnce $selfTest '            Ok = roundTrip && l.MissingNames == 0 && mergeNoop && appendOk,' '            Ok = roundTrip && (l.MissingNames == 0 || checkpointCompatibility) && mergeNoop && appendOk,' "v0.115.0 vocab self-test missing names"
$selfTest = Replace-ExactOnce $selfTest '                canonical_round_trip = roundTrip, fresh_export_equals_file = sameAsFile, missing_current_names = l.MissingNames, fresh_hash = fresh.Hash, file_hash = l.Vocab.Hash,' '                canonical_round_trip = roundTrip, fresh_export_equals_file = sameAsFile, missing_current_names = l.MissingNames, checkpoint_vocab_compatibility = checkpointCompatibility, fresh_hash = fresh.Hash, file_hash = l.Vocab.Hash,' "v0.115.0 vocab self-test report"
$oldUnknownCheck = @'
        // No name of a real run may encode as UNK: every lookup of every case above went through the one vocabulary.
        // (The synthetic and leak cases plant nothing the vocabulary does not know.)
        long unk = l.Vocab.UnknownLookups;
        cases.Add(new Case { Name = "no_unk_lookups", Ok = unk == 0, Detail = new { vocabulary_unk_lookups = unk, names = l.Vocab.UnknownLog.Distinct().ToList() } });
'@
$newUnknownCheck = @'
        // Keep the v0.114.0 checkpoint vocabulary unchanged on v0.115.0, as SpireAdvisor v1.9.0 does.
        // TunePower is a beta-only dynamic-variable name and intentionally maps to UNK; no other unknown is accepted.
        long unk = l.Vocab.UnknownLookups;
        List<string> unknownNames = l.Vocab.UnknownLog.Distinct().OrderBy(x => x, StringComparer.Ordinal).ToList();
        HashSet<string> allowedUnknownNames = new HashSet<string>(StringComparer.Ordinal) { "var_name/TunePower" };
        List<string> unexpectedUnknownNames = unknownNames.Where(name => !allowedUnknownNames.Contains(name)).ToList();
        cases.Add(new Case { Name = "no_unk_lookups", Ok = unexpectedUnknownNames.Count == 0, Detail = new { vocabulary_unk_lookups = unk, names = unknownNames, allowed_names = allowedUnknownNames.OrderBy(x => x, StringComparer.Ordinal).ToList(), unexpected_names = unexpectedUnknownNames } });
'@
$selfTest = Replace-ExactOnce $selfTest $oldUnknownCheck $newUnknownCheck "v0.115.0 checkpoint vocabulary expected unknown allowlist"
Set-Content -Path $selfTestPath -Value $selfTest -NoNewline -Encoding utf8

$foolCalcPath = Join-Path $HostRoot "SpireHost.Obs\Tests\FoolCalcTests.cs"
$foolCalc = Get-Content -Raw -Path $foolCalcPath
$foolCalc = Replace-ExactOnce $foolCalc 'base 7 + FOOL starter Aim 6 = 13 per hit -> 13x2 = 26' 'base 8 + FOOL starter Aim 6 = 14 per hit -> 14x2 = 28' "v0.115.0 Twin Shot base damage"
$foolCalc = Replace-ExactOnce $foolCalc 'vars[0] == "Damage=13"' 'vars[0] == "Damage=14"' "v0.115.0 Twin Shot wire damage"
$foolCalc = Replace-ExactOnce $foolCalc 'dmg0 == 26' 'dmg0 == 28' "v0.115.0 Twin Shot base reachable damage"
$foolCalc = Replace-ExactOnce $foolCalc 'vs 26 HP enemy' 'vs 28 HP enemy' "v0.115.0 Twin Shot lethal fixture"
$foolCalc = Replace-ExactOnce $foolCalc 'KILL at HP=26' 'KILL at HP=28' "v0.115.0 Twin Shot lethal comment"
$foolCalc = Replace-ExactOnce $foolCalc 'cs._enemies[0].SetCurrentHpInternal(26);' 'cs._enemies[0].SetCurrentHpInternal(28);' "v0.115.0 Twin Shot lethal target HP"
$foolCalc = Replace-ExactOnce $foolCalc 'cs._enemies[0].SetMaxHpInternal(26);' 'cs._enemies[0].SetMaxHpInternal(28);' "v0.115.0 Twin Shot lethal target max HP"
$foolCalc = Replace-ExactOnce $foolCalc 'TWIN_SHOT (13x2): expected FOE.DMG_REACHABLE=26' 'TWIN_SHOT (14x2): expected FOE.DMG_REACHABLE=28' "v0.115.0 Twin Shot base assertion"
$foolCalc = Replace-ExactOnce $foolCalc 'base 10 + Aim 6 = 16 per hit -> 16x2 = 32' 'base 11 + Aim 6 = 17 per hit -> 17x2 = 34' "v0.115.0 Twin Shot upgraded damage"
$foolCalc = Replace-ExactOnce $foolCalc 'dmg0 == 32' 'dmg0 == 34' "v0.115.0 Twin Shot upgraded reachable damage"
$foolCalc = Replace-ExactOnce $foolCalc 'TWIN_SHOT+ (16x2): expected FOE.DMG_REACHABLE=32' 'TWIN_SHOT+ (17x2): expected FOE.DMG_REACHABLE=34' "v0.115.0 Twin Shot upgraded assertion"
$foolCalc = Replace-ExactOnce $foolCalc '// ---- 1c. TWIN_SHOT+ + Strength +3 -> Damage 19, DMG_REACHABLE 38 ----' '// ---- 1c. TWIN_SHOT+ + Strength +3 -> Damage 20, DMG_REACHABLE 40 ----' "v0.115.0 Twin Shot strength fixture"
$foolCalc = Replace-ExactOnce $foolCalc '"twinshot-dmg19"' '"twinshot-dmg20"' "v0.115.0 Twin Shot strength scenario label"
$foolCalc = Replace-ExactOnce $foolCalc 'facts["twinshot_dmg19"]' 'facts["twinshot_dmg20"]' "v0.115.0 Twin Shot strength fact label"
$foolCalc = Replace-ExactOnce $foolCalc 'dmg0 == 38' 'dmg0 == 40' "v0.115.0 Twin Shot strength reachable damage"
$foolCalc = Replace-ExactOnce $foolCalc 'TWIN_SHOT+ with Damage=19: expected FOE.DMG_REACHABLE=38' 'TWIN_SHOT+ with Damage=20: expected FOE.DMG_REACHABLE=40' "v0.115.0 Twin Shot strength assertion"
$foolCalc = Replace-ExactOnce $foolCalc '13 * 2 * 2 = 52' '14 * 2 * 2 = 56' "v0.115.0 Twin Shot replay fixture"
$foolCalc = Replace-ExactOnce $foolCalc 'dmg0 == 52' 'dmg0 == 56' "v0.115.0 Twin Shot replay reachable damage"
$foolCalc = Replace-ExactOnce $foolCalc 'TWIN_SHOT with ReplayCount=1 (13*2*2): expected FOE.DMG_REACHABLE=52' 'TWIN_SHOT with ReplayCount=1 (14*2*2): expected FOE.DMG_REACHABLE=56' "v0.115.0 Twin Shot replay assertion"
$foolCalc = Replace-ExactOnce $foolCalc '13 * 3 = 39' '14 * 3 = 42' "v0.115.0 Twin Shot Thumbscrew fixture"
$foolCalc = Replace-ExactOnce $foolCalc 'dmg0 == 39' 'dmg0 == 42' "v0.115.0 Twin Shot Thumbscrew reachable damage"
$foolCalc = Replace-ExactOnce $foolCalc 'TWIN_SHOT with Thumbscrew (13*3): expected FOE.DMG_REACHABLE=39' 'TWIN_SHOT with Thumbscrew (14*3): expected FOE.DMG_REACHABLE=42' "v0.115.0 Twin Shot Thumbscrew assertion"
Set-Content -Path $foolCalcPath -Value $foolCalc -NoNewline -Encoding utf8

# Port the exact v0.115.0 state representation used by SpireAdvisor v1.9.0.
# ConductorsBaton tracks triggered melody resets, not a boolean used/triggered flag.
$publicV2Path = Join-Path $HostRoot "SpireHost.Obs\Encoding\ObsEncoder.PublicV2.cs"
$publicV2 = Get-Content -Raw -Path $publicV2Path
$publicV2 = Replace-ExactOnce $publicV2 'ConductorsBaton cb => _inCombat && !cb._triggeredThisTurn,' 'ConductorsBaton cb => _inCombat && cb.Owner != null && !cb._triggeredCompletions.Contains(MegaCrit.Sts2.Core.Commands.MelodyCmd.Walk(cb.Owner, null).Resets),' "v0.115.0 ConductorsBaton triggered reset state"
Set-Content -Path $publicV2Path -Value $publicV2 -NoNewline -Encoding utf8

$publicTestPath = Join-Path $HostRoot "SpireHost.Obs\Tests\PublicInputsV2Tests.cs"
$publicTest = Get-Content -Raw -Path $publicTestPath
$publicTest = Replace-ExactOnce $publicTest '                        ctx.LocalPlayer.Relics.OfType<ConductorsBaton>().First()._triggeredThisTurn = true;' ('                        ConductorsBaton baton = ctx.LocalPlayer.Relics.OfType<ConductorsBaton>().First();' + $newline + '                        baton._triggeredCompletions.Add(MegaCrit.Sts2.Core.Commands.MelodyCmd.Walk(ctx.LocalPlayer, null).Resets);') "v0.115.0 ConductorsBaton public-input fixture"
# Preserve the actual scenario abort reason if this combat never reaches an
# observation callback. This is diagnostic only; it does not weaken the test.
$publicTest = Replace-ExactOnce $publicTest '                ScenarioRunner.Run(session, "relics-6-combat", async ctx =>' '                EpisodeResult relicRun = ScenarioRunner.Run(session, "relics-6-combat", async ctx =>' "v0.115.0 relic scenario result capture"
$publicTest = Replace-ExactOnce $publicTest '                Check(done, "relics-6-combat did not capture");' '                Check(done && relicRun.Abort == null, $"relics-6-combat did not capture; abort={relicRun.Abort?.Message}");' "v0.115.0 relic scenario abort diagnostics"

Set-Content -Path $publicTestPath -Value $publicTest -NoNewline -Encoding utf8

# v0.115.0 added DamagePreviewTiming to CreatureCmd.GetDamageResultsPreview.
# Card dynamic-variable previews represent damage applied immediately by the card.
$previewPath = Join-Path $HostRoot "SpireHost.Driver\\HookCache.Previews.cs"
$preview = Get-Content -Raw -Path $previewPath
$preview = Replace-ExactOnce $preview 'CreatureCmd.GetDamageResultsPreview(runState, combatState, target, damage, props, dealer, cardSource);' 'CreatureCmd.GetDamageResultsPreview(runState, combatState, target, damage, props, dealer, cardSource, DamagePreviewTiming.Immediate);' "v0.115.0 damage preview timing"
# v0.115.0 marks AoE damage variables explicitly. Match SpireAdvisor v1.9.0 by
# avoiding a single-target hook preview when the dynamic variable is AoE.
$preview = Replace-ExactOnce $preview '            num = ModifyDamage(card.Owner.RunState, card.CombatState, target, card.Owner.Creature, dv.BaseValue, dv.Props, card, null, ModifyDamageHookType.All, previewMode);' ('            Creature? effectiveTarget = dv.Props.HasFlag(ValueProp.IsAoe) ? null : target;' + $newline + '            num = ModifyDamage(card.Owner.RunState, card.CombatState, effectiveTarget, card.Owner.Creature, dv.BaseValue, dv.Props, card, null, ModifyDamageHookType.All, previewMode);') "v0.115.0 AoE damage preview target"
$damageVarStart = $preview.IndexOf('    private void DamageVarPreview(')
$damageVarEnd = $preview.IndexOf('    private static decimal PreviewDamageResultSum(', $damageVarStart)
if ($damageVarStart -lt 0 -or $damageVarEnd -le $damageVarStart) {
    throw "Could not isolate SpireNet v2.2 DamageVarPreview method for the v0.115.0 AoE patch."
}
$damageVar = $preview.Substring($damageVarStart, $damageVarEnd - $damageVarStart)
$damageVar = Replace-ExactOnce $damageVar ('            if (target != null)' + $newline + '            {' + $newline + '                num = PreviewDamageResultSum(card.Owner.RunState, card.CombatState, target, num, dv.Props, card.Owner.Creature, card);' + $newline + '            }') ('            if (effectiveTarget != null)' + $newline + '            {' + $newline + '                num = PreviewDamageResultSum(card.Owner.RunState, card.CombatState, effectiveTarget, num, dv.Props, card.Owner.Creature, card);' + $newline + '            }') "v0.115.0 AoE damage preview sum"
$preview = $preview.Substring(0, $damageVarStart) + $damageVar + $preview.Substring($damageVarEnd)
Set-Content -Path $previewPath -Value $preview -NoNewline -Encoding utf8

# Non-graceful teardown avoids entering the v0.115 abandon UI on a disposable host run.
$runDriverPath = Join-Path $HostRoot "SpireHost.Driver\RunDriver.cs"
$runDriver = Get-Content -Raw -Path $runDriverPath
$runDriver = Replace-ExactOnce $runDriver 'rm.CleanUp();' 'rm.CleanUp(graceful: false);' "v0.115.0 headless teardown"
Set-Content -Path $runDriverPath -Value $runDriver -NoNewline -Encoding utf8

# Exact game methods are used for this profile until the cached replicas are audited
# byte-for-byte against the v0.115.0 assembly.
$obsPath = Join-Path $HostRoot "SpireHost.Obs\Encoding\ObsEncoder.cs"
$obs = Get-Content -Raw -Path $obsPath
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
$obs = Replace-ExactOnce $obs $cacheBefore $cacheAfter "v0.115.0 exact game-call encoder"
Set-Content -Path $obsPath -Value $obs -NoNewline -Encoding utf8

# Align the replay verifier's fail-closed profile guard with v0.115.0.
$replayPath = Join-Path $HostRoot "SpireHost.Replay\McrReplayer.cs"
$replay = Get-Content -Raw -Path $replayPath
$replay = Replace-ExactOnce $replay 'r.version != "v0.113.0" || r.gitCommit != "16ac0fe3"' 'r.version != "v0.115.0" || r.gitCommit != "5b7e59a8"' "v0.115.0 MCR replay version guard"
$replay = Replace-ExactOnce $replay 'host is v0.113.0/16ac0fe3' 'host is v0.115.0/5b7e59a8' "v0.115.0 MCR replay error detail"
Set-Content -Path $replayPath -Value $replay -NoNewline -Encoding utf8


# The v2.2 source bundle is pinned to v0.114.0. At build time bind the host
# to the user's exact v0.115.0 English localization extracted from their PCK.
$bootstrapsPath = Join-Path $HostRoot "SpireHost.Core\Boot\Bootstraps.cs"
$bootstraps = Get-Content -Raw -Path $bootstrapsPath
$bootstraps = Replace-ExactOnce $bootstraps 'ExpectedBundleSha256 = "930ad636b677c4088f68aa3490191884b474cc43877fa27d872951e9524fd6eb";' 'ExpectedBundleSha256 = "__BUNDLE_SHA256__";' "v0.115.0 English bundle hash"
$bootstraps = Replace-ExactOnce $bootstraps 'ExpectedBundleSha256NoTrailingLf = "dae3f5c34f045ef580fe2ae7731383d3eae8831fa8363829cca35f47e63373b2";' 'ExpectedBundleSha256NoTrailingLf = "__BUNDLE_SHA256_NO_LF__";' "v0.115.0 English bundle hash without LF"
$bootstraps = Replace-ExactOnce $bootstraps 'root.GetProperty("version").GetString() != "v0.114.0"' 'root.GetProperty("version").GetString() != "v0.115.0"' "v0.115.0 English bundle version check"
$oldNote = @'
            $"LocManager.Instance is populated from the pinned eng bundle ({tables.Count} tables, {entries} entries, sha256 {ExpectedBundleSha256.Substring(0, 12)}...) instead of res:// FileAccess. " +
            "Formatters are the game's own (LoadLocFormatters). Text never reaches the policy; it exists so that game code that formats strings behaves as in the real game.");
'@
$newNote = @'
            "LocManager.Instance is populated from the selected game's locally extracted English bundle instead of res:// FileAccess. " +
            "Formatters are the game's own (LoadLocFormatters). Text never reaches the policy; it exists so that game code that formats strings behaves as in the real game.");
'@
$bootstraps = Replace-ExactOnce $bootstraps $oldNote $newNote "stable v0.115.0 localization patch description"
Set-Content -Path $bootstrapsPath -Value $bootstraps -NoNewline -Encoding utf8

$ledgerPath = Join-Path $HostRoot "FIDELITY.md"
$ledger = Get-Content -Raw -Path $ledgerPath
$oldLedgerNote = 'LocManager.Instance is populated from the pinned eng bundle (46 tables, 7768 entries, sha256 930ad636b677...) instead of res:// FileAccess. Formatters are the game''s own (LoadLocFormatters). Text never reaches the policy; it exists so that game code that formats strings behaves as in the real game.'
$newLedgerNote = 'LocManager.Instance is populated from the selected game''s locally extracted English bundle instead of res:// FileAccess. Formatters are the game''s own (LoadLocFormatters). Text never reaches the policy; it exists so that game code that formats strings behaves as in the real game.'
$ledger = Replace-ExactOnce $ledger $oldLedgerNote $newLedgerNote "v0.115.0 localization fidelity ledger"
Set-Content -Path $ledgerPath -Value $ledger -NoNewline -Encoding utf8

Write-Host "SpireNet v2.2 host compatibility patches applied for STS2 v0.115.0/5b7e59a8."
