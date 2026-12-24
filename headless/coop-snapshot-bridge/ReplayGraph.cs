using Microsoft.Diagnostics.Runtime.Interfaces;
using System.Globalization;
using System.Text.Json.Nodes;

internal static class ReplayGraph
{
    private static JsonNode? Number(uint? value)=>value.HasValue?JsonValue.Create(value.Value):null;
    private static JsonNode? EnumNumber(Slot? slot)=>slot.HasValue?JsonValue.Create(slot.Value.Enum()):null;
    private static JsonNode? NullableUInt(IClrValue obj,string field)=>Number(Slot.Member(obj,field).Nullable()?.UInt());
    private static JsonNode? NullableId(IClrValue obj,string field)=>JsonValue.Create(Slot.Member(obj,field).OptionalId());

    internal static JsonArray Events(IClrValue list,int expected)
    {
        var (array,count,_)=TypedMemory.List(list,16384);
        if(count!=expected)throw new SnapshotFailure("event-count");
        var result=new JsonArray();
        for(int i=0;i<count;i++)result.Add(Event(Slot.At(array,i).Object()));
        return result;
    }

    private static JsonObject Event(IClrValue ev)
    {
        TypedMemory.RequireClass(ev,"MegaCrit.Sts2.Core.Multiplayer.Replay.CombatReplayEvent");
        int kind=Slot.Member(ev,"eventType").Enum();
        var fields=new JsonObject{["eventType"]=kind};
        if(kind!=3)
        {
            fields["playerId"]=NullableId(ev,"playerId");
            if(fields["playerId"] is null)throw new SnapshotFailure("event-owner");
        }
        switch(kind)
        {
            case 1:
                fields["action"]=Action(Slot.Member(ev,"action").Object());
                break;
            case 2:
                fields["hookId"]=NullableUInt(ev,"hookId");
                fields["gameActionType"]=EnumNumber(Slot.Member(ev,"gameActionType").Nullable());
                break;
            case 3: fields["actionId"]=NullableUInt(ev,"actionId");break;
            case 4:
                fields["choiceId"]=NullableUInt(ev,"choiceId");
                var choice=Slot.Member(ev,"playerChoiceResult").Nullable()??throw new SnapshotFailure("choice-result");
                fields["playerChoiceResult"]=Choice(choice.Struct());
                break;
            default:throw new SnapshotFailure("event-type");
        }
        return TypedMemory.Node(TypedMemory.Name(ev),fields);
    }
    private static JsonObject NetCard(IClrValue card,string member)
    {
        var type=TypedMemory.Name(card);
        if(type!=("MegaCrit.Sts2.Core.Entities.Multiplayer."+(member=="CombatCardIndex"?"NetCombatCard":"NetDeckCard")))
            throw new SnapshotFailure("net-card-type");
        uint id=Slot.Member(card,member,true).UInt();
        if(id>ushort.MaxValue)throw new SnapshotFailure("net-card-index");
        return TypedMemory.Node(type,new(){[member]=id});
    }
    private static JsonObject Action(IClrValue action)
    {
        string type=TypedMemory.Name(action);
        const string prefix="MegaCrit.Sts2.Core.GameActions.";
        if(!type.StartsWith(prefix,StringComparison.Ordinal))throw new SnapshotFailure("action-type");
        var fields=new JsonObject();
        switch(type[prefix.Length..])
        {
            case "NetPlayCardAction":
                fields["card"]=NetCard(Slot.Member(action,"card").Struct(),"CombatCardIndex");
                fields["modelId"]=CheckpointGraph.Model(Slot.Member(action,"modelId").Object());
                fields["targetId"]=NullableUInt(action,"targetId");break;
            case "NetUsePotionAction":
                fields["potionIndex"]=Slot.Member(action,"potionIndex").UInt();
                fields["targetId"]=NullableUInt(action,"targetId");
                fields["targetPlayerId"]=NullableId(action,"targetPlayerId");
                fields["enqueuedInCombat"]=Slot.Member(action,"enqueuedInCombat").Bool();break;
            case "NetDiscardPotionGameAction":
                fields["potionSlotIndex"]=Slot.Member(action,"potionSlotIndex").UInt();
                fields["wasEnqueuedInCombat"]=Slot.Member(action,"wasEnqueuedInCombat").Bool();break;
            case "NetEndPlayerTurnAction":
            case "NetUndoEndPlayerTurnAction":
                fields["turnNumber"]=Slot.Member(action,"turnNumber").Int();break;
            case "NetReadyToBeginEnemyTurnAction":break;
            default:throw new SnapshotFailure("action-type");
        }
        return TypedMemory.Node(type,fields);
    }
    private static JsonObject Choice(IClrValue choice)
    {
        TypedMemory.RequireClass(choice,"MegaCrit.Sts2.Core.Entities.Multiplayer.NetPlayerChoiceResult");
        int type=Slot.Member(choice,"type").Enum();
        var fields=new JsonObject{["type"]=type};
        switch(type)
        {
            case 1:fields["canonicalCards"]=TypedMemory.ListNode(TypedMemory.Required(choice,"canonicalCards"),4096,c=>{
                var card=c.Object();
                return TypedMemory.Node(TypedMemory.Name(card),new(){["Id"]=CheckpointGraph.Model(TypedMemory.Required(card,"Id",true))});
            });break;
            case 2:fields["combatCards"]=TypedMemory.ListNode(TypedMemory.Required(choice,"combatCards"),4096,c=>NetCard(c.Struct(),"CombatCardIndex"));break;
            case 3:fields["deckCards"]=TypedMemory.ListNode(TypedMemory.Required(choice,"deckCards"),4096,c=>NetCard(c.Struct(),"DeckIndex"));break;
            case 5:fields["playerId"]=NullableId(choice,"playerId");break;
            case 6:fields["indexes"]=TypedMemory.ListNode(TypedMemory.Required(choice,"indexes"),4096,c=>JsonValue.Create(c.Int()));break;
            default:throw new SnapshotFailure("choice-type");
        }
        return TypedMemory.Node(TypedMemory.Name(choice),fields);
    }
}
