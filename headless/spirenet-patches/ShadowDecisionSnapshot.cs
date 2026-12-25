using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text.Json.Nodes;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Entities.Orbs;
using MegaCrit.Sts2.Core.Entities.FoolArrows;
using MegaCrit.Sts2.Core.Models.Orbs;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Rooms;
using SpireHost.Driver;
using SpireHost.Sim;

namespace SpireHost.Search;

/// <summary>
/// A private, full-information decision envelope for the Reliquary search
/// coordinator. It is never sent to the game client or used as an observation.
/// Legal actions come directly from SpireNet's production decision handler.
/// </summary>
internal static class ShadowDecisionSnapshot
{
    private static JsonArray CaptureFoolArrowSlots(System.Collections.Generic.IReadOnlyList<ArrowSlot> slots)
    {
        JsonArray result = new JsonArray();
        foreach (ArrowSlot slot in slots)
        {
            result.Add(slot.Status switch
            {
                ArrowStatus.Retrieved => "retrieved",
                ArrowStatus.Away => "away",
                _ => throw new InvalidOperationException("Unknown host arrow status.")
            });
        }
        return result;
    }

    public static JsonObject Capture(RunContext ctx, Decision decision)
    {
        if (ctx.SeatCount != 1)
            throw new InvalidOperationException("Multiplayer projection requires an explicit restored seat.");
        return CapturePlayer(ctx, decision, ctx.LocalPlayer, null);
    }

    // The caller must first attest the ordered roster using the restored
    // checkpoint and live native sample. Never infer a seat from character ID.
    // The ulong is the actual restored host ID (not an unchecked live ID).
    internal static Player ResolveRestoredSeat(RunContext ctx, int seat, ulong restoredNetId)
    {
        if (ctx.SeatCount < 2 || ctx.SeatCount > 4 || seat < 0 || seat >= ctx.SeatCount ||
            ctx.Seats.Count != ctx.SeatCount ||
            ctx.Seats.Select(p => p.NetId).Distinct().Count() != ctx.SeatCount ||
            ctx.Seats[seat].NetId != restoredNetId)
            throw new InvalidOperationException("Restored local seat identity is not proven.");
        return ctx.Seats[seat];
    }

    internal static JsonObject CaptureForSeat(RunContext ctx, Decision decision, int seat, ulong restoredNetId)
    {
        return CapturePlayer(ctx, decision, ResolveRestoredSeat(ctx, seat, restoredNetId), seat);
    }

