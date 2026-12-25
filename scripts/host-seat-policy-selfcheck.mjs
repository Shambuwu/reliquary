import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInThisContext } from 'node:vm'
import { build } from 'esbuild'

export async function checkSeatPolicy(snapshotSource) {
  const bundle = await build({
    entryPoints: ['src/main/headless/PolicyTurn.ts'], bundle: true, write: false,
    platform: 'node', format: 'cjs', target: 'node20'
  })
  const module = { exports: {} }
  runInThisContext('(function (module) { ' + bundle.outputFiles[0].text + '\n})',
    { filename: 'policy-seat-fixture.cjs' })(module)
  const { admitLocalSeatActions, rankLocalSeatActions, rankActions, onlyEndTurn, planTurn } = module.exports

  const action = (index, seat, verb, extra = {}) => ({
    index, seat, verb, decision_kind: 'Combat', fingerprint: 'fixture-' + index, ...extra
  })
  const union = {
    seat_count: 2, acting_seat: -1, seat_mask: 3, action_count: 4, state_signature: 'fixture-root',
    decision_kind: 'Combat', state: { player: { energy: 3 } }, actions: [
      action(0, 0, 'UsePotion', { source_index: 0, potion_id: 'SAME_POTION' }),
      action(1, 1, 'UsePotion', { source_index: 0, potion_id: 'SAME_POTION', target_side: 'ally', target_is_self: false }),
      action(2, 0, 'PlayCard', { card_id: 'DEFEND' }),
      action(3, 1, 'PlayCard', { card_id: 'DEFEND' })
    ]
  }
  const proof = { seat: 1, decisionSignature: union.state_signature }
  const inference = { n_actions: 4, actions: [0.55, 0.28, 0.15, 0.02].map((prob, row) => ({ row, prob })) }
  assert.deepEqual([...admitLocalSeatActions(union, proof)], [1, 3])
  assert.deepEqual(rankLocalSeatActions(inference, union, proof).map(({ action, probability }) =>
    [action.index, probability]), [[1, 0.28], [3, 0.02]])
  assert.equal(rankLocalSeatActions(inference, union, proof)[0].action.target_side, 'ally')
  assert.throws(() => rankLocalSeatActions({ ...inference, n_actions: 2 }, union, proof), /do not match/)
  const remoteEnd = {
    ...union, acting_seat: 0, seat_mask: 1, action_count: 1, actions: [action(0, 0, 'EndTurn')]
  }
  const remotePrompt = {
    ...remoteEnd, decision_kind: 'CardSelect',
    actions: [action(0, 0, 'ConfirmSelection', { decision_kind: 'CardSelect' })]
  }
  const localPrompt = {
    ...remotePrompt, acting_seat: 1, seat_mask: 2,
    actions: [action(0, 1, 'ConfirmSelection', { decision_kind: 'CardSelect' })]
  }
  assert.deepEqual([...admitLocalSeatActions(localPrompt, proof)], [0])
  for (const rejected of [
    remoteEnd, remotePrompt, { ...localPrompt, acting_seat: -1 }, { ...union, seat_mask: 1 },
    { ...union, acting_seat: 1 }, { ...union, acting_seat: undefined }, { ...union, seat_count: undefined },
    { ...union, actions: union.actions.map(row => ({ ...row, seat: undefined })) },
    { ...union, actions: [action(0, 4, 'EndTurn'), ...union.actions.slice(1)] },
    { ...union, actions: [action(3, 1, 'EndTurn'), ...union.actions.slice(1)] }
  ]) {
    assert.equal(admitLocalSeatActions(rejected, proof), null)
    assert.equal(rankLocalSeatActions(inference, rejected, proof), null)
  }
  assert.equal(admitLocalSeatActions(union, null), null)
  assert.equal(admitLocalSeatActions(union, { ...proof, seat: -1 }), null)
  assert.equal(admitLocalSeatActions(union, { ...proof, decisionSignature: 'stale' }), null)
  assert.throws(() => rankActions(inference, union), /not enabled/)
  assert.equal(onlyEndTurn(remoteEnd), undefined)
  const explicitSolo = { ...remoteEnd, seat_count: 1 }
  const soloEnd = { ...remoteEnd, seat_count: undefined, acting_seat: undefined, seat_mask: undefined,
    actions: [{ ...remoteEnd.actions[0], seat: undefined }] }
  assert.equal(onlyEndTurn(explicitSolo).index, 0)
  assert.equal(onlyEndTurn({ ...remoteEnd, seat_count: undefined }), undefined)
  assert.equal(onlyEndTurn(soloEnd).index, 0)
  assert.equal(rankActions({ n_actions: 1, actions: [{ row: 0, prob: 1 }] }, soloEnd)[0].action.index, 0)

  const emptySolo = { ...explicitSolo, seat_mask: 0, action_count: 0, actions: [] }
  assert.deepEqual(rankActions({n_actions: 0, actions: []}, emptySolo), [])
  assert.equal(onlyEndTurn(emptySolo), undefined)
  assert.throws(() => rankActions({n_actions: 0, actions: []}, {...emptySolo, seat_mask: 1}), /Multiplayer policy is not enabled/)

  const never = () => assert.fail('Multiplayer root must not run a branch, inference, or action renderer')
  await planTurn({}, { decision_snapshot: remotePrompt }, remotePrompt.actions[0], never, never, never,
    () => true, (steps, note, complete) => {
      assert.deepEqual(steps, [])
      assert.match(note, /not enabled/)
      assert.equal(complete, false)
    })

  const opening = action(0, 0, 'PlayCard', { card_id: 'DEFEND' })
  const soloRoot = { ...explicitSolo, actions: [opening] }
  let branches = 0
  let lastPreview
  await planTurn({}, { decision_snapshot: soloRoot, branch_depth: 0, policy_history: [] }, opening,
    () => ({ kind: 'play-card', label: 'Defend' }),
    async () => {
      branches++
      return { ok: true, status: 'decision', live_state_match: true, branch_depth: 1, trailing_obs: 'fixture',
        decision_snapshot: remotePrompt, policy_history: [{ action: 0 }] }
    },
    never, () => true, (steps, note, complete) => { lastPreview = { steps, note, complete } })
  assert.equal(branches, 1)
  assert.equal(lastPreview.steps.length, 1)
  assert.equal(lastPreview.steps[0].label, 'Defend')
  assert.match(lastPreview.note, /not enabled/)
  assert.equal(lastPreview.complete, false)

  for (const field of [
    '["seat_count"] = ctx.SeatCount', '["acting_seat"] = decision.ActingSeat',
    '["seat_mask"] = decision.SeatMask', '["seat"] = action.Seat',
    'var potion = ActionPotion(action, actor, ctx.SeatCount > 1)',
    'ReferenceEquals(target, actor.Creature)'
  ]) assert.ok(snapshotSource.includes(field), field)

  console.log('Seat policy: preserves local row IDs and scores, rejects remote prompts/rows, and keeps the solo preview gate.')
  for (const field of ['CaptureForSeat', 'ResolveRestoredSeat(ctx, seat, restoredNetId)', 'state["projected_seat"]', 'state["seat_metrics"]']) assert.ok(snapshotSource.includes(field), field)
  await checkCompiledFingerprint(snapshotSource)
  await checkCompiledReplayRows(snapshotSource)
}

