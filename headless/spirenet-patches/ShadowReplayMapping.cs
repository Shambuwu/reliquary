using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using MegaCrit.Sts2.Core.Entities.Multiplayer;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.GameActions.Multiplayer;
using MegaCrit.Sts2.Core.GameActions;
using MegaCrit.Sts2.Core.Models;
using SpireHost.Driver;

namespace SpireHost.Search;

/// <summary>
/// Converts the live MCR's typed network actions and choice results into the
/// actual legal actions offered by SpireNet's production combat/card-selection
/// handlers. No action is synthesized outside the host's decision list.
/// </summary>
internal static class ShadowReplayMapping
{
    public static bool IsPolicyAction(string? actionType) =>
        actionType is "NetPlayCardAction"
            or "NetUsePotionAction"
            or "NetDiscardPotionGameAction"
            or "NetEndPlayerTurnAction"
            or "NetUndoEndPlayerTurnAction";

    /// <summary>
    /// Advance the ordered real-game event stream to the next input that the
    /// host policy must reproduce. Game-generated hooks/resumptions and
    /// non-policy actions are produced by the actual game engine itself.
    /// </summary>
    public static JsonObject? NextRelevantEvent(
        JsonArray events, ref int cursor, Decision decision, RunContext ctx, ref ulong? replayOwnerId)
    {
        if (ctx.SeatCount != 1 || ctx.Run.Players.Count != 1 ||
            !ReferenceEquals(ctx.Run.Players[0], ctx.LocalPlayer))
        {
            throw new InvalidOperationException("Exact MCR replay requires one restored local player.");
        }

        while (cursor < events.Count)
        {
            if (events[cursor] is not JsonObject replayEvent)
            {
                throw new InvalidOperationException("The replay event at index " + cursor + " is not an object.");
            }

            cursor++;
            string? eventPlayerText = String(replayEvent, "playerId");
            if (eventPlayerText != null)
            {
                ulong? eventPlayerId = UInt64(replayEvent, "playerId");
                if (!eventPlayerId.HasValue)
                {
                    throw new InvalidOperationException(
                        "The replay event at index " + (cursor - 1) + " has an unreadable player id.");
                }
                if (replayOwnerId.HasValue && replayOwnerId.Value != eventPlayerId.Value)
                {
                    throw new InvalidOperationException(
                        "The single-player replay changed owner id at event " + (cursor - 1) + ".");
                }
                replayOwnerId = eventPlayerId.Value;
            }

            string? kind = String(replayEvent, "kind");
            if (kind == "hook-action" || kind == "resume-action")
            {
                continue;
            }

            if (kind == "unknown")
            {
                throw new InvalidOperationException("The replay contains an unrecognized event at index " + (cursor - 1) + ".");
            }

            if (kind == "player-choice")
            {
                if (decision.Kind != DecisionKind.CardSelect)
                {
                    throw new InvalidOperationException(
                        "The replay expects a player choice but the host offered " + decision.Kind + ".");
                }
                if (Int32(replayEvent, "complete") != 1)
                {
                    throw new InvalidOperationException("The replay player-choice event is incomplete.");
                }
                return replayEvent;
            }

            if (kind == "game-action")
            {
                string? actionType = String(replayEvent, "actionType");
                if (actionType == "NetReadyToBeginEnemyTurnAction")
                {
                    continue;
                }

                if (!IsPolicyAction(actionType))
                {
                    throw new InvalidOperationException(
                        "The replay contains unsupported in-combat action " + (actionType ?? "<unknown>") +
                        " at index " + (cursor - 1) + ".");
                }
                if (decision.Kind != DecisionKind.Combat)
                {
                    throw new InvalidOperationException(
                        "The replay expects combat action " + actionType + " but the host offered " + decision.Kind + ".");
                }
                if (Int32(replayEvent, "complete") != 1)
                {
                    throw new InvalidOperationException("The replay game-action event is incomplete.");
                }
                return replayEvent;
            }

            throw new InvalidOperationException("The replay contains an unsupported event kind at index " + (cursor - 1) + ".");
        }

        return null;
    }