    private static JsonObject CapturePlayer(RunContext ctx, Decision decision, Player player, int? projectionSeat)
    {
        if (ctx.Run.CurrentRoom is not CombatRoom room || !ctx.CombatManager.IsInProgress)
        {
            throw new InvalidOperationException("Decision snapshots are only available during active combat.");
        }

        var pcs = player.PlayerCombatState ?? throw new InvalidOperationException("PlayerCombatState is unavailable.");
        var combat = room.CombatState;
        CardSelectContext? selectionContext = decision.Context as CardSelectContext;

        JsonArray actions = new JsonArray();
        for (int i = 0; i < decision.Actions.Count; i++)
        {
            LegalAction action = decision.Actions[i];
            Creature? target = action.Target.IsNone ? null : action.Target.Creature;
            CardModel? card = action.Source.Kind == RefKind.Card ? action.Source.Card : null;
            string fingerprint = Fingerprint(action, ctx);
            Player actor = ActionOwner(action, ctx);
            var potion = ActionPotion(action, actor, ctx.SeatCount > 1);
            string? sourceId = card?.Id.Entry ?? potion?.Id.Entry;
            string? targetType = action.Verb == Verb.PlayCard ? card?.TargetType.ToString()
                : action.Verb == Verb.UsePotion ? potion?.TargetType.ToString()
                : null;
            JsonObject item = new JsonObject
            {
                ["index"] = i,
                ["seat"] = action.Seat,
                ["fingerprint"] = fingerprint,
                ["verb"] = action.Verb.ToString(),
                ["decision_kind"] = decision.Kind.ToString(),
                ["selection_kind"] = selectionContext?.Kind.ToString(),
                ["selection_prompt"] = string.IsNullOrWhiteSpace(selectionContext?.PromptKey) ? null : selectionContext.PromptKey,
                ["selection_pile"] = selectionContext?.Pile?.ToString(),
                ["source_kind"] = action.Source.Kind.ToString(),
                ["source_index"] = action.Source.Index,
                ["source_id"] = sourceId,
                ["card_id"] = card?.Id.Entry,
                ["card_upgrade"] = card?.CurrentUpgradeLevel,
                ["card_cost"] = card?.EnergyCost.Canonical,
                ["card_resolved_cost"] = card != null && action.Verb == Verb.PlayCard && !card.EnergyCost.CostsX ? card.EnergyCost.GetResolved() : (int?)null,
                ["card_costs_x"] = card?.EnergyCost.CostsX,
                ["card_modifiers"] = card == null ? null : new JsonObject
                {
                    ["enchantment"] = card.Enchantment == null ? null : new JsonObject
                    {
                        ["id"] = card.Enchantment.Id.Entry,
                        ["amount"] = card.Enchantment.Amount,
                        ["status"] = (int)card.Enchantment.Status
                    },
                    ["affliction"] = card.Affliction == null ? null : new JsonObject
                    {
                        ["id"] = card.Affliction.Id.Entry,
                        ["amount"] = card.Affliction.Amount
                    }
                },
                ["potion_id"] = potion?.Id.Entry,
                ["target_id"] = target?.CombatId,
                ["target_model_id"] = target?.ModelId.Entry,
                ["target_name"] = target?.Name,
                ["target_side"] = target == null ? null : target.IsEnemy ? "enemy" : "ally",
                ["target_is_self"] = target != null && ReferenceEquals(target, actor.Creature),
                ["target_type"] = targetType,
                ["target_hp"] = target?.CurrentHp,
                ["target_block"] = target?.Block,
            };
            actions.Add(item);
        }

        JsonArray enemies = new JsonArray();
        foreach (Creature enemy in combat.Enemies.Where(c => c.IsAlive))
        {
            JsonArray powers = new JsonArray();
            foreach (PowerModel power in enemy.Powers)
            {
                powers.Add(WithJugglingCounter(power, new JsonObject
                {
                    ["id"] = power.Id.Entry,
                    ["amount"] = power.Amount,
                    ["type"] = power.TypeForCurrentAmount.ToString(),
                    ["skip_next_duration_tick"] = (bool?)power.SkipNextDurationTick
                }));
            }

            enemies.Add(new JsonObject
            {
                ["combat_id"] = enemy.CombatId,
                ["model_id"] = enemy.ModelId.Entry,
                ["current_hp"] = enemy.CurrentHp,
                ["max_hp"] = enemy.MaxHp,
                ["block"] = enemy.Block,
                ["next_move_id"] = enemy.Monster?.NextMove?.StateId,
                ["powers"] = powers
            });
        }

        JsonArray allies = new JsonArray();
        foreach (Creature ally in combat.Allies.Where(ally => !ReferenceEquals(ally, player.Creature)))
        {
            JsonArray powers = new JsonArray();
            foreach (PowerModel power in ally.Powers)
            {
                powers.Add(WithJugglingCounter(power, new JsonObject
                {
                    ["id"] = power.Id.Entry,
                    ["amount"] = power.Amount,
                    ["type"] = power.TypeForCurrentAmount.ToString(),
                    ["skip_next_duration_tick"] = (bool?)power.SkipNextDurationTick
                }));
            }
            allies.Add(new JsonObject
            {
                ["model_id"] = ally.ModelId.Entry,
                ["name"] = ally.Name,
                ["current_hp"] = ally.CurrentHp,
                ["max_hp"] = ally.MaxHp,
                ["block"] = ally.Block,
                ["is_player"] = ally.IsPlayer,
                ["powers"] = powers
            });
        }

        bool includeRegent = player.Character.Id.Entry is "REGENT" or "THE_REGENT";
        JsonArray hand = Cards(pcs.Hand.Cards, includeRegent);
        JsonArray draw = Cards(pcs.DrawPile.Cards, includeRegent);
        JsonArray discard = Cards(pcs.DiscardPile.Cards, includeRegent);
        JsonArray play = Cards(pcs.PlayPile.Cards, includeRegent);
        JsonArray exhaust = Cards(pcs.ExhaustPile.Cards, includeRegent);
        JsonArray playerPowers = new JsonArray();
        foreach (PowerModel power in player.Creature.Powers)
        {
            playerPowers.Add(WithJugglingCounter(power, new JsonObject
            {
                ["id"] = power.Id.Entry,
                ["amount"] = power.Amount,
                ["type"] = power.TypeForCurrentAmount.ToString(),
                ["skip_next_duration_tick"] = (bool?)power.SkipNextDurationTick
            }));
        }
        JsonArray potions = new JsonArray();
        foreach (PotionModel? potion in player.PotionSlots)
        {
            potions.Add(potion?.Id.Entry);
        }
        JsonArray relics = Relics(player.Relics);
        JsonObject state = new JsonObject
        {
            ["round_number"] = combat.RoundNumber,
            ["current_side"] = combat.CurrentSide.ToString(),
            ["player"] = new JsonObject
            {
                ["current_hp"] = player.Creature.CurrentHp,
                ["max_hp"] = player.Creature.MaxHp,
                ["block"] = player.Creature.Block,
                ["energy"] = pcs.Energy,
                ["max_energy"] = player.MaxEnergy,
                ["stars"] = pcs.Stars,
                ["powers"] = playerPowers
            },
            ["enemies"] = enemies,
            ["allies"] = allies,
            ["piles"] = new JsonObject
            {
                ["hand"] = hand,
                ["draw"] = draw,
                ["discard"] = discard,
                ["play"] = play,
                ["exhaust"] = exhaust
            },
            ["potions"] = potions,
            ["relics"] = relics
        };
        if (player.Character.Id.Entry is "NECROBINDER" or "THE_NECROBINDER")
            state["player"]!["osty"] = OstyState(player.Osty);
        if (player.Character.Id.Entry is "DEFECT" or "THE_DEFECT")
            state["player"]!["orb_queue"] = CaptureOrbQueue(pcs.OrbQueue);
        if (player.Character.Id.Entry is "FOOL" or "THE_FOOL")
            state["player"]!["arrow_slots"] = CaptureFoolArrowSlots(pcs.Arrows);
        // Per-seat metrics are not a completed hypothetical outcome. They
        // identify each present player independently of character/class and
        // never infer that a missing enemy was killed.
        if (projectionSeat.HasValue)
        {
            state["projected_seat"] = projectionSeat.Value;
            JsonArray seats = new JsonArray();
            for (int i = 0; i < ctx.SeatCount; i++)
            {
                Player seatPlayer = ctx.Seats[i];
                Creature creature = seatPlayer.Creature;
                var seatState = seatPlayer.PlayerCombatState
                    ?? throw new InvalidOperationException("A restored seat has no combat state.");
                seats.Add(new JsonObject
                {
                    ["seat"] = i,
                    ["combat_id"] = creature.CombatId,
                    ["current_hp"] = creature.CurrentHp,
                    ["max_hp"] = creature.MaxHp,
                    ["block"] = creature.Block,
                    ["energy"] = seatState.Energy,
                    ["max_energy"] = seatPlayer.MaxEnergy,
                    ["stars"] = seatState.Stars,
                    ["alive"] = creature.IsAlive
                });
            }
            state["seat_metrics"] = seats;
        }
        // StateSignature adds hidden RNG and run internals. The serialized
        // live projection adds modifiers and lifecycle fields omitted by that hash.
        string stateSignature = StateSignature.Compute(ctx.Run, combat, ctx.CombatManager).ToString("X16") +
            "|" + decision.Kind + "|" + state.ToJsonString() + "|" +
            string.Join(";", decision.Actions.Select(action => Fingerprint(action, ctx)));

        if (ctx.SeatCount > 1)
            stateSignature += "|seats:" + ctx.SeatCount + ":" + decision.ActingSeat + ":" + decision.SeatMask;

        return new JsonObject
        {
            ["seat_count"] = ctx.SeatCount,
            ["acting_seat"] = decision.ActingSeat,
            ["seat_mask"] = decision.SeatMask,
            ["decision_kind"] = decision.Kind.ToString(),
            ["action_count"] = decision.Actions.Count,
            ["actions"] = actions,
            ["state_signature"] = stateSignature,
            ["state"] = state
        };
    }

