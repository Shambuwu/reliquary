import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { readFile } from 'node:fs/promises'
const require = createRequire(import.meta.url)
const bundle = await build({
  stdin: {contents: `import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {RecommendedSequence} from './src/renderer/src/overlays/sts2/CombatAdvisor';
export {planTurn, withTurnPreview} from './src/main/headless/PolicyTurn';
export const render = props => renderToStaticMarkup(React.createElement(RecommendedSequence, {...props, cardData: null}));`, resolveDir: process.cwd(), loader: 'tsx'},
  tsconfig: 'tsconfig.web.json', bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react-dom', 'react-dom/server', 'react/jsx-runtime', 'styled-components'], logLevel: 'warning'
})
const mod = {exports:{}}
runInNewContext(bundle.outputFiles[0].text, {module:mod, exports:mod.exports,
  require: id => id === 'styled-components' ? Object.assign(require(id).default, require(id)) : require(id), console, process})
const {planTurn, withTurnPreview, render} = mod.exports
const action = (depth, end = false) => ({index:0, fingerprint:'action-'+depth, verb:end?'EndTurn':'PlayCard'})
const frame = depth => ({ok:true, status:'decision', live_state_match:true, branch_depth:depth,
  trailing_obs:'fixture', policy_history:Array.from({length:depth},()=>({action:0})),
  decision_snapshot:{state_signature:'state-'+depth, action_count:1, actions:[action(depth)],
    state:{round_number:1,current_side:'Player',player:{energy:3}}}})
const step = a => ({kind:a.verb==='EndTurn'?'end-turn':'play-card',label:a.verb,verb:a.verb,sourceIndex:0})
const base = {label:'PlayCard',verb:'PlayCard',cardId:null,targetId:null,score:.6,probability:.6,sequence:[]}
async function fixture({line=0,end=false,fail=false,stale=false}={}) {
  let current=true, calls=0, result
  await planTurn({},frame(0),action(0,end),step,async req=>{
    calls++
    if (fail) throw Error('fixture unavailable')
    if (stale) current=false
    const next=frame(req.branch_actions.length)
    if (req.branch_actions.length===4) next.decision_snapshot.actions=[action(4,true)]
    return next
  },async()=>({n_actions:1,actions:[{row:0,prob:1,banned:false}]}),()=>current,
  (sequence,note,complete)=>{result=withTurnPreview(base,sequence,note,complete)},undefined,line)
  return {result,calls}
}
const primary=await fixture(), alternate=await fixture({line:1}), end=await fixture({end:true})
assert.equal(primary.calls,4)
assert.equal(primary.result.sequence.length,5)
assert.equal(primary.result.preview.complete,true)
assert.equal(alternate.calls,2)
assert.equal(alternate.result.sequence.length,3)
assert.equal(alternate.result.preview.complete,false)
assert.match(alternate.result.preview.note,/Preview limit/)
assert.equal(end.calls,0,'End Turn is not simulated by this planner')
assert.equal(end.result.preview.complete,true,'Complete means plan coverage, not evaluated outcome')
assert.equal(alternate.result.probability,.6,'Opening policy probability must not become a rollout value')
const html=render({recommendation:primary.result,alternatives:[alternate.result,end.result,base]})
for (const text of ['outcomes not compared','showing 3 of 5 steps','Preview limit · 3 steps',
  'End turn planned · outcome not simulated','Opening only · continuation not evaluated']) assert.ok(html.includes(text),text)
const failed=await fixture({line:1,fail:true})
assert.equal(failed.result.preview.complete,false)
assert.ok(render({recommendation:end.result,alternatives:[failed.result]}).includes('Partial plan · continuation unavailable'))
const stale=await fixture({stale:true})
assert.equal(stale.result.sequence.length,1,'No stale continuation may be published')
assert.equal(stale.result.preview.note,'Planning…')
for (let n=0;n<3;n++) {
  const again=await fixture({line:1})
  assert.equal(JSON.stringify(again),JSON.stringify(alternate),'Deterministic preview coverage')
}
const main=await readFile('src/main/index.ts','utf8')
assert.ok(main.includes('primary = withTurnPreview(recommendation, sequence, turnNote, searchComplete)'))
assert.ok(main.includes('alternatives[line - 1] = withTurnPreview(alternatives[line - 1]!, sequence, turnNote, searchComplete)'))
console.log('Production turn planner → preview payload → renderer: primary/alternative horizons, unsimulated End Turn, failures, stale updates and deterministic call bounds passed.')
