using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Entities.Orbs;
using MegaCrit.Sts2.Core.Entities.FoolArrows;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Rooms;
using SpireHost.Driver;

namespace SpireHost.Search;

/// <summary>
/// Compares the reconstructed game-engine state to the read-only Scry snapshot.
/// The comparison deliberately fails closed on absent fields or incomplete lists.
/// RNG stream internals are not exposed by Scry and are reported as inferred from
/// deterministic checkpoint replay rather than claimed as independently observed.
/// </summary>
internal static class ShadowLiveStateMatcher
{
    internal const string JugglingCounterKey = "juggling_attacks_played_this_turn";

    internal static int? ReadJugglingCounter(PowerModel power)
    {
        if (power.GetType().FullName != "MegaCrit.Sts2.Core.Models.Powers.JugglingPower") return null;
        try
        {
            var data = typeof(PowerModel).GetField("_internalData",
                System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic)?.GetValue(power);
            return data?.GetType().GetField("attacksPlayedThisTurn")?.GetValue(data) is int count && count >= 0
                ? count : null;
        }
        catch (System.Reflection.TargetException) { return null; }
        catch (MemberAccessException) { return null; }
    }

    private static void CompareFoolArrowSlots(JsonNode? node, IReadOnlyList<ArrowSlot> actual, List<string> mismatches, ref int compared)
    {
        const string label = "player.arrow_slots";
        if (node is not JsonArray expected || expected.Count > 4096)
        {
            mismatches.Add(label + " missing or invalid");
            return;
        }
        if (expected.Count != actual.Count)
            mismatches.Add(label + ".count: expected " + expected.Count + ", host " + actual.Count);
        else compared++;
        for (int i = 0; i < expected.Count; i++)
        {
            string item = label + "[" + i + "]";
            if (expected[i] is not JsonValue statusNode || !statusNode.TryGetValue(out string? status) ||
                (status != "retrieved" && status != "away"))
            {
                mismatches.Add(item + " missing or invalid");
                continue;
            }
            if (i >= actual.Count) continue;
            string? actualStatus = actual[i].Status switch
            {
                ArrowStatus.Retrieved => "retrieved",
                ArrowStatus.Away => "away",
                _ => null
            };
            if (status != actualStatus)
                mismatches.Add(item + ": expected " + status + ", host " + (actualStatus ?? "unknown"));
            else compared++;
        }
    }

    public static (bool Matched, string Detail, int ComparedFields) Compare(RunContext ctx, JsonObject expected)
    {
        if (ctx.SeatCount != 1)
            return (false, "Multiplayer projection requires an explicit restored seat.", 0);
        return ComparePlayer(ctx.Run, ctx.CombatManager, expected, ctx.LocalPlayer);
    }

    internal static (bool Matched, string Detail, int ComparedFields) CompareForSeat(
        RunContext ctx, JsonObject expected, int seat, ulong restoredNetId)
    {
        Player player;
        try { player = ShadowDecisionSnapshot.ResolveRestoredSeat(ctx, seat, restoredNetId); }
        catch (InvalidOperationException) { return (false, "Restored local seat identity is not proven.", 0); }
        return CompareTeamPlayer(ctx.Run, ctx.CombatManager, expected, seat, player);
    }

    // The game's own MCR replayer obtains a RunState without a RunDriver.
    internal static (bool Matched, string Detail, int ComparedFields) CompareReplayPrefix(
        RunState run, JsonObject expected, int seat, ulong restoredId)
    {
        if (run.Players.Count < 2 || run.Players.Count > 4 || seat < 0 || seat >= run.Players.Count ||
            run.Players.Select(p=>p.NetId).Distinct().Count()!=run.Players.Count ||
            run.Players[seat].NetId!=restoredId)
            return (false,"Restored replay seat identity is not proven.",0);
        return CompareTeamPlayer(run, CombatManager.Instance, expected, seat, run.Players[seat]);
    }