    public static int FindCombatAction(Decision decision, RunContext ctx, JsonObject step)
    {
        if (decision.Kind != DecisionKind.Combat)
        {
            return -1;
        }

        string? actionType = String(step, "actionType");
        switch (actionType)
        {
            case "NetPlayCardAction":
            {
                uint? cardIndex = UInt32(step, "cardIndex");
                string? modelId = String(step, "modelId");
                uint? targetId = UInt32(step, "targetId");
                if (!cardIndex.HasValue || string.IsNullOrWhiteSpace(modelId))
                {
                    return -1;
                }

                for (int i = 0; i < decision.Actions.Count; i++)
                {
                    LegalAction action = decision.Actions[i];
                    if (action.Verb != Verb.PlayCard || action.Source.Kind != RefKind.Card)
                    {
                        continue;
                    }
                    CardModel card = action.Source.Card;
                    if (card.Id.Entry != modelId ||
                        !NetCombatCardDb.Instance.TryGetCardId(card, out uint actualIndex) ||
                        actualIndex != cardIndex.Value ||
                        !TargetMatches(action, targetId))
                    {
                        continue;
                    }
                    return i;
                }
                return -1;
            }

            case "NetUsePotionAction":
            {
                uint? potionIndex = UInt32(step, "potionIndex");
                uint? targetId = UInt32(step, "targetId");
                ulong? targetPlayerId = UInt64(step, "targetPlayerId");
                if (!potionIndex.HasValue)
                {
                    return -1;
                }
                // NetIds are process-local. NextRelevantEvent already validated
                // the one recorded owner, who can differ from the host player.
                ulong? ownerId = UInt64(step, "playerId");
                if (!ownerId.HasValue || (step["targetPlayerId"] != null && !targetPlayerId.HasValue) ||
                    (step["targetId"] != null && !targetId.HasValue))
                    throw new InvalidOperationException("Unreadable recorded potion owner or target.");

                int match = -1;
                List<string> offered = new List<string>();
                for (int i = 0; i < decision.Actions.Count; i++)
                {
                    LegalAction action = decision.Actions[i];
                    if (action.Verb != Verb.UsePotion || action.Source.Kind != RefKind.PotionSlot)
                        continue;
                    bool none = action.Target.IsNone;
                    bool self = !none && ReferenceEquals(action.Target.Creature, ctx.LocalPlayer.Creature);
                    offered.Add(action.Source.Index + "/" + (none ? "none" : self ? "self" :
                        "creature-" + action.Target.Creature.CombatId));
                    if (action.Source.Index != (int)potionIndex.Value) continue;

                    // A non-aimed use can be encoded as null or completed to self.
                    // Never substitute an enemy, another slot or an ambiguous row.
                    if (!PotionTarget.Matches(ownerId.Value, targetPlayerId, targetId,
                        ctx.LocalPlayer.Creature.CombatId, none || self,
                        none ? (uint?)null : action.Target.Creature.CombatId)) continue;
                    if (match >= 0) throw new InvalidOperationException("Ambiguous potion use in slot " + potionIndex);
                    match = i;
                }
                if (match < 0)
                    throw new InvalidOperationException("NetUsePotionAction slot=" + potionIndex +
                        " target=" + (targetId?.ToString() ?? (targetPlayerId.HasValue ? "self" : "none")) +
                        " offered slots/targets=[" + string.Join(", ", offered) + "]");
                return match;
            }
            case "NetDiscardPotionGameAction":
            {
                uint? potionSlotIndex = UInt32(step, "potionSlotIndex");
                if (!potionSlotIndex.HasValue)
                {
                    return -1;
                }
                for (int i = 0; i < decision.Actions.Count; i++)
                {
                    LegalAction action = decision.Actions[i];
                    if (action.Verb == Verb.DiscardPotion &&
                        action.Source.Kind == RefKind.PotionSlot &&
                        action.Source.Index == (int)potionSlotIndex.Value)
                    {
                        return i;
                    }
                }
                return -1;
            }

            case "NetEndPlayerTurnAction":
                return FindVerb(decision, Verb.EndTurn);

            case "NetUndoEndPlayerTurnAction":
                return FindVerb(decision, Verb.UndoEndTurn);

            default:
                return -1;
        }
    }

