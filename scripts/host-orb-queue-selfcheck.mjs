/** Compile production Defect orb matcher and decision snapshot against the
 * source-grounded v0.115 OrbQueue contract. No installed game or user save. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

export async function checkHostOrbQueue(fixtures) {
  const sdk = spawnSync('dotnet', ['--version'], {encoding:'utf8'})
  if (sdk.error || sdk.status !== 0) {
    if (process.platform === 'win32') throw Error('dotnet SDK required for host orb verification')
    console.log('SKIP compiled host orb-queue check: dotnet SDK unavailable; Windows CI requires it.')
    return
  }
  const major = Number(sdk.stdout.trim().split('.')[0])
  assert.ok(major >= 8)
  const matcher = await readFile('headless/spirenet-patches/ShadowLiveStateMatcher.cs', 'utf8')
  const snapshot = await readFile('headless/spirenet-patches/ShadowDecisionSnapshot.cs', 'utf8')
  const extract = (source, start, end) => {
    const a=source.indexOf(start), b=source.indexOf(end,a+start.length)
    assert.ok(a>=0 && b>a,start)
    return source.slice(a,b)
  }
  const compare = extract(matcher,'    private static void CompareOrbQueue(','    private static void CompareOsty(')
  const readInt = extract(matcher,'    private static int? ReadInt(','    // Compare the exact SovereignBlade')
  const checkInt = extract(matcher,'    private static void CheckInt(','    private static void CheckString(')
  const capture = extract(snapshot,'    private static JsonObject CaptureOrbQueue(','    private static JsonArray Cards(')
  assert.ok(matcher.includes('CompareOrbQueue(expectedPlayer["orb_queue"], pcs.OrbQueue'))
  assert.ok(snapshot.includes('state["player"]!["orb_queue"] = CaptureOrbQueue(pcs.OrbQueue)'))
  const dir=await mkdtemp(join(tmpdir(),'reliquary-orbs-'))
  try {
    await writeFile(join(dir,'check.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${major}.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>`)
    await writeFile(join(dir,'fixtures.json'), JSON.stringify(fixtures))
    await writeFile(join(dir,'Program.cs'), `using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Text.Json.Nodes;
class ModelId { public string Entry = ""; }
class OrbModel { public ModelId Id = new(); }
class DarkOrb : OrbModel { public decimal EvokeVal { get; set; } = 6m; }
class GlassOrb : OrbModel {
 private decimal _passiveVal = 4m;
 public void SetPassive(decimal value) { _passiveVal = value; }
}
class OrbQueue {
 public const int maxCapacity = 10;
 public int Capacity;
 public List<OrbModel> Orbs = new();
}
class Program {
${compare}
${readInt}
${checkInt}
${capture}
 static void Must(bool value,string label) {if(!value)throw new Exception(label);}
 static List<string> Errors(JsonNode? node, OrbQueue actual) {
   var errors = new List<string>();int compared=0;
   CompareOrbQueue(node,actual,errors,ref compared);return errors;
 }
 static void Main(string[] args) {
   var fixtures = JsonNode.Parse(System.IO.File.ReadAllText(args[0]))!.AsArray();
   foreach(var fixture in fixtures) {
     var expected=fixture!.DeepClone().AsObject();
     var queue=new OrbQueue{Capacity=expected["capacity"]!.GetValue<int>()};
     foreach(var id in expected["ids"]!.AsArray()) queue.Orbs.Add(new OrbModel{Id=new ModelId{Entry=id!.GetValue<string>()}});
     Must(Errors(expected,queue).Count==0,"Exact native queue must match");
     var output=CaptureOrbQueue(queue);
     Must(JsonNode.DeepEquals(output["ids"], expected["ids"]) && JsonNode.DeepEquals(output["capacity"],expected["capacity"]),"Decision serialization preserves native queue");
     expected["capacity"]=queue.Capacity==10?9:queue.Capacity+1;
     Must(Errors(expected,queue).Any(e=>e.Contains("capacity")),"Capacity difference must reject");
     expected=fixture.DeepClone().AsObject();
     expected["capacity"]="bad";
     Must(Errors(expected,queue).Any(e=>e.Contains("capacity")),"Malformed capacity must reject");
     expected=fixture.DeepClone().AsObject();
     expected.Remove("ids");
     Must(Errors(expected,queue).Any(e=>e.Contains(".ids")),"Missing list must reject");
     expected=fixture.DeepClone().AsObject();
     expected["ids"]!.AsArray().Add("EXTRA");
     Must(Errors(expected,queue).Any(e=>e.Contains(".count")),"Different occupied count must reject");
     if(queue.Orbs.Count>0) {
       expected=fixture.DeepClone().AsObject();expected["ids"]!.AsArray()[0]=null;
       Must(Errors(expected,queue).Any(e=>e.Contains("ids[0]")),"Null orb slot must reject");
       expected=fixture.DeepClone().AsObject();expected["ids"]!.AsArray()[0]="WRONG";
       Must(Errors(expected,queue).Any(e=>e.Contains("ids[0]")),"Wrong first orb identity must reject");
     }
     if(queue.Orbs.Count>1 && queue.Orbs[0].Id.Entry!=queue.Orbs[1].Id.Entry) {
       expected=fixture.DeepClone().AsObject();var arr=expected["ids"]!.AsArray();
       string a=arr[0]!.GetValue<string>(), b=arr[1]!.GetValue<string>();arr[0]=b;arr[1]=a;
       Must(Errors(expected,queue).Any(e=>e.Contains("ids[0]")),"Swapped valid IDs must reject");
     }
   }
   Must(Errors(null,new OrbQueue()).Any(e=>e.Contains("orb_queue")),"Present null observation must reject");
   var dark=new DarkOrb{Id=new ModelId{Entry="DARK_ORB"},EvokeVal=12m};
   var glass=new GlassOrb{Id=new ModelId{Entry="GLASS_ORB"}};
   var dynamicQueue=new OrbQueue{Capacity=3,Orbs=new(){dark,glass,new OrbModel{Id=new ModelId{Entry="PLASMA_ORB"}}}};
   var first=CaptureOrbQueue(dynamicQueue);
   Must(first["mutable_values"]![0]!["dark_evoke_base"]!.GetValue<decimal>()==12m,"Dark exact host charge");
   Must(first["mutable_values"]![1]!["glass_passive_base"]!.GetValue<decimal>()==4m,"Glass exact unmodified host charge");
   Must(first["mutable_values"]![2]==null,"Ordinary orb has no invented charge");
   dark.EvokeVal=18m;glass.SetPassive(0m);
   var second=CaptureOrbQueue(dynamicQueue);
   Must(JsonNode.DeepEquals(first["ids"],second["ids"]),"Identity unchanged");
   Must(second["mutable_values"]![0]!["dark_evoke_base"]!.GetValue<decimal>()==18m,"Dark charge changed");
   Must(second["mutable_values"]![1]!["glass_passive_base"]!.GetValue<decimal>()==0m,"Real zero Glass preserved");
   Must(first.ToJsonString()!=second.ToJsonString(),"Mutable host-only state distinguishes same-ID decisions");
   Must(Errors(first,dynamicQueue).Count==0,"Host-only charge is not a fabricated live comparison");
   Console.WriteLine("Compiled production Defect OrbQueue matcher and serializer: exact order/capacity, malformed/mismatch rejection, dynamic host-only charge and live parity boundary passed.");
 }
}`)
    const result=spawnSync('dotnet',['run','--project',join(dir,'check.csproj'),'--',join(dir,'fixtures.json')],{encoding:'utf8',timeout:120_000})
    if(result.status!==0)throw Error(result.stdout+'\n'+result.stderr)
    console.log(result.stdout.trim())
  } finally {await rm(dir,{recursive:true,force:true})}
}