    private static JsonArray Relics(System.Collections.Generic.IReadOnlyList<RelicModel> source)
    {
        JsonArray relics = new JsonArray();
        foreach (RelicModel relic in source)
        {
            object? stackValue = relic.GetType().GetProperty("StackCount", BindingFlags.Instance | BindingFlags.Public)?.GetValue(relic);
            int stackCount = stackValue is int count ? count : stackValue is IConvertible ? Convert.ToInt32(stackValue) : -1;
            var item = new JsonObject
            {
                ["id"] = relic.Id.Entry,
                ["status"] = (int)relic.Status,
                ["stack_count"] = stackCount,
                ["is_wax"] = relic.IsWax,
                ["is_melted"] = relic.IsMelted
            };
            // Include the actual engine observation in decision-state identity.
            // Missing native/host fields are not replaced with false.
            var observed = ShadowLiveStateMatcher.ObserveIroncladRelicFlag(relic);
            if (observed.Key != null && observed.Value.HasValue) item[observed.Key] = observed.Value.Value;
            relics.Add(item);
        }
        return relics;
    }

    private static JsonObject WithJugglingCounter(PowerModel power, JsonObject snapshot)
    {
        if (ShadowLiveStateMatcher.ReadJugglingCounter(power) is int count)
            snapshot[ShadowLiveStateMatcher.JugglingCounterKey] = count;
        return snapshot;
    }