    // Historical replay only. The caller has attested the restored roster
    // and translated the original recorded IDs to the restored host IDs.
    // Return the original sealed legal row; never substitute a teammate's
    // equivalent card, potion slot or EndTurn. No row is executed here.
    internal static int FindCombatActionForSeat(Decision decision, RunContext ctx,
        JsonObject step, int seat, ulong restoredOwner)
    {
        if (decision.Kind != DecisionKind.Combat || String(step, "kind") != "game-action" ||
            Int32(step, "complete") != 1 || ExactRecordedId(step, "playerId") != restoredOwner)
            return -1;
        Player actor = ShadowDecisionSnapshot.ResolveRestoredSeat(ctx, seat, restoredOwner);
        string? kind = String(step, "actionType");
        int found = -1;
        for (int i = 0; i < decision.Actions.Count; i++)
        {
            LegalAction row = decision.Actions[i];
            if (row.Seat != seat) continue;
            bool matched = false;
            switch (kind)
            {
                case "NetPlayCardAction":
                    matched = row.Verb == Verb.PlayCard && row.Source.Kind == RefKind.Card &&
                        UInt32(step, "cardIndex") is uint cardIndex &&
                        String(step, "modelId") == row.Source.Card.Id.Entry &&
                        NetCombatCardDb.Instance.TryGetCardId(row.Source.Card, out uint hostIndex) &&
                        hostIndex == cardIndex && step.ContainsKey("targetId") &&
                        (step["targetId"] == null || UInt32(step, "targetId").HasValue) &&
                        TargetMatches(row, UInt32(step, "targetId"));
                    break;
                case "NetUsePotionAction":
                    if (row.Verb != Verb.UsePotion || row.Source.Kind != RefKind.PotionSlot ||
                        !ReferenceEquals(row.Source.Object, actor) ||
                        UInt32(step, "potionIndex") != row.Source.Index ||
                        !step.ContainsKey("targetPlayerId") || !step.ContainsKey("targetId") ||
                        (step["targetPlayerId"] != null && !ExactRecordedId(step, "targetPlayerId").HasValue) ||
                        (step["targetId"] != null && !UInt32(step, "targetId").HasValue)) break;
                    ulong? playerId = ExactRecordedId(step, "targetPlayerId");
                    uint? targetId = UInt32(step, "targetId");
                    var target = row.Target.IsNone ? null : row.Target.Creature;
                    if (playerId.HasValue)
                    {
                        var targetPlayers = ctx.Seats.Where(p => p.NetId == playerId.Value).ToList();
                        if (targetPlayers.Count != 1) break;
                        var expected = targetPlayers[0].Creature;
                        bool sameActor = ReferenceEquals(expected, actor.Creature);
                        matched = (ReferenceEquals(target, expected) || (target == null && sameActor)) &&
                            (!targetId.HasValue || targetId == expected.CombatId);
                    }
                    else
                    {
                        // Explicit creature targets match exactly; only a
                        // null target may be completed to the actor's self.
                        matched = targetId.HasValue
                            ? target != null && target.CombatId == targetId
                            : target == null || ReferenceEquals(target, actor.Creature);
                    }
                    break;
                case "NetDiscardPotionGameAction":
                    matched = row.Verb == Verb.DiscardPotion && row.Source.Kind == RefKind.PotionSlot &&
                        ReferenceEquals(row.Source.Object, actor) &&
                        UInt32(step, "potionSlotIndex") == row.Source.Index;
                    break;
                case "NetEndPlayerTurnAction":
                    matched = row.Verb == Verb.EndTurn;
                    break;
                case "NetUndoEndPlayerTurnAction":
                    matched = row.Verb == Verb.UndoEndTurn;
                    break;
            }
            if (!matched) continue;
            if (found >= 0)
                throw new InvalidOperationException("Historical multiplayer action matched multiple legal rows.");
            found = i;
        }
        return found;
    }

