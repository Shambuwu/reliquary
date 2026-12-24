// Compile the unchanged production card matcher/serializer methods against a
// minimal source-grounded game cost contract. No game assembly or private save.
import assert from 'node:assert/strict'
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
export async function checkHostCardCosts(fixtures,regentFixtures=[], replayFixtures=[]) {
  const sdk=spawnSync('dotnet',['--version'],{encoding:'utf8'})
  if(sdk.error || sdk.status!==0) {
    if(process.platform==='win32') throw Error('dotnet SDK required for host cost verification')
    console.log('SKIP compiled host card-cost check: dotnet SDK unavailable; Windows CI requires it.')
    return
  }
  const major=Number(sdk.stdout.trim().split('.')[0]);assert.ok(major>=8)
  const matcher=await readFile('headless/spirenet-patches/ShadowLiveStateMatcher.cs','utf8')
  const snapshot=await readFile('headless/spirenet-patches/ShadowDecisionSnapshot.cs','utf8')
  const compare=matcher.slice(matcher.indexOf('    private static void CompareCards('),matcher.indexOf('    private static int ReadRelicStackCount('))
  const helpers=matcher.slice(matcher.indexOf('    private static int? ReadInt('),matcher.lastIndexOf('}'))
  const cards=snapshot.slice(snapshot.indexOf('    private static JsonArray Cards('),snapshot.indexOf('    public static string Fingerprint('))
  assert.ok(compare && helpers && cards)
  const dir=await mkdtemp(join(tmpdir(),'reliquary-cost-'))
  try {
    await writeFile(join(dir,'check.csproj'),`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${major}.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>`)
    await writeFile(join(dir,'fixtures.json'),JSON.stringify(fixtures))
    await writeFile(join(dir,'regent-fixtures.json'),JSON.stringify(regentFixtures))
    await writeFile(join(dir,'replay-fixtures.json'),JSON.stringify(replayFixtures))
    await writeFile(join(dir,'Program.cs'),`using System;
using System.Collections.Generic;
using System.Reflection;
using System.Text.Json.Nodes;
[Flags] enum CostModifiers { None=0, Local=2, Global=4, All=-1 }
class ModelId { public string Entry="ROCKET_PUNCH"; }
class Modifier { public ModelId Id=new(); public int Amount; public int Status; }
class CardModel {
 public ModelId Id=new(); public int CurrentUpgradeLevel=1;
 public Modifier? Enchantment=new(){Id=new(){Entry="SHARP"},Amount=2};
 public Modifier? Affliction=new(){Id=new(){Entry="TAINTED"},Amount=3};
 public CardEnergyCost EnergyCost=new();
 public int BaseReplayCount, ExtraReplayThisTurn;
 public int BaseStarCost=-1; public int? TemporaryStarCost; public int LastStarsSpent;
 public int CurrentStarCost => TemporaryStarCost.HasValue && !(TemporaryStarCost.Value==0 && BaseStarCost<0) ? TemporaryStarCost.Value : BaseStarCost;
 private decimal _currentDamage; private decimal _currentRepeats;
 public void SetForge(decimal damage, decimal repeats) { _currentDamage=damage; _currentRepeats=repeats; }
}
namespace MegaCrit.Sts2.Core.Models.Cards {
 sealed class GeneticAlgorithm : global::CardModel {
  public int CurrentBlock { get; set; } = 1;
  public int IncreasedBlock { get; set; }
  public GeneticAlgorithm() { Id.Entry = "GENETIC_ALGORITHM"; }
 }
}
// Source contract: CardEnergyCost.GetWithModifiers + LocalCostModifier.Modify,
// hongyipan152/STS2SourceCode d3db818409984371aa5582b94c55877ee2f72e3e.
class CardEnergyCost {
 private int _base;
 private readonly List<LocalCostModifier> _localModifiers = new();
 public int Base { get => _base; set => _base = value; }
 public int Canonical; public bool CostsX; public JsonArray Locals=new();
 public void AddLocal(LocalCostModifier modifier) {
  _localModifiers.Add(modifier);
  Locals.Add(new JsonObject { ["amount"]=modifier.Amount, ["type"]=modifier.Type, ["reduceOnly"]=modifier.IsReduceOnly });
 }
 public int GetWithModifiers(CostModifiers flags) {
  int n=Base;
  if(n<0 || CostsX)return n;
  if(flags.HasFlag(CostModifiers.Local)) foreach(JsonNode? m in Locals) {
   int amount=m!["amount"]!.GetValue<int>(), type=m["type"]!.GetValue<int>();
   bool reduce=m["reduceOnly"]?.GetValue<bool>() ?? false;
   int changed=type==1?amount:type==2?n+amount:throw new Exception("invalid type");
   n=reduce?Math.Min(n,changed):changed;
  }
  return Math.Max(0,n);
 }
}
record LocalCostModifier(int Amount, int Type, int Expiration, bool IsReduceOnly);
class Program {
${compare}
${helpers}
${cards}
 static void Must(bool value,string label) {if(!value)throw new Exception(label);}
 static void Main(string[] args) {
  JsonObject Lifetime(params LocalCostModifier[] modifiers) {
   var card = new CardModel { EnergyCost = new() { Base=2, Canonical=2 } };
   foreach (var modifier in modifiers) card.EnergyCost.AddLocal(modifier);
   return Cards(new[]{card})[0]!.AsObject();
  }
  var freeUntilPlayed = Lifetime(new LocalCostModifier(0,1,4,false));
  foreach (int expiry in new[]{0,2,6}) {
   var later = Lifetime(new LocalCostModifier(0,1,expiry,false));
   Must(freeUntilPlayed["current_cost"]!.GetValue<int>() == 0 && later["current_cost"]!.GetValue<int>() == 0,
     "same local cost before cleanup");
   Must(freeUntilPlayed.ToJsonString() != later.ToJsonString(), "expiration alone changes decision identity");
   Must(later["local_cost_state"]!["modifiers"]![0]!["expiration"]!.GetValue<int>() == expiry,
     "exact expiration flags including permanent zero");
  }
  var absolute = new LocalCostModifier(0,1,2,false);
  var relative = new LocalCostModifier(-2,2,4,false);
  var forward = Lifetime(absolute,relative);
  var reverse = Lifetime(relative,absolute);
  var maskedAmount = Lifetime(relative with { Amount=-3 },absolute);
  Must(forward["current_cost"]!.GetValue<int>() == 0 && reverse["current_cost"]!.GetValue<int>() == 0 &&
    maskedAmount["current_cost"]!.GetValue<int>() == 0, "clamping hides order and amount changes from current cost");
  Must(forward.ToJsonString() != reverse.ToJsonString(),
    "ordered zero-cost modifiers differ even when clamping hides the difference");
  Must(reverse.ToJsonString() != maskedAmount.ToJsonString(),
    "masked modifier amount changes decision identity");
  var reduceOnly = Lifetime(new LocalCostModifier(0,1,4,true));
  Must(reduceOnly["current_cost"]!.GetValue<int>() == 0 &&
    reduceOnly.ToJsonString() != freeUntilPlayed.ToJsonString() &&
    reduceOnly["local_cost_state"]!["modifiers"]![0]!["reduce_only"]!.GetValue<bool>(),
    "reduce-only flag must differ even when current costs match");
  var cheaperBase = new CardModel { EnergyCost = new() { Base=1,Canonical=2 } };
  cheaperBase.EnergyCost.AddLocal(new LocalCostModifier(0,1,4,false));
  var baseState = Cards(new[]{cheaperBase})[0]!.AsObject();
  Must(baseState["current_cost"]!.GetValue<int>() == 0 &&
    baseState["local_cost_state"]!["base"]!.GetValue<int>() == 1 &&
    baseState.ToJsonString() != freeUntilPlayed.ToJsonString(), "base cost is not canonical or current cost");
  var noMods = Lifetime();
  Must(noMods["local_cost_state"]!["modifiers"]!.AsArray().Count == 0 &&
    noMods["local_cost_state"]!["base"]!.GetValue<int>() == 2, "known empty modifier list");
  var genetic = new MegaCrit.Sts2.Core.Models.Cards.GeneticAlgorithm();
  var improved = new MegaCrit.Sts2.Core.Models.Cards.GeneticAlgorithm { CurrentBlock = 7, IncreasedBlock = 6 };
  var actualGenetics = new CardModel[] { genetic, improved };
  var geneticSnapshot = Cards(actualGenetics, false);
  var geneticErrors = new List<string>();
  int geneticCompared = 0;
  CompareCards(geneticSnapshot, actualGenetics, "piles.draw", geneticErrors, ref geneticCompared);
  Must(geneticErrors.Count == 0 && geneticSnapshot[0]!["genetic_increased_block"]!.GetValue<int>() == 0,
    "Genetic Algorithm exact zero and ordered duplicates");
  CompareCards(geneticSnapshot, new CardModel[]{improved, genetic}, "piles.draw", geneticErrors, ref geneticCompared);
  Must(geneticErrors.Count != 0, "Genetic Algorithm reverse duplicate order");
  improved.IncreasedBlock = 9;
  var changedGenetic = Cards(actualGenetics, false);
  Must(geneticSnapshot.ToJsonString() != changedGenetic.ToJsonString(), "Genetic Algorithm counter changes snapshot identity");
  geneticErrors.Clear();
  CompareCards(geneticSnapshot, actualGenetics, "piles.draw", geneticErrors, ref geneticCompared);
  Must(geneticErrors.Count != 0, "Genetic Algorithm changed increased block must reject");
  foreach (var invalid in new JsonNode?[]{null, JsonValue.Create("0"), JsonValue.Create(-1)}) {
   var bad = changedGenetic.DeepClone().AsArray();
   bad[0]!["genetic_increased_block"] = invalid;
   geneticErrors.Clear();
   CompareCards(bad, actualGenetics, "piles.draw", geneticErrors, ref geneticCompared);
   Must(geneticErrors.Count != 0, "Genetic Algorithm invalid expected value");
  }
  var omittedGenetic = changedGenetic.DeepClone().AsArray();
  omittedGenetic[0]!.AsObject().Remove("genetic_current_block");
  geneticErrors.Clear();
  CompareCards(omittedGenetic, actualGenetics, "piles.draw", geneticErrors, ref geneticCompared);
  Must(geneticErrors.Count != 0, "Genetic Algorithm missing expected value");
  geneticErrors.Clear();
  CompareCards(changedGenetic, new CardModel[]{new CardModel { Id = new ModelId { Entry = "GENETIC_ALGORITHM" } }, improved},
    "piles.draw", geneticErrors, ref geneticCompared);
  Must(geneticErrors.Exists(e => e.Contains("genetic block unavailable")), "Genetic Algorithm wrong runtime type");
  var fixtures=JsonNode.Parse(System.IO.File.ReadAllText(args[0]))!.AsArray();
  foreach(var fixture in fixtures) {
   var f=fixture!; string name=f["name"]!.GetValue<string>();
   var card=new CardModel {EnergyCost=new(){Base=f["base"]!.GetValue<int>(),Canonical=f["canonical"]?.GetValue<int>() ?? f["base"]!.GetValue<int>(),CostsX=f["x"]?.GetValue<bool>() ?? false,Locals=f["mods"]!.AsArray()}};
   var expected=f["expectedCards"]!.DeepClone().AsArray();
   var errors=new List<string>();int compared=0;
   CompareCards(expected,new[]{card},"piles.draw",errors,ref compared);
   Must(errors.Count==0,name+": "+string.Join(";",errors));
   Must(Cards(new[]{card})[0]!["current_cost"]!.GetValue<int>()==expected[0]!["current_cost"]!.GetValue<int>(),name+" serializer parity");
   expected[0]!["current_cost"]=expected[0]!["current_cost"]!.GetValue<int>()+1;
   CompareCards(expected,new[]{card},"piles.draw",errors,ref compared);
   Must(errors.Exists(e=>e.Contains("current_cost: expected")),name+" mismatch must reject");
   errors.Clear();expected[0]!.AsObject().Remove("current_cost");
   CompareCards(expected,new[]{card},"piles.draw",errors,ref compared);
   Must(errors.Exists(e=>e.Contains("current_cost missing or invalid")),name+" missing cost must reject");
   if(name.StartsWith("Rocket Punch")) {
    errors.Clear();expected=f["expectedCards"]!.DeepClone().AsArray();card.EnergyCost.Locals=new();
    CompareCards(expected,new[]{card},"piles.hand",errors,ref compared);
    Must(errors.Exists(e=>e.Contains("current_cost: expected "+f["expected"]!.GetValue<int>()+", host 2")),"Missing replayed discount must still reject");
   }
  }
  var regentFixtures=JsonNode.Parse(System.IO.File.ReadAllText(args[1]))!.AsArray();
  foreach (var fixture in regentFixtures) {
   var f=fixture!; string name=f["name"]!.GetValue<string>();
   int energy=f["energy"]!.GetValue<int>();
   var temp=f["temporary"]!.AsArray();
   var card=new CardModel {Id=new(){Entry=f["id"]!.GetValue<string>()}, Enchantment=null, Affliction=null,
     EnergyCost=new(){Base=energy,Canonical=energy}, BaseStarCost=f["base"]!.GetValue<int>(),
     TemporaryStarCost=temp.Count>0?temp[temp.Count-1]!.GetValue<int>():null, LastStarsSpent=f["spent"]!.GetValue<int>()};
   if(f["damage"]!=null) card.SetForge(f["damage"]!.GetValue<decimal>(),f["repeats"]!.GetValue<decimal>());
   var expected=f["expectedCards"]!.DeepClone().AsArray();
   var errors=new List<string>();int compared=0;
   CompareCards(expected,new[]{card},"piles.hand",errors,ref compared);
   Must(errors.Count==0,name+": "+string.Join(";",errors));
   var serialized=Cards(new[]{card},true)[0]!.AsObject();
   foreach(string key in new[]{"base_star_cost","local_star_cost","last_stars_spent","forge_damage","forge_repeats"}) {
    if(expected[0]![key] is not JsonValue e)continue;
    int original=e.GetValue<int>();
    Must(serialized[key]!.GetValue<int>()==original,name+" serializer "+key);
    errors.Clear();
    expected[0]![key]=original+1;
    CompareCards(expected,new[]{card},"piles.hand",errors,ref compared);
    Must(errors.Exists(err=>err.Contains(key+": expected")),name+" mismatch must reject "+key);
    expected[0]![key]=original;
    errors.Clear();
    expected[0]![key]="invalid";
    CompareCards(expected,new[]{card},"piles.hand",errors,ref compared);
    Must(errors.Exists(err=>err.Contains(key+" missing or invalid")),name+" malformed observation must reject "+key);
    expected[0]![key]=original;
    expected[0]!.AsObject().Remove(key);
   }
   errors.Clear();
   CompareCards(expected,new[]{card},"piles.hand",errors,ref compared);
   Must(errors.Count==0,name+" optional observation omission does not invent a value");
   Must(!Cards(new[]{card})[0]!.AsObject().ContainsKey("local_star_cost"),name+" other class serializer unchanged");
  }
  var replayFixtures=JsonNode.Parse(System.IO.File.ReadAllText(args[2]))!.AsArray();
  foreach (var fixture in replayFixtures) {
   var f=fixture!; string name=f["name"]!.GetValue<string>();
   var expected=f["expectedCards"]!.DeepClone().AsArray();
   var counters=f["counters"]!.AsArray();
   var actual=new List<CardModel>();
   for(int i=0;i<counters.Count;i++) {
    var values=counters[i]!;
    actual.Add(new CardModel{Id=new(){Entry=expected[i]!["id"]!.GetValue<string>()}, Enchantment=null, Affliction=null,
      EnergyCost=new(){Base=1,Canonical=1}, BaseReplayCount=values["base"]!.GetValue<int>(), ExtraReplayThisTurn=values["extra"]!.GetValue<int>()});
   }
   var errors=new List<string>(); int compared=0;
   CompareCards(expected,actual,"piles.hand",errors,ref compared);
   Must(errors.Count==0,name+": "+string.Join(";",errors));
   var serialized=Cards(actual);
   for(int i=0;i<actual.Count;i++) {
    foreach(var key in new[]{"base_replay_count","extra_replay_this_turn"}) {
     int value=expected[i]![key]!.GetValue<int>();
     Must(serialized[i]![key]!.GetValue<int>()==value,name+" serialize "+i+" "+key);
     expected[i]![key]=value+1; errors.Clear();
     CompareCards(expected,actual,"piles.hand",errors,ref compared);
     Must(errors.Exists(e=>e.Contains("piles.hand["+i+"]."+key+": expected")),name+" mismatch at exact instance "+i);
     expected[i]![key]="invalid"; errors.Clear();
     CompareCards(expected,actual,"piles.hand",errors,ref compared);
     Must(errors.Exists(e=>e.Contains(key+" missing or invalid")),name+" malformed "+key);
     expected[i]![key]=value;
    }
   }
   if(actual[0].BaseReplayCount != actual[1].BaseReplayCount || actual[0].ExtraReplayThisTurn != actual[1].ExtraReplayThisTurn) {
    actual.Reverse(); errors.Clear(); CompareCards(expected,actual,"piles.hand",errors,ref compared);
    Must(errors.Count>0,name+" ordered duplicate swap rejects");
    actual.Reverse();
   }
   foreach(var item in expected) {item!.AsObject().Remove("base_replay_count"); item.AsObject().Remove("extra_replay_this_turn");}
   errors.Clear(); CompareCards(expected,actual,"piles.hand",errors,ref compared);
   Must(errors.Count==0,name+" unknown observations do not compare fabricated zero");
  }
  Console.WriteLine("Compiled production replay-count matcher/serializer: actual instance values, omission, malformed and duplicate swap rejection passed.");
  Console.WriteLine("Compiled production Regent star/Forge matcher and serializer: exact known values, mismatch rejection, malformed and omitted observations passed.");
  Console.WriteLine("Compiled production card matcher/serializer: local-cost parity and fail-closed checks passed.");
 }
}`)
    const result=spawnSync('dotnet',['run','--project',join(dir,'check.csproj'),'--',join(dir,'fixtures.json'),join(dir,'regent-fixtures.json'),join(dir,'replay-fixtures.json')],{encoding:'utf8',timeout:120000})
    if(result.status!==0)throw Error(result.stdout+'\n'+result.stderr)
    console.log(result.stdout.trim())
  } finally {await rm(dir,{recursive:true,force:true})}
}