    private static (bool Matched, string Detail, int ComparedFields) CompareTeamPlayer(
        RunState run, CombatManager manager, JsonObject expected, int seat, Player player)
    {
        // Independently observed seat-indexed metrics accompany the full
        // local projection. This still does not attest teammate piles/powers
        // or RNG; those require exact observed replay and further parity.
        List<string> errors = new List<string>();
        int compared = 0;
        CheckInt(expected, "projected_seat", seat, errors, ref compared);
        if (expected["seat_metrics"] is not JsonArray metrics || metrics.Count != run.Players.Count)
            errors.Add("Complete ordered team metrics are missing.");
        else
        {
            for (int i = 0; i < run.Players.Count; i++)
            {
                Player peer = run.Players[i];
                var pcs = peer.PlayerCombatState;
                string prefix = "seat_metrics[" + i + "].";
                if (pcs == null || metrics[i] is not JsonObject row)
                {
                    errors.Add(prefix + "state missing");
                    continue;
                }
                CheckInt(row, "seat", i, prefix + "seat", errors, ref compared);
                CheckInt(row, "current_hp", peer.Creature.CurrentHp, prefix + "current_hp", errors, ref compared);
                CheckInt(row, "max_hp", peer.Creature.MaxHp, prefix + "max_hp", errors, ref compared);
                CheckInt(row, "block", peer.Creature.Block, prefix + "block", errors, ref compared);
                CheckInt(row, "energy", pcs.Energy, prefix + "energy", errors, ref compared);
                CheckInt(row, "max_energy", peer.MaxEnergy, prefix + "max_energy", errors, ref compared);
                CheckInt(row, "stars", pcs.Stars, prefix + "stars", errors, ref compared);
            }
        }
        if (errors.Count != 0) return (false, string.Join("; ", errors), compared);
        var local = ComparePlayer(run, manager, expected, player);
        return (local.Matched, local.Detail, compared + local.ComparedFields);
    }

