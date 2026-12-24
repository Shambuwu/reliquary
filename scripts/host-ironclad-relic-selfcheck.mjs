// Compile the actual production Ironclad relic matcher and serializer against
// source-grounded private bool field fixtures. No game DLL or save is required.
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

export async function checkHostIroncladRelics(fixtures) {
  const matcher=await readFile('headless/spirenet-patches/ShadowLiveStateMatcher.cs','utf8')
  const snapshot=await readFile('headless/spirenet-patches/ShadowDecisionSnapshot.cs','utf8')
  assert.ok(matcher.includes('CompareRelics(expected["relics"], player.Relics, mismatches, ref compared)'))
  assert.ok(snapshot.includes('JsonArray relics = Relics(player.Relics);'))
  assert.ok(snapshot.includes('["relics"] = relics') && snapshot.includes('state.ToJsonString()'))
  const compare=matcher.slice(matcher.indexOf('    private static int ReadRelicStackCount('),matcher.indexOf('    private static void ComparePotions('))
  const readInt=matcher.slice(matcher.indexOf('    private static int? ReadInt('),matcher.indexOf('    // Compare the exact SovereignBlade'))
  const helpers=matcher.slice(matcher.indexOf('    private static string? ReadString('),matcher.lastIndexOf('}'))
  const end=snapshot.indexOf('    private static JsonObject WithJugglingCounter(')
  assert.ok(end > snapshot.indexOf('    private static JsonArray Relics('))
  const serialize=snapshot.slice(snapshot.indexOf('    private static JsonArray Relics('),end)
  assert.ok(compare.includes('ObserveIroncladRelicFlag(relic)') && compare.includes('item.ContainsKey(key)'))
  assert.ok(serialize.includes('ShadowLiveStateMatcher.ObserveIroncladRelicFlag(relic)') && serialize.includes('observed.Value.HasValue'))
  assert.ok(readInt && helpers && fixtures.length===6)
  const sdk=spawnSync('dotnet',['--version'],{encoding:'utf8'})
  if(sdk.error || sdk.status!==0) {
    if(process.platform==='win32')throw Error('dotnet SDK required for host Ironclad relic verification')
    console.log('SKIP compiled host Ironclad relic check: dotnet SDK unavailable; Windows CI requires it.')
    return
  }
  const major=Number(sdk.stdout.trim().split('.')[0]);assert.ok(major>=8)
  const dir=await mkdtemp(join(tmpdir(),'reliquary-ironclad-relic-'))
  try {
    await writeFile(join(dir,'check.csproj'),`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${major}.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>`)
    await writeFile(join(dir,'fixtures.json'),JSON.stringify(fixtures))
    await writeFile(join(dir,'Program.cs'),`using System;
using System.Collections.Generic;
using System.Reflection;
using System.Text.Json.Nodes;
class ModelId { public string Entry="BURNING_BLOOD"; }
class RelicModel {
 public ModelId Id=new(); public int Status=0;
 public int StackCount => -1; public bool IsWax=false, IsMelted=false;
}
class DemonTongue : RelicModel {
 private bool _triggeredThisTurn;
 public DemonTongue(bool value){Id.Entry="DEMON_TONGUE"; _triggeredThisTurn=value;}
}
class RuinedHelmet : RelicModel {
 private bool _usedThisCombat;
 public RuinedHelmet(bool value){Id.Entry="RUINED_HELMET"; _usedThisCombat=value;}
}
class RedSkull : RelicModel {
 private bool _strengthApplied;
 public RedSkull(bool value){Id.Entry="RED_SKULL"; _strengthApplied=value;}
}
class BrokenDemonTongue : RelicModel {
 private int _triggeredThisTurn=1;
 public BrokenDemonTongue(){Id.Entry="DEMON_TONGUE";}
}
class ForeignRelic : RelicModel {
 private bool _triggeredThisTurn=true, _usedThisCombat=true, _strengthApplied=true;
}
class ShadowLiveStateMatcher {
${compare}
${readInt}
${helpers}
 public static (List<string> Errors,int Compared) Check(JsonArray expected, RelicModel actual) {
  var errors=new List<string>();int compared=0;
  CompareRelics(expected,new[]{actual},errors,ref compared);
  return (errors,compared);
 }
}
class Program {
${serialize}
 static void Must(bool value,string label){if(!value)throw new Exception(label);}
 static RelicModel Create(string id,bool value)=>id switch {
  "DEMON_TONGUE"=>new DemonTongue(value), "RUINED_HELMET"=>new RuinedHelmet(value), "RED_SKULL"=>new RedSkull(value), _=>throw new Exception(id)
 };
 static void Main(string[] args) {
  var fixtures=JsonNode.Parse(System.IO.File.ReadAllText(args[0]))!.AsArray();
  foreach(var node in fixtures) {
   var f=node!;string id=f["id"]!.GetValue<string>(),key=f["key"]!.GetValue<string>();bool value=f["value"]!.GetValue<bool>();
   var actual=Create(id,value);var expected=f["expected"]!.DeepClone().AsArray();
   var matched=ShadowLiveStateMatcher.Check(expected,actual);
   Must(matched.Errors.Count==0 && matched.Compared==6,id+" exact observed bool: "+string.Join(";",matched.Errors));
   var serialized=Relics(new[]{actual})[0]!.AsObject();
   Must(serialized[key]!.GetValue<bool>()==value,id+" serializer includes exact true/false");
   Must(Relics(new[]{Create(id,!value)}).ToJsonString()!=Relics(new[]{actual}).ToJsonString(),id+" decision-state identity changes with flag alone");
   expected[0]![key]=!value;
   Must(ShadowLiveStateMatcher.Check(expected,actual).Errors.Exists(e=>e.Contains(key+": expected")),id+" differing flag rejects");
   expected[0]![key]="false";
   Must(ShadowLiveStateMatcher.Check(expected,actual).Errors.Exists(e=>e.Contains(key+" missing or invalid")),id+" no bool coercion");
   expected[0]![key]=null;
   Must(ShadowLiveStateMatcher.Check(expected,actual).Errors.Exists(e=>e.Contains(key+" missing or invalid")),id+" explicit null is not an exact expectation");
   expected[0]!.AsObject().Remove(key);
   var omitted=ShadowLiveStateMatcher.Check(expected,actual);
   Must(omitted.Errors.Count==0 && omitted.Compared==5,id+" absent expectation never becomes false");
   expected[0]![key]=value;
   // A matching relic ID with missing/private-field wrong shape is not a match.
   var unreadable=new RelicModel{Id=new ModelId{Entry=id}};
   Must(ShadowLiveStateMatcher.Check(expected,unreadable).Errors.Exists(e=>e.Contains(key+": host observation unavailable")),id+" missing host field rejects known expectation");
   Must(!Relics(new[]{unreadable})[0]!.AsObject().ContainsKey(key),id+" unknown host field omitted by snapshot");
   if(id=="DEMON_TONGUE") {
    var broken=new BrokenDemonTongue();
    Must(ShadowLiveStateMatcher.Check(expected,broken).Errors.Exists(e=>e.Contains(key+": host observation unavailable")),id+" wrong host field type rejects");
    Must(!Relics(new[]{broken})[0]!.AsObject().ContainsKey(key),id+" wrong bool type omitted");
   }
   var foreign=new ForeignRelic();expected[0]!["id"]=foreign.Id.Entry;
   Must(ShadowLiveStateMatcher.Check(expected,foreign).Errors.Exists(e=>e.Contains(key+": observation has wrong relic identity")),id+" wrong identity rejects even if other fields match");
   Must(!Relics(new[]{foreign})[0]!.AsObject().ContainsKey(key),id+" unrelated relic local field ignored");
  }
  Console.WriteLine("Compiled production Ironclad relic matcher and serializer: exact true/false, mismatched and malformed observations, host field unavailability, identity and signature changes passed.");
 }
}`)
    const result=spawnSync('dotnet',['run','--project',join(dir,'check.csproj'),'--',join(dir,'fixtures.json')],{encoding:'utf8',timeout:120000})
    if(result.status!==0)throw Error(result.stdout+'\n'+result.stderr)
    console.log(result.stdout.trim())
  } finally {await rm(dir,{recursive:true,force:true})}
}