    private static ulong? ExactRecordedId(JsonObject step, string field)
    {
        string? text = String(step, field);
        if (!ulong.TryParse(text, System.Globalization.NumberStyles.None,
            System.Globalization.CultureInfo.InvariantCulture, out ulong value) ||
            value.ToString(System.Globalization.CultureInfo.InvariantCulture) != text)
            return null;
        return value;
    }

    private static bool TargetMatches(in LegalAction action, uint? targetId)
    {
        if (!targetId.HasValue)
        {
            return action.Target.IsNone;
        }
        return !action.Target.IsNone && action.Target.Creature.CombatId == targetId.Value;
    }

    private static int FindVerb(Decision decision, Verb verb)
    {
        for (int i = 0; i < decision.Actions.Count; i++)
        {
            if (decision.Actions[i].Verb == verb)
            {
                return i;
            }
        }
        return -1;
    }

    internal static ShadowReplaySelection CreateSelection(Decision decision, RunContext ctx, JsonObject step)
    {
        if (ctx.SeatCount != 1)
            throw new InvalidOperationException("Multiplayer choice requires an explicit restored owner.");
        return CreateSelectionForPlayer(decision, ctx.LocalPlayer, step, null);
    }

    internal static ShadowReplaySelection CreateSelectionForSeat(Decision decision, RunContext ctx,
        JsonObject step, int seat, ulong restoredOwner)
    {
        Player actor = ShadowDecisionSnapshot.ResolveRestoredSeat(ctx, seat, restoredOwner);
        if (decision.ActingSeat != seat || decision.SeatMask != (1 << seat) ||
            decision.Actions.Any(row => row.Seat != seat) ||
            String(step, "kind") != "player-choice" || Int32(step, "complete") != 1 ||
            ExactRecordedId(step, "playerId") != restoredOwner)
            throw new InvalidOperationException("Historical choice does not belong to the acting seat.");
        return CreateSelectionForPlayer(decision, actor, step, seat);
    }

