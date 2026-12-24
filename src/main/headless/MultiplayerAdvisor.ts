import type { Sts2MultiplayerCardComparison, Sts2MultiplayerComparison } from '@shared/types'
import type { prepareMultiplayerHostCheckpoint } from './MultiplayerHostCheckpoint'
import type { SpireNetMultiplayerRequest, SpireNetShadowSummary } from './SpireNetHostClient'

type Prepared=NonNullable<ReturnType<typeof prepareMultiplayerHostCheckpoint>>
type Candidate=NonNullable<SpireNetShadowSummary['candidates']>[number]
type Runner=(request:SpireNetMultiplayerRequest)=>Promise<SpireNetShadowSummary>
const metric=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&Math.abs(n)<=0x7fffffff

/** Measured immediate card effects only, not a policy/model estimate. Choose
 * at most eight rows, favoring distinct cards before alternate targets.
 * The actual candidate list and all results came from the restored game. */
export async function evaluateMultiplayer(
  prepared:Prepared,run:Runner,current:()=>boolean,
  progress:(result:Sts2MultiplayerComparison)=>void,
  branchBudgetMs=9000
):Promise<{ok:boolean;detail:string;result?:Sts2MultiplayerComparison}>{
  const {plan,replayEvents,expectedLiveState,expectedChecksums}=prepared
  const request:SpireNetMultiplayerRequest={op:'mp_prefix',plan,replayEvents,expectedLiveState,expectedChecksums}
  const root=await run(request)
  if(!current())return {ok:false,detail:'Combat changed.'}
  if(!root.ok||root.status!=='mp_decision'||root.live_state_match!==true||
     root.local_seat!==plan.localSeat||root.round!==expectedLiveState.round_number||
     root.replay_events_consumed!==replayEvents.length||expectedChecksums.length===0||
     root.checksums_matched!==expectedChecksums.length||typeof root.root_signature!=='string'||
     !/^[0-9A-F]{64}$/.test(root.root_signature)||!Array.isArray(root.candidates)||root.candidates.length>256)
    return {ok:false,detail:root.status==='mp_waiting'?'Waiting for your settled co-op turn.':
      'The co-op replay has not reproduced the exact live state.'}
  const rows=root.candidates
  const hand=expectedLiveState.piles.hand
  if(new Set(rows.map(r=>r.fingerprint)).size!==rows.length||
     !rows.every((r,i)=>r.index===i&&r.seat===plan.localSeat&&typeof r.fingerprint==='string'&&
       metric(r.hand_index)&&r.hand_index>=0&&r.hand_index<hand.length&&
       hand[r.hand_index]?.id===r.card_id&&hand[r.hand_index]?.upgrade_level===r.card_upgrade&&
       metric(r.card_cost)&&r.card_cost>=0&&
       (r.target_id===null||(metric(r.target_id)&&r.target_id>=0))&&
       (r.target_name===null||typeof r.target_name==='string')&&
       (r.target_side===null||r.target_side==='ally'||r.target_side==='enemy')))
    return {ok:false,detail:'The local card action identity is inconsistent.'}
  const distinct:Candidate[]=[],remaining:Candidate[]=[]
  const seen=new Set<number>()
  for(const row of rows){if(seen.has(row.hand_index))remaining.push(row);else{seen.add(row.hand_index);distinct.push(row)}}
  const selected=[...distinct,...remaining].slice(0,8)
  const outcomes:Sts2MultiplayerCardComparison[]=[]
  let checked=0
  const projection=(pending:boolean):Sts2MultiplayerComparison=>{
    const bestDamage=Math.max(0,...outcomes.map(c=>c.enemyHpRemoved))
    const bestBlock=Math.max(0,...outcomes.map(c=>c.localBlockDelta))
    return {localSeat:plan.localSeat,total:rows.length,checked,pending,
      cards:outcomes.map(c=>({...c,bestDamage:bestDamage>0&&c.enemyHpRemoved===bestDamage,
        bestBlock:bestBlock>0&&c.localBlockDelta===bestBlock}))}
  }
  progress(projection(selected.length>0))
  const deadline=Date.now()+branchBudgetMs
  for(let i=0;i<selected.length;i+=2){
    if(!current()||Date.now()>deadline)break
    const batch=selected.slice(i,i+2)
    const results=await Promise.all(batch.map(row=>run({...request,root_signature:root.root_signature,
      candidate_fingerprint:row.fingerprint}).catch(()=>null)))
    if(!current())return {ok:false,detail:'Combat changed.'}
    checked+=batch.length
    for(let j=0;j<batch.length;j++){
      const row=batch[j]!,result=results[j]
      if(!result||!result.ok||result.status!=='mp_branch'||result.live_state_match!==true||
        result.replay_events_consumed!==replayEvents.length||result.checksums_matched!==expectedChecksums.length||
        result.root_signature!==root.root_signature||result.candidate_fingerprint!==row.fingerprint||
        result.local_seat!==plan.localSeat||result.round!==root.round||result.rng_unchanged!==true)continue
      const values=[result.enemy_hp_removed,result.enemy_block_removed,result.local_hp_delta,result.local_block_delta,
        result.local_energy_delta,result.teammate_hp_delta,result.teammate_block_delta]
      if(!values.every(metric))continue
      const [damage,enemyBlock,hp,block,energy,peerHp,peerBlock]=values as number[]
      outcomes.push({cardId:row.card_id,upgrade:row.card_upgrade,handIndex:row.hand_index,
        targetName:row.target_name,targetSide:row.target_side,enemyHpRemoved:damage!,
        enemyBlockRemoved:enemyBlock!,localHpDelta:hp!,localBlockDelta:block!,localEnergyDelta:energy!,
        teammateHpDelta:peerHp!,teammateBlockDelta:peerBlock!,bestDamage:false,bestBlock:false})
    }
    progress(projection(i+2<selected.length))
  }
  if(!current())return {ok:false,detail:'Combat changed.'}
  const result=projection(false)
  return {ok:true,result,detail:rows.length===0?'No legal local card play. Potions are not evaluated.':
    outcomes.length===0?'No fully settled deterministic immediate card effects yet.':
      'Co-op beta: measured immediate effects only. No full-turn model or teammate predictions.'}
}