    private static JsonObject OstyState(Creature? osty)
    {
        if (osty == null) return new JsonObject { ["present"] = false };
        JsonArray powers = new JsonArray();
        foreach (PowerModel power in osty.Powers)
        {
            powers.Add(WithJugglingCounter(power, new JsonObject
            {
                ["id"] = power.Id.Entry,
                ["amount"] = power.Amount,
                ["type"] = power.TypeForCurrentAmount.ToString(),
                ["skip_next_duration_tick"] = (bool?)power.SkipNextDurationTick
            }));
        }
        return new JsonObject
        {
            ["present"] = true, ["current_hp"] = osty.CurrentHp,
            ["max_hp"] = osty.MaxHp, ["block"] = osty.Block, ["powers"] = powers
        };
    }

    private static JsonObject CaptureOrbQueue(OrbQueue queue)
    {
        JsonArray ids = new JsonArray();
        JsonArray mutableValues = new JsonArray();
        foreach (OrbModel orb in queue.Orbs)
        {
            ids.Add(orb.Id.Entry);
            // Upstream StateSignature hashes capacity and IDs only. Preserve
            // the actual source-defined host charge as well, without invoking
            // a global Focus/hook-calculated Glass passive value. These decimal
            // quantities are NOT compared to an invented Scry observation.
            if (orb is DarkOrb dark)
                mutableValues.Add(new JsonObject { ["dark_evoke_base"] = dark.EvokeVal });
            else if (orb is GlassOrb glass)
            {
                var member = typeof(GlassOrb).GetField("_passiveVal", BindingFlags.Instance | BindingFlags.NonPublic);
                decimal? raw = member?.GetValue(glass) is decimal value ? value : null;
                mutableValues.Add(new JsonObject { ["glass_passive_base"] = raw });
            }
            else mutableValues.Add((JsonNode?)null);
        }
        return new JsonObject
        {
            ["capacity"] = queue.Capacity,
            ["ids"] = ids,
            ["mutable_values"] = mutableValues
        };
    }

    private static JsonArray Cards(System.Collections.Generic.IReadOnlyList<CardModel> cards, bool includeRegent = false)
    {
        JsonArray result = new JsonArray();
        foreach (CardModel card in cards)
        {
            var item = new JsonObject
            {
                ["id"] = card.Id.Entry,
                ["upgrade_level"] = card.CurrentUpgradeLevel,
                ["enchantment"] = card.Enchantment?.Id.Entry,
                ["enchantment_amount"] = card.Enchantment?.Amount ?? 0,
                ["enchantment_status"] = card.Enchantment == null ? 0 : (int)card.Enchantment.Status,
                ["affliction"] = card.Affliction?.Id.Entry,
                ["affliction_amount"] = card.Affliction?.Amount ?? 0,
                ["current_cost"] = Math.Max(0, (int)card.EnergyCost.GetWithModifiers(CostModifiers.Local)),
                ["local_cost_state"] = CaptureLocalCostState(card.EnergyCost),
                ["default_cost"] = card.EnergyCost.Canonical,
                ["costs_x"] = card.EnergyCost.CostsX,
                ["base_replay_count"] = card.BaseReplayCount,
                ["extra_replay_this_turn"] = card.ExtraReplayThisTurn
            };
            if (card.Id.Entry == "GENETIC_ALGORITHM" &&
                card is MegaCrit.Sts2.Core.Models.Cards.GeneticAlgorithm genetic &&
                genetic.CurrentBlock >= 1 && genetic.IncreasedBlock >= 0)
            {
                item["genetic_current_block"] = genetic.CurrentBlock;
                item["genetic_increased_block"] = genetic.IncreasedBlock;
            }
            // Include the actual engine-side values in Regent decision state
            // identity, so these changes do not look like the same board.
            if (includeRegent)
            {
                item["base_star_cost"] = card.BaseStarCost;
                item["local_star_cost"] = card.CurrentStarCost;
                item["last_stars_spent"] = card.LastStarsSpent;
                if (card.Id.Entry == "SOVEREIGN_BLADE")
                {
                    item["forge_damage"] = SnapshotForgeInt(card, "_currentDamage");
                    item["forge_repeats"] = SnapshotForgeInt(card, "_currentRepeats");
                }
            }
            result.Add(item);
        }
        return result;
    }