    private static ShadowReplaySelection CreateSelectionForPlayer(Decision decision, Player actor, JsonObject step, int? seat)
    {
        if (decision.Kind != DecisionKind.CardSelect ||
            decision.Source is not ICardSelectHostView view ||
            decision.Context is not CardSelectContext context)
        {
            throw new InvalidOperationException("The replay contains a player choice but the host is not at a card-selection frame.");
        }

        List<CardModel> picks = new List<CardModel>();
        int? choiceType = Int32(step, "choiceType");
        if (!choiceType.HasValue)
        {
            throw new InvalidOperationException("The replay's player choice has no readable type.");
        }

        switch (choiceType.Value)
        {
            case 1: // CanonicalCard: match the canonical model id to exactly one candidate.
            {
                foreach (string id in StringArray(step, "choiceCanonicalCardIds"))
                {
                    List<CardModel> matches = view.RawOptions.Where(card => card.Id.Entry == id).ToList();
                    if (matches.Count != 1)
                    {
                        throw new InvalidOperationException(
                            "Canonical card choice '" + id + "' matched " + matches.Count + " host candidates.");
                    }
                    picks.Add(matches[0]);
                }
                break;
            }

            case 2: // CombatCard: exact live card instance from the combat-card database.
            {
                foreach (int index in IntArray(step, "choiceCombatCardIndexes"))
                {
                    if (!NetCombatCardDb.Instance.TryGetCard((uint)index, out CardModel? card) || card == null)
                    {
                        throw new InvalidOperationException("Combat-card choice index " + index + " is not present in the restored combat.");
                    }
                    if (!view.RawOptions.Any(candidate => ReferenceEquals(candidate, card)))
                    {
                        throw new InvalidOperationException("The combat-card choice is not a candidate in the current selection frame.");
                    }
                    picks.Add(card);
                }
                break;
            }

            case 3: // DeckCard: index into the restored player's persistent deck.
            {
                IReadOnlyList<CardModel> deck = actor.Deck.Cards;
                foreach (int index in IntArray(step, "choiceDeckCardIndexes"))
                {
                    if (index < 0 || index >= deck.Count)
                    {
                        throw new InvalidOperationException("Deck-card choice index " + index + " is outside the restored deck.");
                    }
                    CardModel card = deck[index];
                    if (!view.RawOptions.Any(candidate => ReferenceEquals(candidate, card)))
                    {
                        throw new InvalidOperationException("The deck-card choice is not a candidate in the current selection frame.");
                    }
                    picks.Add(card);
                }
                break;
            }

            case 6: // Index: indexes are relative to the raw list passed to the game's selector.
            {
                foreach (int index in IntArray(step, "choiceIndexes"))
                {
                    if (index < 0)
                    {
                        continue; // Negative index is the game's explicit skip sentinel.
                    }
                    if (index >= view.RawOptions.Count)
                    {
                        throw new InvalidOperationException("Selection index " + index + " is outside the raw candidate list.");
                    }
                    picks.Add(view.RawOptions[index]);
                }
                break;
            }

            case 4:
                throw new InvalidOperationException("MutableCard player choices are not decoded by the live Scry replay contract.");
            case 5:
                throw new InvalidOperationException("Player-target choices are not supported by the single-seat combat replay adapter.");
            default:
                throw new InvalidOperationException("Unsupported player-choice type " + choiceType.Value + ".");
        }

        return new ShadowReplaySelection(view, context, picks, seat);
    }

    private static string? String(JsonObject obj, string name)
    {
        JsonNode? node = obj[name];
        if (node is JsonValue value && value.TryGetValue(out string? text))
        {
            return text;
        }
        return null;
    }

    private static int? Int32(JsonObject obj, string name)
    {
        JsonNode? node = obj[name];
        if (node is not JsonValue value) return null;
        if (value.TryGetValue(out int number)) return number;
        if (value.TryGetValue(out long wide) && wide >= int.MinValue && wide <= int.MaxValue) return (int)wide;
        if (value.TryGetValue(out bool flag)) return flag ? 1 : 0;
        return null;
    }

    private static uint? UInt32(JsonObject obj, string name)
    {
        JsonNode? node = obj[name];
        if (node is not JsonValue value) return null;
        if (value.TryGetValue(out uint number)) return number;
        if (value.TryGetValue(out int signed) && signed >= 0) return (uint)signed;
        if (value.TryGetValue(out long wide) && wide >= 0 && wide <= uint.MaxValue) return (uint)wide;
        return null;
    }

    private static ulong? UInt64(JsonObject obj, string name)
    {
        JsonNode? node = obj[name];
        if (node is not JsonValue value) return null;
        if (value.TryGetValue(out ulong number)) return number;
        if (value.TryGetValue(out long signed) && signed >= 0) return (ulong)signed;
        if (value.TryGetValue(out string? text) && ulong.TryParse(text, out ulong parsed)) return parsed;
        return null;
    }

    private static IEnumerable<int> IntArray(JsonObject obj, string name)
    {
        if (obj[name] is not JsonArray array)
        {
            throw new InvalidOperationException("Player choice field '" + name + "' is missing.");
        }
        foreach (JsonNode? item in array)
        {
            if (item is JsonValue value && value.TryGetValue(out int number))
            {
                yield return number;
            }
            else
            {
                throw new InvalidOperationException("Player choice field '" + name + "' contains a non-integer.");
            }
        }
    }

