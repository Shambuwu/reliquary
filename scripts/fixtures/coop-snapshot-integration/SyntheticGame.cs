// Source-shaped test types. Only used in a self-owned synthetic process.
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Entities.Multiplayer;
using MegaCrit.Sts2.Core.Multiplayer.Replay;
using MegaCrit.Sts2.Core.Saves;
using MegaCrit.Sts2.Core.Saves.Runs;
using SyntheticCheckpoint;
using MegaCrit.Sts2.Core.Localization.DynamicVars;
namespace MegaCrit.Sts2.Core.Context {
    public static class LocalContext { public static ulong? NetId {get;set;}=76561198000000001UL; }
}
namespace MegaCrit.Sts2.Core.Multiplayer { public sealed class NetClientGameService{} }
namespace MegaCrit.Sts2.Core.Entities.Players {
    public sealed class Creature { public int _currentHp=23,_maxHp=70,_block=4; }
    public sealed class PlayerCombatState { public int _energy=2,_stars=0; }
    public sealed class Player {
        public ulong NetId {get;set;}
        public Creature Creature {get;set;}=new();
        public PlayerCombatState PlayerCombatState {get;set;}=new();
        public int MaxEnergy {get;set;}=3;
    }
}
namespace MegaCrit.Sts2.Core.Entities.Multiplayer {
    public enum CombatReplayEventType { None=0,GameAction=1,HookAction=2,ResumeAction=3,PlayerChoice=4 }
    public enum PlayerChoiceType { None=0,CanonicalCard=1,CombatCard=2,DeckCard=3,MutableCard=4,Player=5,Index=6 }
    public enum GameActionType { None=0,One=1,Two=2,Three=3,Four=4 }
    public struct NetCombatCard { public uint CombatCardIndex {get;set;} }
    public struct NetDeckCard { public uint DeckIndex {get;set;} }
    public struct NetPlayerChoiceResult {
        public PlayerChoiceType type;
        public List<CardModel>? canonicalCards;
        public List<NetCombatCard>? combatCards;
        public List<NetDeckCard>? deckCards;
        public List<int>? indexes;
        public ulong? playerId;
    }
    public struct NetChecksumData { public uint id,checksum; }
}
namespace MegaCrit.Sts2.Core.GameActions {
    public struct NetPlayCardAction { public NetCombatCard card; public ModelId modelId; public uint? targetId; }
    public struct NetUsePotionAction { public uint potionIndex;public uint? targetId;public ulong? targetPlayerId;public bool enqueuedInCombat; }
}
namespace MegaCrit.Sts2.Core.Multiplayer.Replay {
    public struct CombatReplayEvent {
        public CombatReplayEventType eventType;public ulong? playerId;public object? action;public uint? hookId,actionId,choiceId;
        public GameActionType? gameActionType; public NetPlayerChoiceResult? playerChoiceResult;
    }
    public struct ReplayChecksumData { public NetChecksumData checksumData; }
    public sealed class CombatReplay {
        public string version="v0.115.0",gitCommit="5b7e59a8";
        public uint modelIdHash=42,nextActionId=1,nextChecksumId=9,nextHookId=2;
        public List<uint> choiceIds=new(){0,0,0};
        public List<int> rewardIds=new(){0,0,0};
        public SerializableRun serializableRun=new();
        public List<CombatReplayEvent> events=new();
        public List<ReplayChecksumData> checksumData=new();
    }
    public sealed class CombatReplayWriter {
        public CombatReplay _replay=new();
    }
}
namespace MegaCrit.Sts2.Core.Runs {
    public sealed class RunState { public List<Player> _players=new(); }
    public sealed class RunManager {
        public static RunManager Instance {get;}=new();
        public long _startTime=77;
        private RunState State {get;set;}=new();
        public object NetService {get;set;}=new MegaCrit.Sts2.Core.Multiplayer.NetClientGameService();
        public CombatReplayWriter CombatReplayWriter {get;set;}=new();
        public void Populate(){
            var ids=new[]{76561198000000000UL,76561198000000001UL,ulong.MaxValue};
            var replay=CombatReplayWriter._replay;
            replay.serializableRun.StartTime=77;
            replay.serializableRun.SchemaVersion=17;
            replay.serializableRun.SerializableRng.Seed="SYNTHETIC";
            replay.serializableRun.SerializableRng.Rngs[RunRngType.E0]=new SerializableRng{counter=1,state0=ulong.MaxValue,state1=9007199254740993UL,state2=9007199254740992UL,state3=0};
            foreach(var id in ids){
                State._players.Add(new Player{NetId=id,Creature=new Creature{_currentHp=id==ids[1]?23:55}});
                var player=new SerializablePlayer{NetId=id,CharacterId=new ModelId{Category="CHARACTER",Entry="SILENT"},CurrentHp=id==ids[1]?23:55,MaxHp=70,MaxEnergy=3};
                player.Rng.Seed=9007199254740993UL;
                player.Rng.Rngs[PlayerRngType.E0]=new SerializableRng{counter=2,state0=ulong.MaxValue,state1=9007199254740993UL,state2=1,state3=0};
                player.Deck.Add(new SerializableCard{Id=new ModelId{Category="CARD",Entry="STRIKE"},CurrentUpgradeLevel=1,FloorAddedToDeck=4});
                replay.serializableRun.Players.Add(player);
            }
            replay.serializableRun.VisitedMapCoords.Add(new MapCoord{col=2,row=4});
            replay.serializableRun.Acts.Add(new SerializableActModel{Id=new ModelId{Category="ACT",Entry="TEST"}});
            replay.serializableRun.SerializableRng.Rngs[RunRngType.E1]=new SerializableRng{state0=3};
            replay.serializableRun.SerializableRng.Rngs.Remove(RunRngType.E1); // real .NET dictionary hole
            var point=new MapPointHistoryEntry{MapPointType=MapPointType.E5};
            point.Rooms.Add(new MapPointRoomHistoryEntry{RoomType=RoomType.E1,ModelId=new ModelId{Category="ENCOUNTER",Entry="TEST"}});
            var stats=new PlayerMapPointHistoryEntry{PlayerId=ids[1],CurrentHp=23,MaxHp=70};
            stats.AncientChoices.Add(new AncientChoiceHistoryEntry{Title=new LocString("events","NEOW.pages.INITIAL.options.PRECISE_SCISSORS.title"),WasChosen=true});
            stats.EventChoices.Add(new EventOptionHistoryEntry{Title=new LocString("events","test"),Variables=new Dictionary<string,object>{
                ["plain"]="hello",["flag"]=true,["amount"]=1.23m,
                ["baseDynamic"]=new DynamicVar(-4.25m),["stringDynamic"]=new StringVar("label"),
                ["derivedString"]=new DerivedStringVar("derived-label"),["nullableString"]=new StringVar(null),
                ["omitNumber"]=new DerivedNumberVar(9m),["omitInt"]=42,["omitNull"]=null!,
                ["omitObject"]=new object()}});
            point.PlayerStats.Add(stats);
            replay.serializableRun.MapPointHistory.Add(new List<MapPointHistoryEntry>{point});
            // Game action, potion target, nested player choice with precise ID,
            // combat-card choice, hooks and resumes. The actual action is boxed.
            replay.events.Add(new(){eventType=CombatReplayEventType.GameAction,playerId=ids[1],
              action=new MegaCrit.Sts2.Core.GameActions.NetPlayCardAction{card=new NetCombatCard{CombatCardIndex=2},modelId=new ModelId{Category="CARD",Entry="STRIKE"},targetId=3}});
            replay.events.Add(new(){eventType=CombatReplayEventType.GameAction,playerId=ids[2],
              action=new MegaCrit.Sts2.Core.GameActions.NetUsePotionAction{potionIndex=0,targetPlayerId=ids[1],enqueuedInCombat=true}});
            replay.events.Add(new(){eventType=CombatReplayEventType.PlayerChoice,playerId=ids[2],choiceId=0,
              playerChoiceResult=new NetPlayerChoiceResult{type=PlayerChoiceType.Player,playerId=ids[0]}});
            replay.events.Add(new(){eventType=CombatReplayEventType.PlayerChoice,playerId=ids[1],choiceId=1,
              playerChoiceResult=new NetPlayerChoiceResult{type=PlayerChoiceType.CombatCard,combatCards=new(){new NetCombatCard{CombatCardIndex=2}}}});
            replay.events.Add(new(){eventType=CombatReplayEventType.HookAction,playerId=ids[0],hookId=2,gameActionType=GameActionType.Two});
            replay.events.Add(new(){eventType=CombatReplayEventType.ResumeAction,actionId=4});
            replay.checksumData.Add(new(){checksumData=new(){id=9,checksum=uint.MaxValue}});
        }
    }
}