    private static readonly BindingFlags CostFields = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
    private static readonly FieldInfo? LocalCostBase = typeof(CardEnergyCost).GetField("_base", CostFields);
    private static readonly FieldInfo? LocalCostModifiers = typeof(CardEnergyCost).GetField("_localModifiers", CostFields);

    // The decision identity includes bypassed/X modifiers too. Their lifetime
    // and order belong to the engine state independently of today's cost.
    private static JsonObject CaptureLocalCostState(CardEnergyCost cost)
    {
        if (LocalCostBase?.GetValue(cost) is not int baseCost ||
            LocalCostModifiers?.GetValue(cost) is not IReadOnlyList<LocalCostModifier> modifiers)
            throw new InvalidOperationException("Host local energy-cost lifecycle is unavailable.");

        JsonArray ordered = new JsonArray();
        foreach (LocalCostModifier modifier in modifiers)
        {
            ordered.Add(new JsonObject
            {
                ["amount"] = modifier.Amount,
                ["type"] = (int)modifier.Type,
                ["expiration"] = (int)modifier.Expiration,
                ["reduce_only"] = modifier.IsReduceOnly
            });
        }
        return new JsonObject { ["base"] = baseCost, ["modifiers"] = ordered };
    }

    private static int? SnapshotForgeInt(CardModel card, string field)
    {
        try
        {
            var member = card.GetType().GetField(field, System.Reflection.BindingFlags.Instance | System.Reflection.BindingFlags.NonPublic);
            if (member?.GetValue(card) is decimal value && value == decimal.Truncate(value) && value >= 0 && value <= int.MaxValue)
                return (int)value;
        }
        catch { }
        return null;
    }

    public static string Fingerprint(LegalAction action, RunContext? ctx)
    {
        Creature? target = action.Target.IsNone ? null : action.Target.Creature;
        CardModel? card = action.Source.Kind == RefKind.Card ? action.Source.Card : null;
        Player? actor = ctx == null ? null : ActionOwner(action, ctx);
        string sourceId = "-";
        if (card != null)
        {
            sourceId = card.Id.Entry;
        }
        else if (ctx != null && actor != null)
        {
            sourceId = ActionPotion(action, actor, ctx.SeatCount > 1)?.Id.Entry ?? "-";
        }

        string cardPart = card == null
            ? "-"
            : card.Id.Entry + ":" + card.CurrentUpgradeLevel + ":" +
              (card.Enchantment?.Id.Entry ?? "-") + ":" + (card.Enchantment?.Amount ?? 0) + ":" +
              (card.Affliction?.Id.Entry ?? "-") + ":" + (card.Affliction?.Amount ?? 0) + ":" +
              card.EnergyCost.GetResolved() + ":" + card.EnergyCost.CostsX;
        string targetPart = target?.CombatId?.ToString() ?? "-";
        string targetModel = target?.ModelId.Entry ?? "-";
        string fingerprint = action.Verb + "|" + action.Source.Kind + "|" + action.Source.Index + "|" +
               sourceId + "|" + cardPart + "|" + targetPart + "|" + targetModel;
        return ctx != null && ctx.SeatCount > 1 ? action.Seat + "|" + fingerprint : fingerprint;
    }

    private static Player ActionOwner(LegalAction action, RunContext ctx)
    {
        if (ctx.SeatCount == 1)
            return ctx.LocalPlayer;
        if (action.Seat < 0 || action.Seat >= ctx.SeatCount)
            throw new InvalidOperationException("Decision action has no valid actor seat.");
        return ctx.Seats[action.Seat];
    }

    private static PotionModel? ActionPotion(LegalAction action, Player actor, bool multiSeat)
    {
        if (action.Source.Kind != RefKind.PotionSlot)
            return null;
        // GameRef.OfPotionSlot carries the actual owning Player as its Object.
        if (multiSeat && !ReferenceEquals(action.Source.Object, actor))
            throw new InvalidOperationException("Decision potion owner differs from the action seat.");
        int slot = action.Source.Index;
        return slot >= 0 && slot < actor.PotionSlots.Count ? actor.PotionSlots[slot] : null;
    }
}
