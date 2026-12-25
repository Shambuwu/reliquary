// Source-shaped contracts for compiling Reliquary's two prefix source files
// without proprietary game assemblies. This is NOT a game simulation.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization.Metadata;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Entities.Multiplayer;
using MegaCrit.Sts2.Core.Entities.Models;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.GameActions;
using MegaCrit.Sts2.Core.GameActions.Multiplayer;
using MegaCrit.Sts2.Core.Multiplayer.Replay;
using MegaCrit.Sts2.Core.Multiplayer.Serialization;
using MegaCrit.Sts2.Core.Saves;
using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Rooms;
using SpireHost.Driver;
using SpireHost.Replay;
using SpireHost.Search;
namespace MegaCrit.Sts2.Core.Entities.Models {
 public enum PlayerChoiceType { None,CanonicalCard,CombatCard,DeckCard,MutableCard,Player,Index }
}
namespace MegaCrit.Sts2.Core.Entities.Multiplayer {
 public enum GameActionType { None,Combat,CombatPlayPhaseOnly,NonCombat,Any }
 public struct NetCombatCard {
  public uint CombatCardIndex {get;private set;}
  public static NetCombatCard ForTesting(uint n)=>new(){CombatCardIndex=n};
  public static NetCombatCard FromModel(CardModel c)=>ForTesting(c.Index);
 }
 public struct NetDeckCard {public uint DeckIndex{get;private set;} public static NetDeckCard Fixture(uint n)=>new(){DeckIndex=n};}
 public struct NetPlayerChoiceResult { public PlayerChoiceType type; public List<CardModel>? canonicalCards;
  public List<NetCombatCard>? combatCards; public List<NetDeckCard>? deckCards; public ulong? playerId;public List<int>? indexes; }
}
namespace MegaCrit.Sts2.Core.Entities.Creatures {
 public class Creature {
  public uint? CombatId {get;set;} public bool IsAlive=>!IsDead; public bool IsDead=>CurrentHp==0;
  public bool IsPlayer {get;set;} public bool IsHittable=>true; public bool IsEnemy=>!IsPlayer;
  public MonsterModel? Monster{get;set;} public int CurrentHp {get;set;}=20;public int Block {get;set;} public ModelId ModelId=new("MONSTER","TEST");
 }
}
namespace MegaCrit.Sts2.Core.Entities.Cards {
 public enum TargetType{Self,AnyEnemy,AnyAlly,AllEnemies,RandomEnemy}
 public enum PileType{Hand}
 public static class PileExtension {public static CardPile GetPile(this PileType _,Player p)=>p.Hand;}
 public class CardPile {public IReadOnlyList<CardModel> Cards {get;set;}=Array.Empty<CardModel>();}
}
namespace MegaCrit.Sts2.Core.Models {
 public record ModelId(string Category,string Entry){public static string SlugifyCategory<T>()=>"CARD";}
 public class MonsterModel {public MegaCrit.Sts2.Core.Random.Rng Rng=new();}
 public class EnergyCost {public int GetResolved()=>1;}
 public class CardModel {
  public ModelId Id {get;set;}=new("CARD","STRIKE");public uint Index {get;set;}
  public int CurrentUpgradeLevel=>0;public EnergyCost EnergyCost=new();public TargetType TargetType=>TargetType.AnyEnemy;
  public bool CanPlay(out int a,out int b){a=b=0;return true;} public bool CanPlayTargeting(Creature? t)=>t!=null;
 }
 public static class ModelDb {public static T GetById<T>(ModelId id) where T:new()=>new T();}
}
namespace MegaCrit.Sts2.Core.Entities.Players {
 public class PlayerCombatState { public int Energy {get;set;}=3; }
 public class Player {public ulong NetId;public Creature Creature=new(){IsPlayer=true};public PlayerCombatState? PlayerCombatState=new(); public CardPile Hand=new(); public PlayerRng PlayerRng=new();}
 public class PlayerRng {public PlayerRngData ToSerializable()=>new();}
 public class PlayerRngData {public ulong Seed{get;set;}=1;public Dictionary<int,SerializableRng> Rngs{get;set;}=new(){{0,new()}};}
}
namespace MegaCrit.Sts2.Core.GameActions.Multiplayer {
 public interface INetAction {GameAction ToGameAction(Player p);}
 public class NetCombatCardDb {public static NetCombatCardDb Instance=new();public bool TryGetCardId(CardModel c,out uint id){id=c.Index;return true;}}
}
namespace MegaCrit.Sts2.Core.GameActions {
 public class GameAction{}
 public struct NetPlayCardAction:INetAction {public NetCombatCard card;public ModelId modelId;public uint? targetId; public GameAction ToGameAction(Player p)=>new();}
 public struct NetUsePotionAction:INetAction {public uint potionIndex;public uint? targetId;public ulong? targetPlayerId;public bool enqueuedInCombat;public GameAction ToGameAction(Player p)=>new();}
 public struct NetDiscardPotionGameAction:INetAction {public uint potionSlotIndex;public bool wasEnqueuedInCombat;public GameAction ToGameAction(Player p)=>new();}
 public struct NetEndPlayerTurnAction:INetAction {public int turnNumber;public GameAction ToGameAction(Player p)=>new();}
 public struct NetUndoEndPlayerTurnAction:INetAction {public int turnNumber;public GameAction ToGameAction(Player p)=>new();}
 public struct NetReadyToBeginEnemyTurnAction:INetAction {public GameAction ToGameAction(Player p)=>new();}
}
namespace MegaCrit.Sts2.Core.Multiplayer.Serialization {
 public static class ModelIdSerializationCache {public static uint Hash=>42;}
 public class PacketWriter {public byte[] Buffer=new byte[16];public int BytePosition=2;
  public void WriteUInt(uint value,int bits)=>BitConverter.GetBytes(value).CopyTo(Buffer,0);}
 public class PacketReader {private byte[] b=new byte[2];public void Reset(byte[] v)=>b=v;
  public T Read<T>()=>(T)(object)NetDeckCard.Fixture(BitConverter.ToUInt16(b,0));}
}
namespace MegaCrit.Sts2.Core.Multiplayer.Replay {
 public enum CombatReplayEventType { None,GameAction,HookAction,ResumeAction,PlayerChoice }
 public struct CombatReplayEvent {public CombatReplayEventType eventType;public ulong? playerId;public INetAction? action;
 public uint? hookId,actionId,choiceId;public GameActionType? gameActionType;public NetPlayerChoiceResult? playerChoiceResult;}
 public class CombatReplay {public string version="",gitCommit="";public uint modelIdHash,nextActionId,nextHookId,nextChecksumId;
  public SerializableRun serializableRun=new(); public List<uint> choiceIds=new();public List<int> rewardIds=new();public List<CombatReplayEvent> events=new();}
}
namespace MegaCrit.Sts2.Core.Random { public class Rng {public static Rng Chaotic=new();public SerializableRng ToSerializable()=>new();}}
namespace MegaCrit.Sts2.Core.Saves {
 public class SerializableRng {public int counter;public ulong state0,state1,state2,state3;}
 public class RunRngData {public string Seed{get;set;}="fixture"; public Dictionary<int,SerializableRng> Rngs{get;set;}=new(){{0,new()}};}
 public class SerializablePlayer {public ulong NetId{get;set;} public PlayerRngData Rng{get;set;}=new();}
 public class SerializableRun {public long StartTime{get;set;}=77;public int CurrentActIndex{get;set;}
  public object? PreFinishedRoom{get;set;} public List<SerializablePlayer> Players{get;set;}=new();
  public List<object> Modifiers{get;set;}=new();public RunRngData SerializableRng{get;set;}=new();}
 public static class JsonSerializationUtility {public static JsonTypeInfo<T> GetTypeInfo<T>()=>
   (JsonTypeInfo<T>)new JsonSerializerOptions{TypeInfoResolver=new DefaultJsonTypeInfoResolver()}.GetTypeInfo(typeof(T));}
}
namespace MegaCrit.Sts2.Core.Runs {
 public class RunRng {public RunRngData ToSerializable()=>new();}
 public class RunState {public IReadOnlyList<Player> Players{get;set;}=new List<Player>();public object? CurrentRoom{get;set;}public RunRng Rng=new();}
 public class ActionQueueSet {public void EnqueueWithoutSynchronizing(GameAction action){}}
 public class RunManager {public static RunManager Instance=new();public ActionQueueSet ActionQueueSet=new();}
}
namespace MegaCrit.Sts2.Core.Combat {
 public class CombatState {public int RoundNumber=1;public List<Creature> Enemies=new();public List<Creature> HittableEnemies=>Enemies;
 public List<Creature> PlayerCreatures=new();}
 public class CombatManager {public static CombatManager Instance=new();public bool IsInProgress=true;}
}
namespace MegaCrit.Sts2.Core.Rooms {public class CombatRoom {public CombatState CombatState=new();}}
namespace SpireHost.Driver {public class HostSession {public object Pump=new();}}
namespace SpireHost.Replay {
 public class McrFile {public required string Path;public required CombatReplay Replay;public bool MapNode;}
 public class McrReplayResult {public string Status="prefix_verified";public int EventsInjected;public int Matched;public long NetworkAttempts;}
 public class McrReplayer {public McrReplayer(object pump){}public static bool ReadyForPlayerAction(Player p)=>true;
 public void SettlePrefixBranch(){}
 public (McrReplayResult Result,JsonObject? Output) RunPrefix(McrFile f,ulong id,IReadOnlyDictionary<uint,uint> checksums,Func<RunState,JsonObject> cb){
  var room=new CombatRoom();room.CombatState.Enemies.Add(new Creature{CombatId=8});
  var run=new RunState{CurrentRoom=room,Players=f.Replay.serializableRun.Players.Select(x=>new Player{NetId=x.NetId,
   Hand=new CardPile{Cards=new[]{new CardModel{Index=(uint)(x.NetId%100)}}}}).ToList()};
  return (new McrReplayResult{EventsInjected=f.Replay.events.Count,Matched=checksums.Count},cb(run));
 }}
}
namespace SpireHost.Search {
 internal static class ShadowLiveStateMatcher{
  internal static (bool Matched,string Detail,int ComparedFields) CompareReplayPrefix(RunState run,JsonObject exp,int seat,ulong id)
   => (run.Players[seat].NetId==id,"fixture",99);
 }
}
class Program {
 static void Must(bool value,string label){if(!value)throw new Exception(label);}
 static void Main(){
  var ids=new[]{9007199254740993UL,ulong.MaxValue};
  var save=new SerializableRun{Players=ids.Select(x=>new SerializablePlayer{NetId=x}).ToList()};
  string json=JsonSerializer.Serialize(save);
  var req=new JsonObject{
   ["plan"]=new JsonObject{["version"]="v0.115.0",["commit"]="5b7e59a8",["modelHash"]=42,["json"]=json,
    ["sha256"]=Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(json))),
    ["roster"]=new JsonArray(ids.Select(x=>(JsonNode?)JsonValue.Create(x.ToString())).ToArray()),
    ["localSeat"]=1,["local"]=ids[1].ToString(),["start"]=77,["act"]=0,
    ["header"]=new JsonObject{["choiceIds"]=new JsonArray(0,0),["rewardIds"]=new JsonArray(0,0),["nextActionId"]=0,["nextHookId"]=0,["nextChecksumId"]=9}},
   ["replayEvents"]=new JsonArray(
    new JsonObject{["index"]=0,["complete"]=true,["kind"]="game-action",["actionType"]="NetEndPlayerTurnAction",["playerId"]=ids[0].ToString(),["combatRound"]=1},
    new JsonObject{["index"]=1,["complete"]=true,["kind"]="player-choice",["playerId"]=ids[1].ToString(),["choiceId"]=0,["choiceType"]=3,["choiceDeckCardIndexes"]=new JsonArray(3)},
    new JsonObject{["index"]=2,["complete"]=true,["kind"]="resume-action",["actionId"]=0}),
   ["expectedChecksums"]=new JsonArray(new JsonObject{["id"]=9,["checksum"]=uint.MaxValue}),["expectedLiveState"]=new JsonObject{["projected_seat"]=1}};
  // Same JSON boundary as the real transport; JsonValue receives JsonElements.
  req=(JsonNode.Parse(req.ToJsonString()) as JsonObject)!;
  var input=MultiplayerPrefixInput.Parse(req);
  Must(input.LocalId==ids[1]&&input.LocalSeat==1,"exact owner");
  Must(input.File.Replay.events.Count==3 && input.File.Replay.events[0].playerId==ids[0],"observed teammate event");
  Must(input.File.Replay.events[1].playerChoiceResult!.Value.deckCards![0].DeckIndex==3,"exact deck choice deserialization");
  Must(input.ExpectedChecksums[9]==uint.MaxValue,"checksum");
  var root=MultiplayerPrefixAdvisor.Run(new HostSession(),req);
  Must(root["status"]?.GetValue<string>()=="mp_decision","verified rooted candidates");
  var candidates=(JsonArray)root["candidates"]!;
  Must(candidates.Count==1&&candidates[0]!["seat"]?.GetValue<int>()==1,"only local candidate");
  req["root_signature"]=root["root_signature"]?.GetValue<string>();
  req["candidate_fingerprint"]=candidates[0]!["fingerprint"]?.GetValue<string>();
  var branch=MultiplayerPrefixAdvisor.Run(new HostSession(),req);
  Must(branch["status"]?.GetValue<string>()=="mp_branch","local branch code path fixture");
  req["candidate_fingerprint"]="other-player";
  Must(MultiplayerPrefixAdvisor.Run(new HostSession(),req)["ok"]?.GetValue<bool>()==false,"reject wrong branch identity");
  // The actual replayer supports 2-4 players. Verify that even two
  // same-class teammates cannot substitute their action rows for the local seat.
  foreach(int count in new[]{3,4}){
   var group=new[]{9007199254740993UL,18446744073709551613UL,18446744073709551614UL,ulong.MaxValue}.Take(count).ToArray();
   save.Players=group.Select(x=>new SerializablePlayer{NetId=x}).ToList();
   json=JsonSerializer.Serialize(save);
   var plan=(JsonObject)req["plan"]!;
   plan["json"]=json;plan["sha256"]=Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(json)));
   plan["roster"]=new JsonArray(group.Select(x=>(JsonNode?)JsonValue.Create(x.ToString())).ToArray());
   plan["localSeat"]=count-1;plan["local"]=group[^1].ToString();
   var header=(JsonObject)plan["header"]!;
   header["choiceIds"]=new JsonArray(Enumerable.Repeat(0,count).Select(x=>(JsonNode?)JsonValue.Create(x)).ToArray());
   header["rewardIds"]=new JsonArray(Enumerable.Repeat(0,count).Select(x=>(JsonNode?)JsonValue.Create(x)).ToArray());
   req["expectedLiveState"]=new JsonObject{["projected_seat"]=count-1};
   req["replayEvents"]=new JsonArray(group.Take(count-1).Select((id,i)=>(JsonNode?)new JsonObject{
      ["index"]=i,["complete"]=true,["kind"]="game-action",["actionType"]="NetEndPlayerTurnAction",
      ["playerId"]=id.ToString(),["combatRound"]=1}).ToArray());
   req.Remove("candidate_fingerprint");req.Remove("root_signature");
   req=(JsonNode.Parse(req.ToJsonString()) as JsonObject)!;
   var multiInput=MultiplayerPrefixInput.Parse(req);
   Must(multiInput.LocalSeat==count-1&&multiInput.File.Replay.serializableRun.Players.Count==count,"group restore local seat");
   var multiRoot=MultiplayerPrefixAdvisor.Run(new HostSession(),req);
   Must(multiRoot["status"]?.GetValue<string>()=="mp_decision","group prefix");
   var multiRows=(JsonArray)multiRoot["candidates"]!;
   Must(multiRows.Count==1&&multiRows[0]!["seat"]?.GetValue<int>()==count-1,"group strictly local rows");
   req["root_signature"]=multiRoot["root_signature"]?.GetValue<string>();
   req["candidate_fingerprint"]=multiRows[0]!["fingerprint"]?.GetValue<string>();
   Must(MultiplayerPrefixAdvisor.Run(new HostSession(),req)["status"]?.GetValue<string>()=="mp_branch","group local branch");
  }
  Console.WriteLine("Compiled two-, three-, four-player prefix source-shaped contracts passed; not a real game test.");
 }
}