    private static (bool Matched, string Detail, int ComparedFields) ComparePlayer(
        RunState run, CombatManager manager, JsonObject expected, Player player)
    {
        List<string> mismatches = new List<string>();
        int compared = 0;
        bool ostyUnobserved = false;
        if (run.CurrentRoom is not CombatRoom room || !manager.IsInProgress)
        {
            return (false, "The restored host is not in an active combat room.", 0);
        }

        var combat = room.CombatState;
        var pcs = player.PlayerCombatState;
        if (pcs == null)
        {
            return (false, "The reconstructed player has no PlayerCombatState.", 0);
        }

        CheckInt(expected, "round_number", combat.RoundNumber, mismatches, ref compared);
        CheckInt(expected, "current_side", (int)combat.CurrentSide, mismatches, ref compared);

        bool isDefect = player.Character.Id.Entry is "DEFECT" or "THE_DEFECT";
        bool orbQueueCompared = false;
        bool isFool = player.Character.Id.Entry is "FOOL" or "THE_FOOL";
        bool arrowSlotsCompared = false;
        if (expected["player"] is not JsonObject expectedPlayer)
        {
            mismatches.Add("player object missing");
        }
        else
        {
            CheckInt(expectedPlayer, "energy", pcs.Energy, mismatches, ref compared);
            CheckInt(expectedPlayer, "max_energy", player.MaxEnergy, mismatches, ref compared);
            CheckInt(expectedPlayer, "stars", pcs.Stars, mismatches, ref compared);
            CheckInt(expectedPlayer, "current_hp", player.Creature.CurrentHp, mismatches, ref compared);
            CheckInt(expectedPlayer, "max_hp", player.Creature.MaxHp, mismatches, ref compared);
            CheckInt(expectedPlayer, "block", player.Creature.Block, mismatches, ref compared);
            ComparePowers(expectedPlayer["powers"], player.Creature.Powers, "player.powers", mismatches, ref compared);
            // Only compare a complete independently observed orb queue; an
            // unavailable native accessor leaves replay-only evidence.
            if (isDefect && expectedPlayer.ContainsKey("orb_queue"))
            {
                CompareOrbQueue(expectedPlayer["orb_queue"], pcs.OrbQueue, mismatches, ref compared);
                orbQueueCompared = true;
            }
            if (isFool && expectedPlayer.ContainsKey("arrow_slots"))
            {
                CompareFoolArrowSlots(expectedPlayer["arrow_slots"], pcs.Arrows, mismatches, ref compared);
                arrowSlotsCompared = true;
            }
            if (player.Character.Id.Entry is "NECROBINDER" or "THE_NECROBINDER")
            {
                ostyUnobserved = expectedPlayer["osty"] is JsonObject ostyItem && ReadBool(ostyItem, "observed") == false && !ostyItem.ContainsKey("present");
                CompareOsty(expectedPlayer["osty"], player, mismatches, ref compared);
            }
        }

        if (expected["enemies"] is not JsonArray expectedEnemies)
        {
            mismatches.Add("enemies array missing");
        }
        else
        {
            List<Creature> actualEnemies = combat.Enemies.Where(enemy => enemy.IsAlive).ToList();
            if (actualEnemies.Count != expectedEnemies.Count)
            {
                mismatches.Add("enemy count: expected " + expectedEnemies.Count + ", host " + actualEnemies.Count);
            }
            int count = Math.Min(actualEnemies.Count, expectedEnemies.Count);
            for (int i = 0; i < count; i++)
            {
                if (expectedEnemies[i] is not JsonObject item)
                {
                    mismatches.Add("enemies[" + i + "] is not an object");
                    continue;
                }
                Creature enemy = actualEnemies[i];
                string prefix = "enemies[" + i + "]";
                CheckString(item, "model_id", enemy.ModelId.Entry, prefix + ".model_id", mismatches, ref compared);
                CheckString(item, "next_move_id", enemy.Monster?.NextMove?.StateId, prefix + ".next_move_id", mismatches, ref compared);
                CheckInt(item, "current_hp", enemy.CurrentHp, prefix + ".current_hp", mismatches, ref compared);
                CheckInt(item, "max_hp", enemy.MaxHp, prefix + ".max_hp", mismatches, ref compared);
                CheckInt(item, "block", enemy.Block, prefix + ".block", mismatches, ref compared);
                ComparePowers(item["powers"], enemy.Powers, prefix + ".powers", mismatches, ref compared);
            }
        }

        if (expected["piles"] is not JsonObject piles)
        {
            mismatches.Add("piles object missing");
        }
        else
        {
            CompareCards(piles["hand"], pcs.Hand.Cards, "piles.hand", mismatches, ref compared);
            CompareCards(piles["draw"], pcs.DrawPile.Cards, "piles.draw", mismatches, ref compared);
            CompareCards(piles["discard"], pcs.DiscardPile.Cards, "piles.discard", mismatches, ref compared);
            CompareCards(piles["play"], pcs.PlayPile.Cards, "piles.play", mismatches, ref compared);
            CompareCards(piles["exhaust"], pcs.ExhaustPile.Cards, "piles.exhaust", mismatches, ref compared);
        }

        CompareRelics(expected["relics"], player.Relics, mismatches, ref compared);
        ComparePotions(expected["potion_slots"], player.PotionSlots, mismatches, ref compared);

        if (mismatches.Count > 0)
        {
            string detail = string.Join("; ", mismatches.Take(24));
            if (mismatches.Count > 24) detail += "; +" + (mismatches.Count - 24) + " additional mismatches";
            return (false, detail, compared);
        }

        return (true,
            "Matched " + compared + " live combat fields, including ordered piles, modifiers, powers, relics, potions and enemy intents. RNG streams were replayed from the saved checkpoint but are not independently readable through Scry." +
            (isDefect ? (orbQueueCompared
                ? " Defect orb capacity and ordered identities matched; mutable orb charges were not independently observed."
                : " Defect orb queue unavailable for independent comparison; replayed state only.") : "") +
            (ostyUnobserved ? " Local Osty state was not independently observed; its state is inferred from replay." : "") +
            (isFool ? (arrowSlotsCompared
                ? " Fool ordered arrow slots matched; melody history, impale counters and associations are inferred from replay."
                : " Fool arrow slots unavailable for independent comparison; replayed state only.") : ""),
            compared);
    }

