import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { runInThisContext } from 'node:vm'
const bundle=await build({entryPoints:['src/main/headless/MultiplayerAdvisor.ts'],bundle:true,write:false,platform:'node',format:'cjs',target:'node20'})
const module={exports:{}}
runInThisContext('(function(module){'+bundle.outputFiles[0].text+'\n})',{filename:'mp-advisor-fixture.cjs'})(module)
const {evaluateMultiplayer}=module.exports
const prepared={plan:{localSeat:1},replayEvents:[{index:0}],expectedChecksums:[{id:7,checksum:123}],
 expectedLiveState:{round_number:1,piles:{hand:[{id:'STRIKE',upgrade_level:0},{id:'DEFEND',upgrade_level:0},{id:'SURVIVOR',upgrade_level:0}]}}}
const rootSignature='A'.repeat(64)
const rows=['STRIKE','DEFEND','SURVIVOR'].map((card_id,index)=>({index,seat:1,card_id,card_upgrade:0,
 fingerprint:'local-'+index,hand_index:index,card_cost:1,target_id:null,target_name:null,target_side:null}))
const root={ok:true,status:'mp_decision',live_state_match:true,local_seat:1,round:1,replay_events_consumed:1,
 checksums_matched:1,root_signature:rootSignature,candidates:rows}
const branch=(req)=>({ok:true,status:'mp_branch',live_state_match:true,local_seat:1,round:1,
 replay_events_consumed:1,checksums_matched:1,root_signature:rootSignature,candidate_fingerprint:req.candidate_fingerprint,
 rng_unchanged:true,enemy_hp_removed:req.candidate_fingerprint==='local-0'?6:0,enemy_block_removed:0,
 local_hp_delta:0,local_block_delta:req.candidate_fingerprint==='local-1'?5:0,local_energy_delta:-1,
 teammate_hp_delta:0,teammate_block_delta:0})
let calls=[],active=0,peak=0
const result=await evaluateMultiplayer(prepared,async req=>{
 calls.push(req)
 if(!req.candidate_fingerprint)return root
 active++;peak=Math.max(peak,active)
 await new Promise(resolve=>setTimeout(resolve,5));active--
 if(req.candidate_fingerprint==='local-2')return {ok:false,status:'mp_branch_unresolved'}
 return branch(req)
},()=>true,()=>{})
assert.equal(result.ok,true)
assert.equal(result.result.checked,2)
assert.equal(result.result.total,3)
assert.equal(peak,1,'only one branch may be in flight')
assert.equal(result.result.cards.length,2)
assert.equal(result.result.cards[0].bestDamage,true)
assert.equal(result.result.cards[1].bestBlock,true)
assert.deepEqual(calls.map(x=>x.candidate_fingerprint??'root'),['root','local-0','local-1'])
for(const rejected of [{...root,checksums_matched:0},{...root,local_seat:0},
 {...root,candidates:[{...rows[0],seat:0}]},{...root,candidates:[{...rows[0],card_id:'NOT_LOCAL'}]}]){
 let requests=0
 const out=await evaluateMultiplayer(prepared,async()=>{requests++;return rejected},()=>true,()=>{})
 assert.equal(out.ok,false);assert.equal(requests,1)
}
const badBranches=await evaluateMultiplayer(prepared,async req=>!req.candidate_fingerprint?root:{...branch(req),rng_unchanged:false},()=>true,()=>{})
assert.equal(badBranches.result.cards.length,0)
const stale=await evaluateMultiplayer(prepared,async()=>root,()=>false,()=>assert.fail('stale result not published'))
assert.equal(stale.ok,false)
console.log('Co-op local comparisons: exact prefix/seat/card/checksum, no stale or unresolved branch, separate damage/block results.')

for(const seat of [2,3]){
 const group={...prepared,plan:{localSeat:seat}};
 const groupRoot={...root,local_seat:seat,candidates:rows.map(r=>({...r,seat}))};
 const outcome=await evaluateMultiplayer(group,async req=>!req.candidate_fingerprint?groupRoot:{...branch(req),local_seat:seat},()=>true,()=>{});
 assert.equal(outcome.ok,true);assert.equal(outcome.result.localSeat,seat);assert.equal(outcome.result.cards.length,2);
}

const capped=await evaluateMultiplayer(prepared,async req=>!req.candidate_fingerprint?root:branch(req),()=>true,()=>{},-1)
assert.equal(capped.result.checked,0,'no branch may start after the budget expires')
assert.equal(capped.result.pending,false)
let current=true, staleCalls=0
const obsolete=await evaluateMultiplayer(prepared,async req=>{staleCalls++;if(!req.candidate_fingerprint)return root;current=false;return branch(req)},()=>current,()=>{})
assert.equal(obsolete.ok,false);assert.equal(staleCalls,2,'stale work stops before another full replay')
console.log('Co-op low-load budget: root plus <=2 serial branches, coverage, deadline and stale-state stop.')
