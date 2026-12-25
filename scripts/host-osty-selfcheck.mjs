import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

export async function checkHostOsty() {
  const matcher = await readFile('headless/spirenet-patches/ShadowLiveStateMatcher.cs', 'utf8')
  const snapshot = await readFile('headless/spirenet-patches/ShadowDecisionSnapshot.cs', 'utf8')
  assert.ok(matcher.includes('CompareOsty(expectedPlayer["osty"], player'))
  assert.ok(snapshot.includes('OstyState(player.Osty)'))
  const compare = matcher.slice(matcher.indexOf('    private static void CompareOsty('), matcher.indexOf('    private static void CompareCards('))
  const helpers = matcher.slice(matcher.indexOf('    private static int? ReadInt('), matcher.indexOf('    // Compare the exact SovereignBlade')) +
    matcher.slice(matcher.indexOf('    private static string? ReadString('), matcher.lastIndexOf('}'))
  const counter = matcher.slice(matcher.indexOf('    internal const string JugglingCounterKey'), matcher.indexOf('    private static void CompareFoolArrowSlots('))
  const serialize = snapshot.slice(snapshot.indexOf('    private static JsonObject WithJugglingCounter('), snapshot.indexOf('    private static JsonObject CaptureOrbQueue('))
  assert.ok(compare.includes('ComparePowers(') && helpers && counter.includes('ReadJugglingCounter(') && serialize.includes('OstyState('))
  const sdk = spawnSync('dotnet', ['--version'], { encoding: 'utf8' })
  if (sdk.error || sdk.status !== 0) {
    if (process.platform === 'win32') throw Error('dotnet SDK required for host Osty verification')
    console.log('SKIP compiled host Osty check: dotnet SDK unavailable; Windows CI requires it.')
    return
  }
  const major = Number(sdk.stdout.trim().split('.')[0]); assert.ok(major >= 8)
  const dir = await mkdtemp(join(tmpdir(), 'reliquary-osty-'))
  try {
    await writeFile(join(dir, 'check.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${major}.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>`)
    await writeFile(join(dir, 'Program.cs'), `using System;
using System.Collections.Generic;
using System.Text.Json.Nodes;
class Player { public Creature? Osty; }
class Creature { public Player? PetOwner; public int CurrentHp, MaxHp, Block; public List<PowerModel> Powers = new(); }
class ModelId { public string Entry = "DIE_FOR_YOU_POWER"; }
class PowerModel {
 public ModelId Id = new(); public int Amount; public bool SkipNextDurationTick; public string TypeForCurrentAmount = "Buff";
 private readonly object? _internalData;
 public PowerModel(object? data = null) { _internalData = data; }
}
namespace MegaCrit.Sts2.Core.Models.Powers {
 sealed class JugglingPower : global::PowerModel {
   private sealed class Data { public int attacksPlayedThisTurn; }
   public JugglingPower(int count) : this(new Data { attacksPlayedThisTurn = count }) {}
   public JugglingPower(object? data) : base(data) { Id.Entry = "JUGGLING_POWER"; Amount = 1; }
 }
}
class Program {
${compare}
${helpers}
${counter}
${serialize.replaceAll('ShadowLiveStateMatcher.', 'Program.')}
 static void Must(bool value,string label) { if (!value) throw new Exception(label); }
 static bool Matches(JsonNode? node, Player player) {
   var errors = new List<string>(); int compared = 0;
   CompareOsty(node, player, errors, ref compared);
   return errors.Count == 0;
 }
 static void Main() {
   var player = new Player();
   var absent = OstyState(player.Osty);
   Must(Matches(absent, player), "verified absent");
   Must(!Matches(null, player), "unknown must reject");
   Must(!Matches(new JsonObject(),player), "missing presence must reject");
   var pet = new Creature { PetOwner=player, CurrentHp=0, MaxHp=12, Block=0, Powers={new PowerModel{Amount=1}} };
   player.Osty = pet;
   Must(!Matches(absent,player), "dead is not absent");
   var unobserved = new JsonObject { ["observed"] = false };
   Must(Matches(unobserved,player), "replay-only does not invent absence");
   unobserved["present"] = false; Must(!Matches(unobserved,player), "contradictory absence rejected");
   unobserved["present"] = true; Must(!Matches(unobserved,player), "contradictory presence rejected");
   var dead = OstyState(pet);
   Must(dead["present"]!.GetValue<bool>() && dead["current_hp"]!.GetValue<int>() == 0, "serialize dead");
   Must(Matches(dead,player),"dead exact");
   pet.CurrentHp=7; pet.Block=2;
   Must(!Matches(dead,player),"revived differs");
   var alive = OstyState(pet);
   Must(Matches(alive,player),"alive exact");
   foreach (var key in new[]{"current_hp", "max_hp", "block"}) {
     var modified = alive.DeepClone().AsObject(); modified[key] = 999;
     Must(!Matches(modified,player),"mismatching "+key);
     modified.Remove(key); Must(!Matches(modified,player),"missing "+key);
   }
   var bad = alive.DeepClone().AsObject();
   bad["powers"]![0]!["amount"]=2; Must(!Matches(bad,player),"mismatched power");
   bad = alive.DeepClone().AsObject(); bad["powers"]![0]!["skip_next_duration_tick"]=true;
   Must(!Matches(bad,player),"mismatched lifecycle");
   bad=alive.DeepClone().AsObject(); bad.Remove("powers"); Must(!Matches(bad,player),"missing power list");
   var ordinary = pet.Powers[0];
   pet.Powers[0] = new MegaCrit.Sts2.Core.Models.Powers.JugglingPower(0);
   var zero = OstyState(pet);
   Must(zero["powers"]![0]![JugglingCounterKey]!.GetValue<int>() == 0 && Matches(zero,player),"exact zero");
   pet.Powers[0] = new MegaCrit.Sts2.Core.Models.Powers.JugglingPower(2);
   var two = OstyState(pet);
   Must(Matches(two,player),"exact two");
   pet.Powers[0] = new MegaCrit.Sts2.Core.Models.Powers.JugglingPower(3);
   var three = OstyState(pet);
   Must(three.ToJsonString() != two.ToJsonString() && !Matches(two,player),"counter alone changes serialized decision state");
   bad = three.DeepClone().AsObject();
   var power = bad["powers"]![0]!.AsObject();
   power.Remove(JugglingCounterKey); Must(!Matches(bad,player),"missing expected counter");
   power[JugglingCounterKey] = "3"; Must(!Matches(bad,player),"malformed expected counter");
   power[JugglingCounterKey] = 3;
   power["id"] = "OTHER_POWER"; Must(!Matches(bad,player),"wrong expected id");
   foreach (var broken in new global::PowerModel[] {
     new MegaCrit.Sts2.Core.Models.Powers.JugglingPower(null),
     new MegaCrit.Sts2.Core.Models.Powers.JugglingPower(new { attacksPlayedThisTurn = "3" }),
     new PowerModel { Id = new ModelId { Entry = "JUGGLING_POWER" }, Amount = 1 }
   }) {
     pet.Powers[0] = broken;
     Must(OstyState(pet)["powers"]![0]![JugglingCounterKey] == null && !Matches(three,player),
       "unavailable backing field or wrong runtime type");
   }
   pet.Powers[0] = ordinary;
   pet.PetOwner = new Player(); Must(!Matches(alive,player),"wrong owner");
   player.Osty = null; Must(!Matches(alive,player),"missing pet");
   Console.WriteLine("Compiled production local Osty matcher and snapshot checks passed.");
 }
}`)
    const result = spawnSync('dotnet', ['run', '--project', join(dir, 'check.csproj')], {encoding:'utf8',timeout:120_000})
    assert.equal(result.status, 0, result.stdout + '\n' + result.stderr)
    console.log(result.stdout.trim())
  } finally { await rm(dir, {recursive:true, force:true}) }
}