    private static void CompareOrbQueue(JsonNode? node, OrbQueue actual, List<string> mismatches, ref int compared)
    {
        const string label = "player.orb_queue";
        if (node is not JsonObject expected)
        {
            mismatches.Add(label + " missing or invalid");
            return;
        }
        int? capacity = ReadInt(expected, "capacity");
        if (!capacity.HasValue || capacity.Value < 0 || capacity.Value > OrbQueue.maxCapacity)
            mismatches.Add(label + ".capacity missing or invalid");
        else
            CheckInt(expected, "capacity", actual.Capacity, label + ".capacity", mismatches, ref compared);
        if (expected["ids"] is not JsonArray ids)
        {
            mismatches.Add(label + ".ids missing or invalid");
            return;
        }
        if (capacity.HasValue && ids.Count > capacity.Value)
            mismatches.Add(label + ".ids exceeds capacity");
        IReadOnlyList<OrbModel> orbs = actual.Orbs;
        if (ids.Count != orbs.Count)
            mismatches.Add(label + ".count: expected " + ids.Count + ", host " + orbs.Count);
        else
            compared++;
        for (int i = 0; i < ids.Count; i++)
        {
            string item = label + ".ids[" + i + "]";
            if (ids[i] is not JsonValue idNode || !idNode.TryGetValue(out string? id) || string.IsNullOrWhiteSpace(id))
            {
                mismatches.Add(item + " missing or invalid");
                continue;
            }
            if (i >= orbs.Count) continue;
            string actualId = orbs[i].Id.Entry;
            if (!string.Equals(id, actualId, StringComparison.Ordinal))
                mismatches.Add(item + ": expected " + id + ", host " + actualId);
            else compared++;
        }
    }

    private static void CompareOsty(JsonNode? node, Player player, List<string> mismatches, ref int compared)
    {
        if (node is not JsonObject item)
        {
            mismatches.Add("player.osty object missing");
            return;
        }
        if (ReadBool(item, "observed") == false)
        {
            if (item.ContainsKey("present")) mismatches.Add("player.osty contradictory observation");
            return; // Reader explicitly reports the class field unavailable; never equate that to absence.
        }
        Creature? osty = player.Osty;
        CheckBool(item, "present", osty != null, "player.osty.present", mismatches, ref compared);
        if (ReadBool(item, "present") != true || osty == null) return;
        if (!ReferenceEquals(osty.PetOwner, player))
            mismatches.Add("player.osty ownership mismatch");
        CheckInt(item, "current_hp", osty.CurrentHp, "player.osty.current_hp", mismatches, ref compared);
        CheckInt(item, "max_hp", osty.MaxHp, "player.osty.max_hp", mismatches, ref compared);
        CheckInt(item, "block", osty.Block, "player.osty.block", mismatches, ref compared);
        ComparePowers(item["powers"], osty.Powers, "player.osty.powers", mismatches, ref compared);
    }

    private static void ComparePowers(
        JsonNode? node,
        IReadOnlyList<PowerModel> actual,
        string label,
        List<string> mismatches,
        ref int compared)
    {
        if (node is not JsonArray expected)
        {
            mismatches.Add(label + " array missing");
            return;
        }
        if (expected.Count != actual.Count)
            mismatches.Add(label + " count: expected " + expected.Count + ", host " + actual.Count);
        int count = Math.Min(expected.Count, actual.Count);
        for (int i = 0; i < count; i++)
        {
            if (expected[i] is not JsonObject item)
            {
                mismatches.Add(label + "[" + i + "] is not an object");
                continue;
            }
            CheckString(item, "id", actual[i].Id.Entry, label + "[" + i + "].id", mismatches, ref compared);
            CheckInt(item, "amount", actual[i].Amount, label + "[" + i + "].amount", mismatches, ref compared);
            if (actual[i].Id.Entry == "JUGGLING_POWER" || item.ContainsKey(JugglingCounterKey))
            {
                const string key = JugglingCounterKey;
                string path = label + "[" + i + "]." + key;
                if (ReadJugglingCounter(actual[i]) is not int attacks)
                    mismatches.Add(path + " unavailable in host");
                else
                    CheckInt(item, key, attacks, path, mismatches, ref compared);
            }
            // The lifecycle flag is optional in Scry. Compare it only when observed.
            bool? expectedTick = ReadBool(item, "skip_next_duration_tick");
            if (expectedTick.HasValue)
                CheckBool(item, "skip_next_duration_tick", actual[i].SkipNextDurationTick, label + "[" + i + "].skip_next_duration_tick", mismatches, ref compared);
        }
    }

