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
  const serialize = snapshot.slice(snapshot.indexOf('    private static JsonObject OstyState('), snapshot.indexOf('    private static JsonObject CaptureOrbQueue('))
  assert.ok(compare && helpers && serialize)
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
class PowerModel { public ModelId Id = new(); public int Amount; public bool SkipNextDurationTick; public string TypeForCurrentAmount = "Buff"; }
class Program {
${compare}
${helpers}
${serialize}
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
