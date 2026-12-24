using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MegaCrit.Sts2.Core.Entities.Models;
using MegaCrit.Sts2.Core.Entities.Multiplayer;
using MegaCrit.Sts2.Core.GameActions;
using MegaCrit.Sts2.Core.GameActions.Multiplayer;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Multiplayer.Replay;
using MegaCrit.Sts2.Core.Multiplayer.Serialization;
using MegaCrit.Sts2.Core.Saves;
using SpireHost.Replay;

namespace SpireHost.Search;

// Reconstruct game-authored event data, not game actions inferred from names.
// Game serialization/ToGameAction is the authority for the replay.
internal sealed record MultiplayerPrefixInput(McrFile File, ulong LocalId, int LocalSeat,
    IReadOnlyDictionary<uint,uint> ExpectedChecksums, JsonObject ExpectedLive)
{
    internal static MultiplayerPrefixInput Parse(JsonObject req)
    {
        JsonObject plan = Obj(req["plan"]);
        if (Str(plan,"version") != "v0.115.0" || Str(plan,"commit") != "5b7e59a8" ||
            U32(plan,"modelHash") != ModelIdSerializationCache.Hash)
            throw Invalid();
        string json = Str(plan,"json");
        if (Encoding.UTF8.GetByteCount(json) > 16 * 1024 * 1024 ||
            !Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(json)))
                .Equals(Str(plan,"sha256"),StringComparison.OrdinalIgnoreCase)) throw Invalid();
        var roster = Arr(plan["roster"]).Select(Id).ToArray();
        int seat = I32(plan,"localSeat");
        if (roster.Length<2 || roster.Length>4 || roster.Distinct().Count()!=roster.Length || seat<0 || seat>=roster.Length ||
            roster[seat]!=Id(plan["local"])) throw Invalid();
        SerializableRun save = JsonSerializer.Deserialize(json, JsonSerializationUtility.GetTypeInfo<SerializableRun>())
            ?? throw Invalid();
        if (save.PreFinishedRoom!=null || save.Players.Count!=roster.Length ||
            !save.Players.Select(p=>p.NetId).SequenceEqual(roster) ||
            save.StartTime!=plan["start"]?.GetValue<long>() ||
            save.CurrentActIndex!=I32(plan,"act") || save.Modifiers.Count!=0 ||
            save.SerializableRng.Rngs.Count==0 || save.Players.Any(p=>p.Rng.Rngs.Count==0))
            throw Invalid();
        JsonObject h = Obj(plan["header"]);
        var replay = new CombatReplay
        {
            version="v0.115.0",gitCommit="5b7e59a8",modelIdHash=ModelIdSerializationCache.Hash,
            serializableRun=save,choiceIds=Arr(h["choiceIds"]).Select(v=>U32(v)).ToList(),
            rewardIds=Arr(h["rewardIds"]).Select(v=>checked((int)U32(v))).ToList(),
            nextActionId=U32(h,"nextActionId"),nextHookId=U32(h,"nextHookId"),nextChecksumId=U32(h,"nextChecksumId"),
        };
        if (replay.choiceIds.Count>roster.Length || replay.rewardIds.Count!=roster.Length) throw Invalid();
        JsonArray events=Arr(req["replayEvents"]);
        if(events.Count>16384) throw Invalid();
        for(int i=0;i<events.Count;i++)
        {
            JsonObject row=Obj(events[i]);
            if(I32(row,"index")!=i || row["complete"]?.GetValue<bool>()!=true) throw Invalid();
            replay.events.Add(Event(row, roster));
        }
        var checksums=new Dictionary<uint,uint>();
        JsonArray expected=Arr(req["expectedChecksums"]);
        if(expected.Count>16384) throw Invalid();
        for(int i=0;i<expected.Count;i++)
        {
            JsonObject row=Obj(expected[i]);
            uint id=U32(row,"id");
            if(id != (ulong)replay.nextChecksumId+(uint)i || !checksums.TryAdd(id,U32(row,"checksum")))
                throw Invalid();
        }
        JsonObject live=Obj(req["expectedLiveState"]);
        if(I32(live,"projected_seat")!=seat) throw Invalid();
        return new MultiplayerPrefixInput(new McrFile {Path="reliquary-memory.mcr",Replay=replay,MapNode=true},
            roster[seat],seat,checksums,live);
    }

    private static CombatReplayEvent Event(JsonObject row, ulong[] roster)
    {
        string kind=Str(row,"kind");
        if(kind=="resume-action")
            return new CombatReplayEvent {eventType=CombatReplayEventType.ResumeAction,actionId=U32(row,"actionId")};
        ulong owner=Id(row["playerId"]);
        if(!roster.Contains(owner)) throw Invalid();
        if(kind=="hook-action")
        {
            int type=I32(row,"gameActionType");
            if(!Enum.IsDefined(typeof(GameActionType),type))throw Invalid();
            return new CombatReplayEvent {eventType=CombatReplayEventType.HookAction,playerId=owner,
                hookId=U32(row,"hookId"),gameActionType=(GameActionType)type};
        }
        if(kind=="game-action")
        {
            INetAction action=Str(row,"actionType") switch
            {
                "NetPlayCardAction" => new NetPlayCardAction {card=CombatCard(U32(row,"cardIndex")),
                    modelId=CardId(Str(row,"modelId")),targetId=OptU32(row,"targetId")},
                "NetUsePotionAction" => new NetUsePotionAction {potionIndex=U32(row,"potionIndex"),
                    targetId=OptU32(row,"targetId"),targetPlayerId=OptPlayer(row,"targetPlayerId",roster),
                    enqueuedInCombat=Bool(row,"enqueuedInCombat")},
                "NetDiscardPotionGameAction"=>new NetDiscardPotionGameAction {potionSlotIndex=U32(row,"potionSlotIndex"),
                    wasEnqueuedInCombat=Bool(row,"wasEnqueuedInCombat")},
                "NetEndPlayerTurnAction"=>new NetEndPlayerTurnAction{turnNumber=I32(row,"combatRound")},
                "NetUndoEndPlayerTurnAction"=>new NetUndoEndPlayerTurnAction{turnNumber=I32(row,"combatRound")},
                "NetReadyToBeginEnemyTurnAction"=>new NetReadyToBeginEnemyTurnAction(),
                _=>throw Invalid(),
            };
            return new CombatReplayEvent {eventType=CombatReplayEventType.GameAction,playerId=owner,action=action};
        }
        if(kind=="player-choice")
        {
            var choice=new NetPlayerChoiceResult {type=(PlayerChoiceType)I32(row,"choiceType")};
            switch(choice.type)
            {
                case PlayerChoiceType.CanonicalCard:
                    choice.canonicalCards=Arr(row["choiceCanonicalCardIds"]).Select(v=>ModelDb.GetById<CardModel>(CardId(v?.GetValue<string>()??throw Invalid()))).ToList();
                    break;
                case PlayerChoiceType.CombatCard:
                    choice.combatCards=Arr(row["choiceCombatCardIndexes"]).Select(v=>CombatCard(U32(v))).ToList();
                    break;
                case PlayerChoiceType.DeckCard:
                    choice.deckCards=Arr(row["choiceDeckCardIndexes"]).Select(v=>DeckCard(U32(v))).ToList();
                    break;
                case PlayerChoiceType.Player:
                    choice.playerId=OptPlayer(row,"choicePlayerId",roster);
                    break;
                case PlayerChoiceType.Index:
                    choice.indexes=Arr(row["choiceIndexes"]).Select(v=>v?.GetValue<int>()??throw Invalid()).ToList();
                    break;
                default:throw Invalid(); // MutableCard is not represented by the native event wire.
            }
            return new CombatReplayEvent {eventType=CombatReplayEventType.PlayerChoice,playerId=owner,
                choiceId=U32(row,"choiceId"),playerChoiceResult=choice};
        }
        throw Invalid();
    }

    private static ModelId CardId(string entry) => new ModelId(ModelId.SlugifyCategory<CardModel>(),entry);
    private static NetCombatCard CombatCard(uint index)
    {
        if(index>ushort.MaxValue)throw Invalid();
        return NetCombatCard.ForTesting(index);
    }
    private static NetDeckCard DeckCard(uint index)
    {
        if(index>ushort.MaxValue)throw Invalid();
        // Let the pinned game's own packet reader populate its private setter.
        var writer=new PacketWriter();
        writer.WriteUInt(index,16);
        var reader=new PacketReader();
        reader.Reset(writer.Buffer.AsSpan(0,writer.BytePosition).ToArray());
        return reader.Read<NetDeckCard>();
    }
    private static ulong? OptPlayer(JsonObject obj,string key,ulong[] roster)
    {
        if(!obj.ContainsKey(key))throw Invalid();
        if(obj[key]==null)return null;
        ulong id=Id(obj[key]);
        return roster.Contains(id)?id:throw Invalid();
    }
    private static ulong Id(JsonNode? node)
    {
        if(node is not JsonValue val||!val.TryGetValue(out string? text)||
           !ulong.TryParse(text,NumberStyles.None,CultureInfo.InvariantCulture,out ulong n)||
           n.ToString(CultureInfo.InvariantCulture)!=text)throw Invalid();
        return n;
    }
    private static uint? OptU32(JsonObject obj,string key)
    {
        if(!obj.ContainsKey(key))throw Invalid();
        return obj[key]==null?null:U32(obj[key]);
    }
    private static uint U32(JsonObject obj,string key)=>U32(obj[key]);
    private static uint U32(JsonNode? node)
    {
        if(node is JsonValue val&&val.TryGetValue(out uint n))return n;
        throw Invalid();
    }
    private static int I32(JsonObject obj,string key)=>obj[key]?.GetValue<int>()??throw Invalid();
    private static bool Bool(JsonObject obj,string key)=>obj[key]?.GetValue<bool>()??throw Invalid();
    private static string Str(JsonObject obj,string key)=>obj[key]?.GetValue<string>()??throw Invalid();
    private static JsonObject Obj(JsonNode? n)=>n as JsonObject??throw Invalid();
    private static JsonArray Arr(JsonNode? n)=>n as JsonArray??throw Invalid();
    private static InvalidOperationException Invalid()=>new InvalidOperationException("Multiplayer replay input is incomplete or inconsistent.");
}
