using System;
using System.Linq;
using System.Reflection;
using System.Text.Json.Nodes;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Entities.Players;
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
    public static JsonObject Capture(RunContext ctx, Decision decision)
    {
        if (ctx.Run.CurrentRoom is not CombatRoom room || !ctx.CombatManager.IsInProgress)
        {
            throw new InvalidOperationException("Decision snapshots are only available during active combat.");
        }

        Player player = ctx.LocalPlayer;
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
            var potion = action.Source.Kind == RefKind.PotionSlot &&
                action.Source.Index >= 0 && action.Source.Index < player.PotionSlots.Count
                ? player.PotionSlots[action.Source.Index]
                : null;
            string? sourceId = card?.Id.Entry ?? potion?.Id.Entry;
            string? targetType = action.Verb == Verb.PlayCard ? card?.TargetType.ToString()
                : action.Verb == Verb.UsePotion ? potion?.TargetType.ToString()
                : null;
            JsonObject item = new JsonObject
            {
                ["index"] = i,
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
                ["card_costs_x"] = card?.EnergyCost.CostsX,
                ["potion_id"] = potion?.Id.Entry,
                ["target_id"] = target?.CombatId,
                ["target_model_id"] = target?.ModelId.Entry,
                ["target_name"] = target?.Name,
                ["target_side"] = target == null ? null : target.IsEnemy ? "enemy" : "ally",
                ["target_is_self"] = target != null && ReferenceEquals(target, player.Creature),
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
                powers.Add(new JsonObject
                {
                    ["id"] = power.Id.Entry,
                    ["amount"] = power.Amount,
                    ["type"] = power.TypeForCurrentAmount.ToString(),
                    ["skip_next_duration_tick"] = (bool?)power.SkipNextDurationTick
                });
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
                powers.Add(new JsonObject
                {
                    ["id"] = power.Id.Entry,
                    ["amount"] = power.Amount,
                    ["type"] = power.TypeForCurrentAmount.ToString(),
                    ["skip_next_duration_tick"] = (bool?)power.SkipNextDurationTick
                });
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

        JsonArray hand = Cards(pcs.Hand.Cards);
        JsonArray draw = Cards(pcs.DrawPile.Cards);
        JsonArray discard = Cards(pcs.DiscardPile.Cards);
        JsonArray play = Cards(pcs.PlayPile.Cards);
        JsonArray exhaust = Cards(pcs.ExhaustPile.Cards);
        JsonArray playerPowers = new JsonArray();
        foreach (PowerModel power in player.Creature.Powers)
        {
            playerPowers.Add(new JsonObject
            {
                ["id"] = power.Id.Entry,
                ["amount"] = power.Amount,
                ["type"] = power.TypeForCurrentAmount.ToString(),
                ["skip_next_duration_tick"] = (bool?)power.SkipNextDurationTick
            });
        }
        JsonArray potions = new JsonArray();
        foreach (PotionModel? potion in player.PotionSlots)
        {
            potions.Add(potion?.Id.Entry);
        }
        JsonArray relics = new JsonArray();
        foreach (RelicModel relic in player.Relics)
        {
            object? stackValue = relic.GetType().GetProperty("StackCount", BindingFlags.Instance | BindingFlags.Public)?.GetValue(relic);
            int stackCount = stackValue is int count ? count : stackValue is IConvertible ? Convert.ToInt32(stackValue) : -1;
            relics.Add(new JsonObject
            {
                ["id"] = relic.Id.Entry,
                ["status"] = (int)relic.Status,
                ["stack_count"] = stackCount,
                ["is_wax"] = relic.IsWax,
                ["is_melted"] = relic.IsMelted
            });
        }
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
        // StateSignature adds hidden RNG and run internals. The serialized
        // live projection adds modifiers and lifecycle fields omitted by that hash.
        string stateSignature = StateSignature.Compute(ctx.Run, combat, ctx.CombatManager).ToString("X16") +
            "|" + decision.Kind + "|" + state.ToJsonString() + "|" +
            string.Join(";", decision.Actions.Select(action => Fingerprint(action, ctx)));

        return new JsonObject
        {
            ["decision_kind"] = decision.Kind.ToString(),
            ["action_count"] = decision.Actions.Count,
            ["actions"] = actions,
            ["state_signature"] = stateSignature,
            ["state"] = state
        };
    }

    private static JsonArray Cards(System.Collections.Generic.IReadOnlyList<CardModel> cards)
    {
        JsonArray result = new JsonArray();
        foreach (CardModel card in cards)
        {
            result.Add(new JsonObject
            {
                ["id"] = card.Id.Entry,
                ["upgrade_level"] = card.CurrentUpgradeLevel,
                ["enchantment"] = card.Enchantment?.Id.Entry,
                ["enchantment_amount"] = card.Enchantment?.Amount ?? 0,
                ["enchantment_status"] = card.Enchantment == null ? 0 : (int)card.Enchantment.Status,
                ["affliction"] = card.Affliction?.Id.Entry,
                ["affliction_amount"] = card.Affliction?.Amount ?? 0,
                ["current_cost"] = Math.Max(0, (int)card.EnergyCost.GetWithModifiers(CostModifiers.Local)),
                ["default_cost"] = card.EnergyCost.Canonical,
                ["costs_x"] = card.EnergyCost.CostsX
            });
        }
        return result;
    }

    public static string Fingerprint(LegalAction action, RunContext? ctx)
    {
        Creature? target = action.Target.IsNone ? null : action.Target.Creature;
        CardModel? card = action.Source.Kind == RefKind.Card ? action.Source.Card : null;
        string sourceId = "-";
        if (card != null)
        {
            sourceId = card.Id.Entry;
        }
        else if (ctx != null && action.Source.Kind == RefKind.PotionSlot &&
                 action.Source.Index >= 0 && action.Source.Index < ctx.LocalPlayer.PotionSlots.Count)
        {
            sourceId = ctx.LocalPlayer.PotionSlots[action.Source.Index]?.Id.Entry ?? "-";
        }

        string cardPart = card == null
            ? "-"
            : card.Id.Entry + ":" + card.CurrentUpgradeLevel + ":" +
              (card.Enchantment?.Id.Entry ?? "-") + ":" + (card.Enchantment?.Amount ?? 0) + ":" +
              (card.Affliction?.Id.Entry ?? "-") + ":" + (card.Affliction?.Amount ?? 0) + ":" +
              card.EnergyCost.GetResolved() + ":" + card.EnergyCost.CostsX;
        string targetPart = target?.CombatId?.ToString() ?? "-";
        string targetModel = target?.ModelId.Entry ?? "-";
        return action.Verb + "|" + action.Source.Kind + "|" + action.Source.Index + "|" +
               sourceId + "|" + cardPart + "|" + targetPart + "|" + targetModel;
    }
}
