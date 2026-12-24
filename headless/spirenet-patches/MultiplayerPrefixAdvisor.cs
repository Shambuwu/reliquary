using System;
using System.Collections.Generic;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using MegaCrit.Sts2.Core.Combat;
using MegaCrit.Sts2.Core.Entities.Cards;
using MegaCrit.Sts2.Core.Entities.Creatures;
using MegaCrit.Sts2.Core.Entities.Multiplayer;
using MegaCrit.Sts2.Core.Entities.Players;
using MegaCrit.Sts2.Core.GameActions;
using MegaCrit.Sts2.Core.GameActions.Multiplayer;
using MegaCrit.Sts2.Core.Models;
using MegaCrit.Sts2.Core.Rooms;
using MegaCrit.Sts2.Core.Runs;
using MegaCrit.Sts2.Core.Saves;
using SpireHost.Driver;
using SpireHost.Replay;

namespace SpireHost.Search;

// Experimental exact-prefix comparison. Every request runs in an isolated
// headless game replay, never in the player's actual game process. Candidates
// are ONLY the local player's legal card plays. No teammate action or choice
// is generated, and no model probabilities or turn outcome are fabricated.
internal static class MultiplayerPrefixAdvisor
{
    private sealed record Candidate(CardModel Card, Creature? Target, uint CardIndex, int HandIndex, string Fingerprint);

    internal static JsonObject Run(HostSession session, JsonObject request)
    {
        try
        {
            MultiplayerPrefixInput input = MultiplayerPrefixInput.Parse(request);
            var replayer = new McrReplayer(session.Pump);
            var result = replayer.RunPrefix(input.File, input.LocalId, input.ExpectedChecksums,
                run => Compare(replayer, run, input, request));
            if (result.Output == null)
                return Failure(result.Result.Status == "not_ready" ? "mp_waiting" : "mp_replay_rejected",
                    "The multiplayer replay prefix did not reproduce a settled local decision.");
            result.Output["replay_events_consumed"] = result.Result.EventsInjected;
            result.Output["checksums_matched"] = result.Result.Matched;
            return result.Output;
        }
        catch
        {
            // No errors containing paths, IDs or checkpoint data on the wire.
            return Failure("mp_replay_rejected","The multiplayer replay request could not be reproduced.");
        }
    }