    private static IEnumerable<string> StringArray(JsonObject obj, string name)
    {
        if (obj[name] is not JsonArray array)
        {
            throw new InvalidOperationException("Player choice field '" + name + "' is missing.");
        }
        foreach (JsonNode? item in array)
        {
            if (item is JsonValue value && value.TryGetValue(out string? text) && text != null)
            {
                yield return text;
            }
            else
            {
                throw new InvalidOperationException("Player choice field '" + name + "' contains a non-string.");
            }
        }
    }
}

/// <summary>
/// Advances one choice through a production CARD_SELECT frame. The host must
/// offer every recorded selection and any required confirmation action.
/// </summary>
internal sealed class ShadowReplaySelection
{
    private readonly ICardSelectHostView _view;
    private readonly CardSelectContext _context;
    private readonly IReadOnlyList<CardModel> _picks;
    private readonly int? _seat;
    private int _next;

    public bool AllPicksApplied => _next == _picks.Count;
    public bool Completed { get; private set; }
    public bool CanCloseFrame => Completed || AllPicksApplied;
    public bool IsCurrentFrame(Decision decision) =>
        decision.Kind == DecisionKind.CardSelect && ReferenceEquals(decision.Source, _view) &&
        (!_seat.HasValue || (decision.ActingSeat == _seat.Value &&
            decision.SeatMask == (1 << _seat.Value) && decision.Actions.All(row => row.Seat == _seat.Value)));

    public ShadowReplaySelection(ICardSelectHostView view, CardSelectContext context, IReadOnlyList<CardModel> picks, int? seat = null)
    {
        _view = view;
        _context = context;
        _picks = picks;
        _seat = seat;
    }

    public int Next(Decision decision)
    {
        if (!IsCurrentFrame(decision))
        {
            throw new InvalidOperationException("The host changed card-selection frames while a recorded choice was being applied.");
        }
        if (Completed)
        {
            throw new InvalidOperationException("The host kept a card-selection frame open after the recorded answer completed.");
        }

        if (_picks.Count == 0)
        {
            int skip = Find(decision, Verb.Skip);
            if (skip >= 0)
            {
                Completed = true;
                return skip;
            }
            int confirmEmpty = Find(decision, Verb.ConfirmSelection);
            if (confirmEmpty >= 0)
            {
                Completed = true;
                return confirmEmpty;
            }
            return -1;
        }

        if (_next < _picks.Count)
        {
            CardModel instance = _picks[_next];
            int ordinal = _view.OrdinalOf(instance);
            int action = ordinal < 0 ? -1 : FindSelect(decision, ordinal);
            if (action < 0)
            {
                return -1;
            }
            if (_context.Merged && !_view.PreferInstance(instance))
            {
                return -1;
            }
            _next++;
            return action;
        }

        int confirm = Find(decision, Verb.ConfirmSelection);
        if (confirm < 0)
        {
            return -1;
        }
        Completed = true;
        return confirm;
    }

    private static int Find(Decision decision, Verb verb)
    {
        for (int i = 0; i < decision.Actions.Count; i++)
        {
            if (decision.Actions[i].Verb == verb) return i;
        }
        return -1;
    }

    private static int FindSelect(Decision decision, int ordinal)
    {
        for (int i = 0; i < decision.Actions.Count; i++)
        {
            LegalAction action = decision.Actions[i];
            if (action.Verb == Verb.SelectCard && action.Source.Kind == RefKind.Card && action.Source.Index == ordinal)
            {
                return i;
            }
        }
        return -1;
    }
}

// Pure target check shared with the host compatibility regression test.
public static class PotionTarget
{
    public static bool Matches(ulong owner, ulong? player, uint? target, uint? selfId,
        bool localOrNone, uint? offered)
    {
        if (player.HasValue && player.Value != owner) return false;
        if (localOrNone) return !target.HasValue || target == selfId;
        return !player.HasValue && target.HasValue && target == offered;
    }
}