    private static void CompareCards(
        JsonNode? node,
        IReadOnlyList<CardModel> actual,
        string label,
        List<string> mismatches,
        ref int compared)
    {
        if (node is not JsonArray expected)
        {
            mismatches.Add(label + " array missing");
            return;
        }
        if (expected.Count != actual.Count)
            mismatches.Add(label + " count: expected " + expected.Count + ", host " + actual.Count);
        int count = Math.Min(expected.Count, actual.Count);
        for (int i = 0; i < count; i++)
        {
            if (expected[i] is not JsonObject item)
            {
                mismatches.Add(label + "[" + i + "] is not an object");
                continue;
            }
            CardModel card = actual[i];
            string prefix = label + "[" + i + "]";
            CheckString(item, "id", card.Id.Entry, prefix + ".id", mismatches, ref compared);
            CheckInt(item, "upgrade_level", card.CurrentUpgradeLevel, prefix + ".upgrade_level", mismatches, ref compared);
            CheckString(item, "enchantment", card.Enchantment?.Id.Entry, prefix + ".enchantment", mismatches, ref compared);
            CheckString(item, "affliction", card.Affliction?.Id.Entry, prefix + ".affliction", mismatches, ref compared);
            CheckInt(item, "enchantment_amount", card.Enchantment?.Amount ?? 0, prefix + ".enchantment_amount", mismatches, ref compared);
            CheckInt(item, "enchantment_status", card.Enchantment == null ? 0 : (int)card.Enchantment.Status, prefix + ".enchantment_status", mismatches, ref compared);
            CheckInt(item, "affliction_amount", card.Affliction?.Amount ?? 0, prefix + ".affliction_amount", mismatches, ref compared);
            CheckBool(item, "costs_x", card.EnergyCost.CostsX, prefix + ".costs_x", mismatches, ref compared);
            // Scry includes local cost modifiers (e.g. Rocket Punch), not global hooks.
            // Keep negative game cost sentinels normalized to zero as in getCurrentCost().
            // Apply the same normalization before comparing the reconstructed host state.
            CheckInt(item, "current_cost", Math.Max(0, (int)card.EnergyCost.GetWithModifiers(CostModifiers.Local)), prefix + ".current_cost", mismatches, ref compared);
            CheckInt(item, "default_cost", card.EnergyCost.Canonical, prefix + ".default_cost", mismatches, ref compared);
            // Per-card counters exclude enchantment/global hooks. Check ordered instances, not aggregated IDs.
            if (item.ContainsKey("base_replay_count"))
                CheckInt(item, "base_replay_count", card.BaseReplayCount, prefix + ".base_replay_count", mismatches, ref compared);
            if (card.Id.Entry == "GENETIC_ALGORITHM" || item.ContainsKey("genetic_current_block") || item.ContainsKey("genetic_increased_block"))
            {
                if (card.Id.Entry != "GENETIC_ALGORITHM" ||
                    card is not MegaCrit.Sts2.Core.Models.Cards.GeneticAlgorithm genetic ||
                    genetic.CurrentBlock < 1 || genetic.IncreasedBlock < 0)
                {
                    mismatches.Add(prefix + ".genetic block unavailable or invalid in host");
                }
                else
                {
                    CheckInt(item, "genetic_current_block", genetic.CurrentBlock, prefix + ".genetic_current_block", mismatches, ref compared);
                    CheckInt(item, "genetic_increased_block", genetic.IncreasedBlock, prefix + ".genetic_increased_block", mismatches, ref compared);
                }
            }
            if (item.ContainsKey("extra_replay_this_turn"))
                CheckInt(item, "extra_replay_this_turn", card.ExtraReplayThisTurn, prefix + ".extra_replay_this_turn", mismatches, ref compared);
            // Additional Regent observations are compared when present, not
            // replaced with zero when the native lazy/unreadable field is absent.
            if (item.ContainsKey("base_star_cost"))
                CheckInt(item, "base_star_cost", card.BaseStarCost, prefix + ".base_star_cost", mismatches, ref compared);
            if (item.ContainsKey("local_star_cost"))
                CheckInt(item, "local_star_cost", card.CurrentStarCost, prefix + ".local_star_cost", mismatches, ref compared);
            if (item.ContainsKey("last_stars_spent"))
                CheckInt(item, "last_stars_spent", card.LastStarsSpent, prefix + ".last_stars_spent", mismatches, ref compared);
            if (item.ContainsKey("forge_damage"))
                CheckObservedForgeInt(item, "forge_damage", card, "_currentDamage", prefix, mismatches, ref compared);
            if (item.ContainsKey("forge_repeats"))
                CheckObservedForgeInt(item, "forge_repeats", card, "_currentRepeats", prefix, mismatches, ref compared);
        }
    }