    private static JsonObject Compare(McrReplayer replayer, RunState run, MultiplayerPrefixInput input, JsonObject request)
    {
        var proof=ShadowLiveStateMatcher.CompareReplayPrefix(run,input.ExpectedLive,input.LocalSeat,input.LocalId);
        if(!proof.Matched)
            return Failure("mp_state_mismatch","The recovered multiplayer state does not match the live combat.");
        Player local=run.Players[input.LocalSeat];
        if(run.CurrentRoom is not CombatRoom room || !McrReplayer.ReadyForPlayerAction(local))
            return Failure("mp_waiting","Your local combat action is not ready yet.");
        var cs=room.CombatState;
        List<Candidate> candidates=LegalCards(local,cs,input.LocalSeat);
        // Bind exactly the same root projection and sealed candidate set to
        // every independent one-action branch request.
        string signature=Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(
            input.ExpectedLive.ToJsonString()+"|"+string.Join(";",candidates.Select(c=>c.Fingerprint)))));
        if(request["candidate_fingerprint"] is JsonValue choice)
        {
            if(request["root_signature"]?.GetValue<string>()!=signature ||
                !choice.TryGetValue(out string? selected))
                return Failure("mp_prefix_mismatch","The local decision changed.");
            var matches=candidates.Where(c=>c.Fingerprint==selected).ToList();
            if(matches.Count!=1)return Failure("mp_prefix_mismatch","The selected local legal row is no longer unique.");
            JsonObject result=Branch(replayer,run,room,local,matches[0],input.LocalSeat);
            result["root_signature"]=signature;
            result["candidate_fingerprint"]=selected;
            result["live_state_fields_compared"]=proof.ComparedFields;
            return result;
        }
        JsonArray rows=new JsonArray();
        for(int i=0;i<candidates.Count;i++)
        {
            Candidate c=candidates[i];
            rows.Add(new JsonObject
            {
                ["index"]=i, ["seat"]=input.LocalSeat, ["fingerprint"]=c.Fingerprint,
                ["card_id"]=c.Card.Id.Entry, ["card_upgrade"]=c.Card.CurrentUpgradeLevel,
                ["card_cost"]=c.Card.EnergyCost.GetResolved(), ["hand_index"]=c.HandIndex,
                ["target_id"]=c.Target?.CombatId, ["target_name"]=c.Target?.ModelId.Entry,
                ["target_side"]=c.Target==null?null:c.Target.IsEnemy?"enemy":"ally",
            });
        }
        return new JsonObject
        {
            ["ok"]=true,["status"]="mp_decision",["detail"]="Verified local multiplayer card candidates.",
            ["live_state_match"]=true,["live_state_fields_compared"]=proof.ComparedFields,
            ["root_signature"]=signature,["local_seat"]=input.LocalSeat,
            ["round"]=cs.RoundNumber,["candidates"]=rows
        };
    }

    private static List<Candidate> LegalCards(Player local,CombatState cs,int seat)
    {
        var rows=new List<Candidate>();
        IReadOnlyList<CardModel> hand=PileType.Hand.GetPile(local).Cards;
        for(int i=0;i<hand.Count;i++)
        {
            CardModel card=hand[i];
            if(!card.CanPlay(out _,out _)||!NetCombatCardDb.Instance.TryGetCardId(card,out uint cardIndex))
                continue;
            IEnumerable<Creature?> targets=card.TargetType switch
            {
                TargetType.AnyEnemy=>cs.HittableEnemies.Cast<Creature?>(),
                TargetType.AnyAlly=>cs.PlayerCreatures.Where(p=>p.IsPlayer&&p.IsAlive&&p!=local.Creature&&p.IsHittable).Cast<Creature?>(),
                _=>new Creature?[]{null},
            };
            foreach(Creature? target in targets)
            {
                if(!card.CanPlayTargeting(target)||target!=null&&!target.CombatId.HasValue)continue;
                string fingerprint=seat+"|"+cardIndex+"|"+card.Id.Entry+"|"+card.CurrentUpgradeLevel+
                    "|"+card.EnergyCost.GetResolved()+"|"+(target?.CombatId?.ToString()??"-");
                rows.Add(new Candidate(card,target,cardIndex,i,fingerprint));
            }
        }
        if(rows.Select(row=>row.Fingerprint).Distinct().Count()!=rows.Count)
            throw new InvalidOperationException("Ambiguous local combat rows.");
        return rows;
    }

    private static JsonObject Branch(McrReplayer replayer,RunState run,CombatRoom room,Player local,Candidate row,int seat)
    {
        var cs=room.CombatState;
        int round=cs.RoundNumber;
        var before=cs.Enemies.Where(c=>c.IsAlive).ToList();
        if(before.Any(c=>!c.CombatId.HasValue)||before.Select(c=>c.CombatId).Distinct().Count()!=before.Count)
            return Failure("mp_branch_unresolved","Enemy identity is incomplete.");
        var beforeHealth=before.ToDictionary(c=>c.CombatId!.Value,c=>c.CurrentHp);
        var beforeBlocks=before.ToDictionary(c=>c.CombatId!.Value,c=>c.Block);
        int hp=local.Creature.CurrentHp,block=local.Creature.Block,energy=local.PlayerCombatState!.Energy;
        int peerHp=run.Players.Where(p=>p.NetId!=local.NetId).Sum(p=>p.Creature.CurrentHp),
            peerBlock=run.Players.Where(p=>p.NetId!=local.NetId).Sum(p=>p.Creature.Block);
        string rng=RngFingerprint(run,cs);
        // Game replay receives historical actions by this exact queue path.
        // Our hypothetical card is the only extra action injected. We never
        // inject EndTurn or a future human selection/teammate action.
        var action=new NetPlayCardAction {card=NetCombatCard.FromModel(row.Card),modelId=row.Card.Id,targetId=row.Target?.CombatId};
        RunManager.Instance.ActionQueueSet.EnqueueWithoutSynchronizing(action.ToGameAction(local));
        replayer.SettlePrefixBranch();
        // Keep only fully settled same-turn deterministic results. A remote
        // or local choice, random draw/target, ended combat, and turn change
        // are all explicitly incomplete rather than assigned a score.
        if(!ReferenceEquals(run.CurrentRoom,room)||!CombatManager.Instance.IsInProgress||
            cs.RoundNumber!=round||!McrReplayer.ReadyForPlayerAction(local)||
            rng!=RngFingerprint(run,cs)||local.PlayerCombatState==null||
            cs.Enemies.Any(c=>c.IsAlive&&(!c.CombatId.HasValue||!beforeHealth.ContainsKey(c.CombatId.Value))))
            return Failure("mp_branch_unresolved","This card's immediate result requires another choice or random/turn outcome.");
        int damage=0,enemyBlockDamage=0;
        foreach(var enemy in before)
        {
            if(enemy.CombatId==null||(!enemy.IsDead&&!cs.Enemies.Contains(enemy)))return Failure("mp_branch_unresolved","Enemy roster changed.");
            damage+=beforeHealth[enemy.CombatId.Value]-enemy.CurrentHp;
            enemyBlockDamage+=beforeBlocks[enemy.CombatId.Value]-enemy.Block;
        }
        return new JsonObject
        {
            ["ok"]=true,["status"]="mp_branch",["detail"]="Settled deterministic immediate local card effect.",
            ["live_state_match"]=true,["local_seat"]=seat,["round"]=round,
            ["enemy_hp_removed"]=damage,["enemy_block_removed"]=enemyBlockDamage,
            ["local_hp_delta"]=local.Creature.CurrentHp-hp,["local_block_delta"]=local.Creature.Block-block,
            ["local_energy_delta"]=local.PlayerCombatState.Energy-energy,
            ["teammate_hp_delta"]=run.Players.Where(p=>p.NetId!=local.NetId).Sum(p=>p.Creature.CurrentHp)-peerHp,
            ["teammate_block_delta"]=run.Players.Where(p=>p.NetId!=local.NetId).Sum(p=>p.Creature.Block)-peerBlock,
            ["rng_unchanged"]=true
        };
    }

    private static string RngFingerprint(RunState run,CombatState combat)
    {
        var sb=new StringBuilder();
        void Add(IEnumerable<KeyValuePair<int,SerializableRng>> entries)
        {
            foreach(var pair in entries.OrderBy(p=>p.Key))
            {
                var r=pair.Value;
                sb.Append('|').Append(pair.Key).Append(':').Append(r.counter).Append(':')
                    .Append(r.state0).Append(':').Append(r.state1).Append(':').Append(r.state2).Append(':').Append(r.state3);
            }
        }
        void AddOne(SerializableRng r)
        {
            sb.Append('|').Append(r.counter).Append(':').Append(r.state0).Append(':')
                .Append(r.state1).Append(':').Append(r.state2).Append(':').Append(r.state3);
        }
        // MonsterModel has a separate RNG, in addition to the RunRngSet.
        // Capture every monster stream and the game's Chaotic fallback.
        AddOne(MegaCrit.Sts2.Core.Random.Rng.Chaotic.ToSerializable());
        foreach(Creature monster in combat.Enemies.Where(c=>c.Monster!=null).OrderBy(c=>c.CombatId))
        {
            sb.Append("|monster:").Append(monster.CombatId);
            AddOne(monster.Monster!.Rng.ToSerializable());
        }
        var root=run.Rng.ToSerializable();
        sb.Append(root.Seed);
        Add(root.Rngs.Select(kv=>new KeyValuePair<int,SerializableRng>((int)kv.Key,kv.Value)));
        foreach(Player p in run.Players)
        {
            var rng=p.PlayerRng.ToSerializable();
            sb.Append('|').Append(rng.Seed);
            Add(rng.Rngs.Select(kv=>new KeyValuePair<int,SerializableRng>((int)kv.Key,kv.Value)));
        }
        return sb.ToString();
    }

    private static JsonObject Failure(string status,string detail)=>new JsonObject
    {
        ["ok"]=false,["status"]=status,["detail"]=detail,["live_state_match"]=false
    };
}
