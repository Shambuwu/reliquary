import assert from 'node:assert/strict'
import {build} from 'esbuild'
import {mkdtemp,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
const dir=await mkdtemp(join(tmpdir(),'coop-trial-'))
try{
 const file=join(dir,'test.mjs')
 await build({stdin:{contents:"export { CoopTrial } from './src/main/diagnostics/CoopTrial'; export { evaluateMultiplayer } from './src/main/headless/MultiplayerAdvisor'",resolveDir:process.cwd(),loader:'ts'},outfile:file,bundle:true,platform:'node',format:'esm'})
 const {CoopTrial,evaluateMultiplayer}=await import(pathToFileURL(file))
 const trial=new CoopTrial()
 assert.equal(trial.locked,false)
 for(const mode of ['baseline','capture','root']){
  trial.begin(mode,100)
  assert.equal(trial.claimRoot(),mode==='root');assert.equal(trial.claimRoot(),false)
  trial.record('private-data',5,101);trial.record('poll',NaN,102);trial.record('poll',4,103)
  const report=trial.stop('freeze',110)
  assert.deepEqual(report.rows,[{phase:'poll',t:3,value:4},{phase:'freeze',t:10,value:0}])
  assert.equal(trial.mode,null);assert.equal(trial.locked,true)
 }
 const prepared={plan:{localSeat:1},replayEvents:[],expectedChecksums:[1],
 expectedLiveState:{round_number:1,piles:{hand:[{id:'A',upgrade_level:0}]}}}
 let calls=0
 const root={ok:true,status:'mp_decision',live_state_match:true,local_seat:1,round:1,replay_events_consumed:0,checksums_matched:1,root_signature:'A'.repeat(64),
 candidates:[{index:0,seat:1,fingerprint:'local',hand_index:0,card_id:'A',card_upgrade:0,card_cost:1,target_id:null,target_name:null,target_side:null}]}
 await evaluateMultiplayer(prepared,async()=>{calls++;return root},()=>true,()=>{},-1)
 assert.equal(calls,1,'root test must never start branches')
 const main=await readFile('src/main/index.ts','utf8')
 assert.match(main,/if\(coopTrial.locked\)\{trialPoll\(\);return\}/)
 assert.match(main,/if\(coopTrial.mode!=='root'/)
 assert.match(main,/trialFinishing=false/)
 assert.match(main,/setCoopComputeBusy\(false\)\s+latestRawCombatSnapshot=null/)
 assert.match(main,/setTimeout\(\(\)=>void finishTrial\('timeout'\),20000\)/)
 console.log('Trial defaults, mode isolation, bounded report, stop invalidation and actual root-only evaluator passed.')
}finally{await rm(dir,{recursive:true,force:true})}
