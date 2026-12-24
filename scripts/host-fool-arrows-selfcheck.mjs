/** Compile production Fool arrow matcher and snapshot against the exact
 * ArrowSlot/ArrowStatus contract. No installed game or user save. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

export async function checkHostFoolArrows(fixtures) {
  const matcher = await readFile('headless/spirenet-patches/ShadowLiveStateMatcher.cs', 'utf8')
  const snapshot = await readFile('headless/spirenet-patches/ShadowDecisionSnapshot.cs', 'utf8')
  const extract = (source, start, end) => {
    const a=source.indexOf(start), b=source.indexOf(end,a+start.length)
    assert.ok(a>=0 && b>a,start)
    return source.slice(a,b)
  }
  const compare = extract(matcher,'    private static void CompareFoolArrowSlots(','    public static (bool Matched')
  const capture = extract(snapshot,'    private static JsonArray CaptureFoolArrowSlots(','    public static JsonObject Capture(')
  assert.ok(matcher.includes('CompareFoolArrowSlots(expectedPlayer["arrow_slots"], pcs.Arrows'))
  assert.ok(snapshot.includes('state["player"]!["arrow_slots"] = CaptureFoolArrowSlots(pcs.Arrows)'))
  const sdk = spawnSync('dotnet', ['--version'], {encoding:'utf8'})
  if (sdk.error || sdk.status !== 0) {
    if (process.platform === 'win32') throw Error('dotnet SDK required for host arrow-slot verification')
    console.log('SKIP compiled host Fool arrow-slot check: dotnet SDK unavailable; Windows CI requires it.')
    return
  }
  const major = Number(sdk.stdout.trim().split('.')[0])
  assert.ok(major >= 8)
  const dir=await mkdtemp(join(tmpdir(),'reliquary-fool-arrows-'))
  try {
    await writeFile(join(dir,'check.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${major}.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>`)
    await writeFile(join(dir,'fixtures.json'), JSON.stringify(fixtures))
    await writeFile(join(dir,'Program.cs'), `using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
enum ArrowStatus { Retrieved, Away }
class ArrowSlot { public ArrowStatus Status {get;set;} }
class Program {
${compare}
${capture}
 static void Must(bool value,string label) {if(!value)throw new Exception(label);}
 static List<string> Errors(JsonNode? node, IReadOnlyList<ArrowSlot> actual) {
   var errors = new List<string>();int compared=0;
   CompareFoolArrowSlots(node,actual,errors,ref compared);return errors;
 }
 static void Main(string[] args) {
   foreach (var fixture in JsonNode.Parse(System.IO.File.ReadAllText(args[0]))!.AsArray()) {
     var expected=fixture!.DeepClone().AsArray();
     var slots=expected.Select(n=>new ArrowSlot{Status=n!.GetValue<string>()=="retrieved"?ArrowStatus.Retrieved:ArrowStatus.Away}).ToList();
     Must(Errors(expected,slots).Count==0,"Exact native slot sequence must match");
     Must(JsonNode.DeepEquals(CaptureFoolArrowSlots(slots),expected),"Decision serialization preserves native slot sequence");
     var wrong=expected.DeepClone().AsArray();wrong.Add("retrieved");
     Must(Errors(wrong,slots).Any(e=>e.Contains("count")),"Different capacity rejects");
     if(slots.Count>0) {
       wrong=expected.DeepClone().AsArray();wrong[0]=null;
       Must(Errors(wrong,slots).Any(e=>e.Contains("[0]")),"Null slot rejects");
       wrong=expected.DeepClone().AsArray();wrong[0]="invalid";
       Must(Errors(wrong,slots).Any(e=>e.Contains("[0]")),"Unknown status rejects");
       var before=CaptureFoolArrowSlots(slots);
       slots[0].Status=slots[0].Status==ArrowStatus.Retrieved?ArrowStatus.Away:ArrowStatus.Retrieved;
       Must(Errors(expected,slots).Any(e=>e.Contains("[0]")),"Mutable slot mismatch rejects");
       Must(!JsonNode.DeepEquals(before,CaptureFoolArrowSlots(slots)),"Host snapshot changes with status");
     }
   }
   Must(Errors(null,new List<ArrowSlot>()).Any(e=>e.Contains("arrow_slots")),"Explicit null observation rejects");
   var mix=new List<ArrowSlot>{new(){Status=ArrowStatus.Away},new(){Status=ArrowStatus.Retrieved}};
   Must(Errors(JsonNode.Parse("[\\"retrieved\\",\\"away\\"]"),mix).Count==2,"Equal counts swapped positions reject");
   Console.WriteLine("Compiled production Fool arrow matcher and serializer: exact order/slot count/status, malformed/mismatch rejection and mutable state passed.");
 }
}`)
    const result=spawnSync('dotnet',['run','--project',join(dir,'check.csproj'),'--',join(dir,'fixtures.json')],{encoding:'utf8',timeout:120_000})
    if(result.status!==0)throw Error(result.stdout+'\n'+result.stderr)
    console.log(result.stdout.trim())
  } finally {await rm(dir,{recursive:true,force:true})}
}