    private static int ReadRelicStackCount(RelicModel relic)
    {
        object? value = relic.GetType().GetProperty("StackCount")?.GetValue(relic);
        if (value is int count) return count;
        if (value is IConvertible) return Convert.ToInt32(value);
        return -1;
    }

    // The pinned concrete Ironclad relics maintain these flags independently
    // of Status/StackCount. Reflection reads the exact backing bool only.
    internal static (string? Key, bool? Value) ObserveIroncladRelicFlag(RelicModel relic)
    {
        (string? key, string? field) = relic.Id.Entry switch
        {
            "DEMON_TONGUE" => ("demon_tongue_triggered_this_turn", "_triggeredThisTurn"),
            "RUINED_HELMET" => ("ruined_helmet_used_this_combat", "_usedThisCombat"),
            "RED_SKULL" => ("red_skull_strength_applied", "_strengthApplied"),
            _ => ((string?)null, (string?)null)
        };
        if (key == null || field == null) return (null, null);
        try
        {
            var member = relic.GetType().GetField(field, System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
            if (member?.GetValue(relic) is bool value) return (key, value);
        }
        catch { }
        return (key, null);
    }

    private static void CompareRelics(
        JsonNode? node,
        IReadOnlyList<RelicModel> actual,
        List<string> mismatches,
        ref int compared)
    {
        if (node is not JsonArray expected)
        {
            mismatches.Add("relics array missing");
            return;
        }
        if (expected.Count != actual.Count)
            mismatches.Add("relic count: expected " + expected.Count + ", host " + actual.Count);
        int count = Math.Min(expected.Count, actual.Count);
        for (int i = 0; i < count; i++)
        {
            if (expected[i] is not JsonObject item)
            {
                mismatches.Add("relics[" + i + "] is not an object");
                continue;
            }
            RelicModel relic = actual[i];
            CheckString(item, "id", relic.Id.Entry, "relics[" + i + "].id", mismatches, ref compared);
            CheckInt(item, "status", (int)relic.Status, "relics[" + i + "].status", mismatches, ref compared);
            CheckInt(item, "stack_count", ReadRelicStackCount(relic), "relics[" + i + "].stack_count", mismatches, ref compared);
            CheckBool(item, "is_wax", relic.IsWax, "relics[" + i + "].is_wax", mismatches, ref compared);
            CheckBool(item, "is_melted", relic.IsMelted, "relics[" + i + "].is_melted", mismatches, ref compared);
            foreach (string key in new[] { "demon_tongue_triggered_this_turn", "ruined_helmet_used_this_combat", "red_skull_strength_applied" })
            {
                if (!item.ContainsKey(key)) continue;
                string prefix = "relics[" + i + "]." + key;
                var observed = ObserveIroncladRelicFlag(relic);
                if (observed.Key != key) mismatches.Add(prefix + ": observation has wrong relic identity");
                else if (!observed.Value.HasValue) mismatches.Add(prefix + ": host observation unavailable");
                else CheckBool(item, key, observed.Value.Value, prefix, mismatches, ref compared);
            }
        }
    }

    private static void ComparePotions(
        JsonNode? node,
        IReadOnlyList<PotionModel?> actual,
        List<string> mismatches,
        ref int compared)
    {
        if (node is not JsonArray expected)
        {
            mismatches.Add("potion_slots array missing");
            return;
        }
        if (expected.Count != actual.Count)
            mismatches.Add("potion slot count: expected " + expected.Count + ", host " + actual.Count);
        int count = Math.Min(expected.Count, actual.Count);
        for (int i = 0; i < count; i++)
        {
            string? expectedId = expected[i] is JsonValue value && value.TryGetValue(out string? id) ? id : null;
            string? actualId = actual[i]?.Id.Entry;
            if (expectedId != actualId)
                mismatches.Add("potion_slots[" + i + "].id: expected " + (expectedId ?? "<empty>") + ", host " + (actualId ?? "<empty>"));
            compared++;
        }
    }

    private static int? ReadInt(JsonObject obj, string key)
    {
        if (obj[key] is not JsonValue value) return null;
        if (value.TryGetValue(out int number)) return number;
        if (value.TryGetValue(out long wide) && wide >= int.MinValue && wide <= int.MaxValue) return (int)wide;
        return null;
    }

    // Compare the exact SovereignBlade mutable decimal fields documented in
    // v0.115. Do not equate final damage or a displayed value to this base state.
    private static void CheckObservedForgeInt(JsonObject item, string key, CardModel card, string field, string prefix, List<string> mismatches, ref int compared)
    {
        if (card.Id.Entry != "SOVEREIGN_BLADE")
        {
            mismatches.Add(prefix + "." + key + ": observation requires SovereignBlade");
            return;
        }
        try
        {
            var member = card.GetType().GetField(field, System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
            if (member?.GetValue(card) is decimal value && value == decimal.Truncate(value) && value >= 0 && value <= int.MaxValue)
            {
                CheckInt(item, key, (int)value, prefix + "." + key, mismatches, ref compared);
                return;
            }
        }
        catch { }
        mismatches.Add(prefix + "." + key + ": host observation unavailable");
    }

    private static string? ReadString(JsonObject obj, string key)
    {
        return obj[key] is JsonValue value && value.TryGetValue(out string? text) ? text : null;
    }

    private static bool? ReadBool(JsonObject obj, string key)
    {
        return obj[key] is JsonValue value && value.TryGetValue(out bool flag) ? flag : null;
    }

    private static void CheckInt(JsonObject obj, string key, int actual, List<string> mismatches, ref int compared) =>
        CheckInt(obj, key, actual, key, mismatches, ref compared);

    private static void CheckInt(JsonObject obj, string key, int actual, string label, List<string> mismatches, ref int compared)
    {
        int? expected = ReadInt(obj, key);
        if (!expected.HasValue) mismatches.Add(label + " missing or invalid");
        else if (expected.Value != actual) mismatches.Add(label + ": expected " + expected.Value + ", host " + actual);
        else compared++;
    }

    private static void CheckString(JsonObject obj, string key, string? actual, string label, List<string> mismatches, ref int compared)
    {
        string? expected = ReadString(obj, key);
        if (expected == null && actual == null) { compared++; return; }
        if (expected == null || actual == null || !string.Equals(expected, actual, StringComparison.Ordinal))
            mismatches.Add(label + ": expected " + (expected ?? "<null>") + ", host " + (actual ?? "<null>"));
        else compared++;
    }

    private static void CheckBool(JsonObject obj, string key, bool actual, string label, List<string> mismatches, ref int compared)
    {
        bool? expected = ReadBool(obj, key);
        if (!expected.HasValue) mismatches.Add(label + " missing or invalid");
        else if (expected.Value != actual) mismatches.Add(label + ": expected " + expected.Value + ", host " + actual);
        else compared++;
    }
}