async function checkCompiledFingerprint(source) {
  const sdk = spawnSync('dotnet', ['--version'], { encoding: 'utf8' })
  if (sdk.error || sdk.status !== 0) {
    if (process.platform === 'win32') throw new Error('dotnet SDK required for host seat fingerprint fixture')
    console.log('SKIP compiled host seat fingerprint check: dotnet SDK unavailable.')
    return
  }
  const major = Number(sdk.stdout.trim().split('.')[0])
  assert.ok(major >= 8)
  const start = source.indexOf('    public static string Fingerprint(')
  assert.ok(start >= 0)
  const resolverStart = source.indexOf('    internal static Player ResolveRestoredSeat(')
  const resolverEnd = source.indexOf('    internal static JsonObject CaptureForSeat(', resolverStart)
  assert.ok(resolverStart >= 0 && resolverEnd > resolverStart)
  const methods = source.slice(resolverStart, resolverEnd) + source.slice(start, source.lastIndexOf('}'))
  const dir = await mkdtemp(join(tmpdir(), 'reliquary-seat-policy-'))
  try {
    await writeFile(join(dir, 'check.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${major}.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>`)
    await writeFile(join(dir, 'Program.cs'), `using System;
using System.Collections.Generic;
using System.Linq;

// Minimal typed contracts from SpireNet v2.2 DecisionModel.cs / RunContext.cs.
enum RefKind { None, PotionSlot, Card }
record ModelId(string Entry);
record PotionModel(ModelId Id);
record Modifier(ModelId Id, int Amount);
sealed class CardEnergyCost {
    public bool CostsX => false;
    public int GetResolved() => 1;
}
sealed class CardModel {
    public ModelId Id = new("DEFEND");
    public int CurrentUpgradeLevel => 0;
    public Modifier? Enchantment => null;
    public Modifier? Affliction => null;
    public CardEnergyCost EnergyCost = new();
}
record Creature(int? CombatId, ModelId ModelId);
sealed class Player {
    public ulong NetId { get; set; }
    public List<PotionModel?> PotionSlots = new();
}
record GameRef(RefKind Kind, object? Object, int Index) {
    public bool IsNone => Kind == RefKind.None;
    public Creature? Creature => Object as Creature;
    public CardModel? Card => Object as CardModel;
}
record LegalAction(string Verb, int Seat, GameRef Source, GameRef Target);
record RunContext(Player LocalPlayer, IReadOnlyList<Player> Seats) {
    public int SeatCount => Seats.Count;
}
class Program {
${methods}
    static void Must(bool value, string label) { if (!value) throw new Exception(label); }
    static void Throws(Action action) {
        try { action(); }
        catch (InvalidOperationException) { return; }
        throw new Exception("Expected rejected actor or potion owner");
    }
    static void Main() {
        Player a = new() { NetId = 9007199254740993UL }, b = new() { NetId = ulong.MaxValue };
        a.PotionSlots.Add(new(new("A")));
        b.PotionSlots.Add(new(new("B")));
        GameRef none = new(RefKind.None, null, -1);
        LegalAction left = new("UsePotion", 0, new(RefKind.PotionSlot, a, 0), none);
        LegalAction right = new("UsePotion", 1, new(RefKind.PotionSlot, b, 0), none);
        RunContext solo = new(a, new[] { a });
        RunContext multi = new(a, new[] { a, b });
        Must(ReferenceEquals(ResolveRestoredSeat(multi, 0, a.NetId), a), "host projection");
        Must(ReferenceEquals(ResolveRestoredSeat(multi, 1, b.NetId), b), "guest projection, exact UInt64");
        Throws(() => ResolveRestoredSeat(multi, 0, b.NetId));
        Throws(() => ResolveRestoredSeat(multi, 1, a.NetId));
        Throws(() => ResolveRestoredSeat(multi, 2, b.NetId));
        Throws(() => ResolveRestoredSeat(solo, 0, a.NetId));
        var duplicate = new RunContext(a, new[] {a, a});
        Throws(() => ResolveRestoredSeat(duplicate, 0, a.NetId));
        Must(Fingerprint(left, solo) == "UsePotion|PotionSlot|0|A|-|-|-", "legacy solo fingerprint");
        Must(Fingerprint(right, multi) == "1|UsePotion|PotionSlot|0|B|-|-|-", "remote belt uses actor slot");
        b.PotionSlots[0] = new(new("A"));
        Must(Fingerprint(left, multi) != Fingerprint(right, multi), "same potion slot and ID, distinct actor");
        var card = new LegalAction("PlayCard", 0, new(RefKind.Card, new CardModel(), 0), none);
        Must(Fingerprint(card, multi) != Fingerprint(card with { Seat = 1 }, multi), "same card and slot, distinct actor");
        Throws(() => Fingerprint(right with { Seat = 2 }, multi));
        Throws(() => Fingerprint(right with { Seat = 0 }, multi));
    }
}
`)
    const result = spawnSync('dotnet', ['run', '--project', join(dir, 'check.csproj')], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stdout + '\n' + result.stderr)
    console.log('Compiled host seat fingerprint and potion owner fixture passed.')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}


async function checkCompiledReplayRows(snapshotSource) {
  const source = await readFile('headless/spirenet-patches/ShadowReplayMapping.cs', 'utf8')
  const cut = (text, start, end) => {
    const a = text.indexOf(start), b = text.indexOf(end, a + 1)
    assert.ok(a >= 0 && b > a, start)
    return text.slice(a, b)
  }
  const resolver = cut(snapshotSource, '    internal static Player ResolveRestoredSeat(', '    internal static JsonObject CaptureForSeat(')
  const mapping = cut(source, '    internal static int FindCombatActionForSeat(', '    private static int FindVerb(')
      + cut(source, '    private static string? String(', '    private static IEnumerable<int> IntArray(')
  assert.ok(mapping.includes('row.Seat != seat'))
  assert.ok(source.includes('decision.Actions.All(row => row.Seat == _seat.Value)'))
  const sdk = spawnSync('dotnet', ['--version'], {encoding:'utf8'})
  if (sdk.error || sdk.status !== 0) {
    if (process.platform === 'win32') throw new Error('dotnet SDK required for host replay seat fixture')
    console.log('SKIP compiled historical multiplayer row fixture: dotnet SDK unavailable.')
    return
  }
  const major = Number(sdk.stdout.trim().split('.')[0])
  const dir = await mkdtemp(join(tmpdir(), 'reliquary-mp-rows-'))
  try {
    await writeFile(join(dir, 'check.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${major}.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>`)
    await writeFile(join(dir, 'Program.cs'), `using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
enum RefKind { None, Card, PotionSlot, Creature }
enum Verb { PlayCard, UsePotion, DiscardPotion, EndTurn, UndoEndTurn }
enum DecisionKind { Combat, CardSelect }
record Creature(uint? CombatId);
record ModelId(string Entry);
record CardModel(ModelId Id, uint Index);
record Player(ulong NetId, Creature Creature);
record RunContext(IReadOnlyList<Player> Seats) { public int SeatCount => Seats.Count; }
record GameRef(RefKind Kind, object? Object, int Index) {
    public bool IsNone => Kind == RefKind.None;
    public Creature Creature => (Creature)Object!;
    public CardModel Card => (CardModel)Object!;
}
record LegalAction(Verb Verb, int Seat, GameRef Source, GameRef Target);
record Decision(DecisionKind Kind, List<LegalAction> Actions);
class NetCombatCardDb {
    public static readonly NetCombatCardDb Instance = new();
    public bool TryGetCardId(CardModel card, out uint id) { id = card.Index; return true; }
}
class ShadowDecisionSnapshot {
${resolver}
}
class Program {
${mapping}
    static void Must(bool b, string s) { if (!b) throw new Exception(s); }
    static void MustThrow(Action action) {
        try { action(); } catch (InvalidOperationException) { return; }
        throw new Exception("Expected rejection");
    }
    static void Main() {
        var a = new Player(9007199254740993UL, new Creature(7));
        var b = new Player(ulong.MaxValue, new Creature(8));
        var c = new RunContext(new[] {a,b});
        GameRef none = new(RefKind.None,null,-1), aTarget = new(RefKind.Creature,a.Creature,0), bTarget = new(RefKind.Creature,b.Creature,1);
        GameRef aPot = new(RefKind.PotionSlot,a,0), bPot = new(RefKind.PotionSlot,b,0);
        var decision = new Decision(DecisionKind.Combat, new() {
            new(Verb.EndTurn,0,none,none), new(Verb.EndTurn,1,none,none),
            new(Verb.UsePotion,0,aPot,bTarget), new(Verb.UsePotion,1,bPot,aTarget),
            new(Verb.UsePotion,1,bPot,bTarget),
            new(Verb.DiscardPotion,0,aPot,none), new(Verb.DiscardPotion,1,bPot,none),
            new(Verb.PlayCard,0,new(RefKind.Card,new CardModel(new("STRIKE"),20),0),aTarget),
            new(Verb.PlayCard,1,new(RefKind.Card,new CardModel(new("STRIKE"),21),0),aTarget)
        });
        JsonObject Event(string type) => new() { ["kind"]="game-action", ["complete"]=1, ["actionType"]=type, ["playerId"]=b.NetId.ToString() };
        var e = Event("NetEndPlayerTurnAction");
        Must(FindCombatActionForSeat(decision,c,e,1,b.NetId)==1,"guest EndTurn original row");
        Must(FindCombatActionForSeat(decision,c,e,0,a.NetId)==-1,"reject changed owner");
        MustThrow(()=>FindCombatActionForSeat(decision,c,e,0,b.NetId));
        e=Event("NetUsePotionAction"); e["potionIndex"]=0; e["targetPlayerId"]=a.NetId.ToString(); e["targetId"]=7;
        Must(FindCombatActionForSeat(decision,c,e,1,b.NetId)==3,"guest potion targets teammate");
        e["targetId"]=8; Must(FindCombatActionForSeat(decision,c,e,1,b.NetId)==-1,"contradictory target rejected");
        e["targetId"]=null; e["targetPlayerId"]=b.NetId.ToString();
        Must(FindCombatActionForSeat(decision,c,e,1,b.NetId)==4,"self target");
        e["targetPlayerId"]="999"; Must(FindCombatActionForSeat(decision,c,e,1,b.NetId)==-1,"unknown target");
        e=Event("NetDiscardPotionGameAction"); e["potionSlotIndex"]=0;
        Must(FindCombatActionForSeat(decision,c,e,1,b.NetId)==6,"same belt slot differs by owner");
        e=Event("NetPlayCardAction"); e["cardIndex"]=21; e["modelId"]="STRIKE"; e["targetId"]=7;
        Must(FindCombatActionForSeat(decision,c,e,1,b.NetId)==8,"guest card instance");
        e["cardIndex"]=20; Must(FindCombatActionForSeat(decision,c,e,1,b.NetId)==-1,"not teammate card");
        e=Event("NetEndPlayerTurnAction"); decision.Actions.Add(decision.Actions[1]);
        MustThrow(()=>FindCombatActionForSeat(decision,c,e,1,b.NetId));
    }
}
`)
    const result = spawnSync('dotnet', ['run','--project',join(dir,'check.csproj')],{encoding:'utf8'})
    assert.equal(result.status, 0, result.stdout+'\n'+result.stderr)
    console.log('Compiled exact historical row fixture passed: guest cards, teammate targets, same-slot potions, EndTurn, duplicate rows.')
  } finally { await rm(dir,{recursive:true,force:true}) }
}
