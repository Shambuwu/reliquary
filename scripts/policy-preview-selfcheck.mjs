import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { readFile } from 'node:fs/promises'
const require = createRequire(import.meta.url)
const bundle = await build({
  stdin: {contents: `import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {CombatAdvisor, RecommendedSequence, MultiplayerOptions} from './src/renderer/src/overlays/sts2/CombatAdvisor';
export {multiplayerAdvisorUpdate} from './src/main/headless/AdvisorPublication';
export {distinctOpenings, planTurn, policyStepAtSnapshot, withTurnPreview} from './src/main/headless/PolicyTurn';
export const render = props => renderToStaticMarkup(React.createElement(RecommendedSequence, {...props, cardData: null}));
export const renderCoop = props => renderToStaticMarkup(React.createElement(MultiplayerOptions, {...props,cardData:null}));
export const renderAdvisor = props => renderToStaticMarkup(React.createElement(CombatAdvisor, {
  hand: [], drawPileCount: 0, cardData: null, currentSide: 1, mode: 'live', ...props
}));`, resolveDir: process.cwd(), loader: 'tsx'},
  tsconfig: 'tsconfig.web.json', bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react-dom', 'react-dom/server', 'react/jsx-runtime', 'styled-components'], logLevel: 'warning'
})
const mod = {exports:{}}
runInNewContext(bundle.outputFiles[0].text, {module:mod, exports:mod.exports,
  require: id => id === 'styled-components' ? Object.assign(require(id).default, require(id)) : require(id), console, process,
  window: {innerWidth:1920,innerHeight:1080,localStorage:{getItem:()=>null}}})
const {distinctOpenings, planTurn, policyStepAtSnapshot, withTurnPreview, render, renderAdvisor, renderCoop} = mod.exports
const replayDiagnostic = (diagnosticKind, detail, overrides={}) => renderAdvisor({
  characterId:'SILENT',enemiesState:{enemies:[],player:{energy:3,currentHp:45,maxHp:60}},
  headlessState:{status:'rejected',diagnosticKind,detail,gameVersion:'v0.115.0',replayEvents:18,
    recommendation:null,alternatives:[],...overrides}
})
const choiceDetail = 'Advice paused. Retrying replay event 17 (type=4, choiceId=0, choiceType=null): playerChoiceResult.type'
const retryDiagnostic = replayDiagnostic('replay-retrying',choiceDetail)
assert.match(retryDiagnostic, /<summary>Retrying replay read<\/summary>/)
assert.ok(retryDiagnostic.includes(choiceDetail))
assert.match(retryDiagnostic, /Game v0\.115\.0 · 18 replay events/)
assert.match(retryDiagnostic, /role="status"/)
assert.match(replayDiagnostic('replay-retrying',choiceDetail,{replayEvents:1}), /1 replay event<\//)
assert.match(replayDiagnostic('replay-retrying',choiceDetail,{gameVersion:'path/not-version',replayEvents:-1}), /Replay event count unavailable/)
assert.doesNotMatch(replayDiagnostic('replay-retrying',choiceDetail,{gameVersion:'path/not-version',replayEvents:-1}), /path\/not-version/)
assert.doesNotMatch(retryDiagnostic,/Replay mismatch|Repair SpireNet/)
assert.match(replayDiagnostic('state-mismatch','hand[0].current_cost: expected 0, host 2'), /Replay mismatch/)
assert.match(replayDiagnostic('host-repair','Repair SpireNet to verify the observed Fool arrow slots'), /<summary>Repair SpireNet<\/summary>/)
const hook = 'Advice paused. Retrying replay event 2 (type=2): incomplete HookAction'
assert.ok(replayDiagnostic('replay-retrying',hook).includes(hook))
const unknownDiagnostic = replayDiagnostic(undefined,'Incomplete branch observation',{gameVersion:'unknown',replayEvents:0})
assert.match(unknownDiagnostic, /<summary>Advice paused<\/summary>/)
assert.match(unknownDiagnostic,/0 replay events/)
assert.doesNotMatch(unknownDiagnostic,/Game unknown|Replay mismatch|Repair SpireNet/)
assert.match(replayDiagnostic(undefined,'No compatible checkpoint',{status:'unavailable'}), /<summary>Engine unavailable<\/summary>/)
assert.doesNotMatch(replayDiagnostic(undefined,'No compatible checkpoint',{status:'unavailable'}), /NOT INSTALLED/)
const action = (depth, end = false) => ({index:0, fingerprint:'action-'+depth, verb:end?'EndTurn':'PlayCard'})
const frame = depth => ({ok:true, status:'decision', live_state_match:true, branch_depth:depth,
  trailing_obs:'fixture', policy_history:Array.from({length:depth},()=>({action:0})),
  decision_snapshot:{state_signature:'state-'+depth, action_count:1, actions:[action(depth)],
    state:{round_number:1,current_side:'Player',player:{energy:3}}}})
const step = a => ({kind:a.verb==='EndTurn'?'end-turn':'play-card',label:a.verb,verb:a.verb,sourceIndex:0})
const base = {label:'PlayCard',verb:'PlayCard',cardId:null,targetId:null,score:.6,probability:.6,sequence:[]}
const multiplayerHtml = renderAdvisor({
  characterId:'SILENT',enemiesState:{enemies:[],player:{energy:3,currentHp:40,maxHp:60}},
  headlessState:{recommendation:null,alternatives:[],
    ...mod.exports.multiplayerAdvisorUpdate({nGame:{playerCount:2}})}
})
assert.match(multiplayerHtml, /<summary>Multiplayer unsupported<\/summary>/)
assert.match(multiplayerHtml, /The live run reports 2 players/)
assert.doesNotMatch(multiplayerHtml, /Waiting for a single-player save|recommended action sequence|Repair SpireNet/)
async function fairyPreview({before=['FAIRY_IN_A_BOTTLE'], after=[null], matched=true, status='decision', verb='PlayCard', hp=6, round=1, side='Player', depth=1}={}) {
  const root = frame(0)
  const first = {...action(0),verb}
  root.decision_snapshot.actions = [first]
  root.decision_snapshot.state.potions = before
  let result
  await planTurn({},root,first,step,async()=>{
    const next = frame(1)
    next.status = status
    next.live_state_match = matched
    next.decision_snapshot.actions = [action(1,true)]
    next.decision_snapshot.state.player.current_hp = hp
    next.decision_snapshot.state.round_number = round
    next.decision_snapshot.state.current_side = side
    next.branch_depth = depth
    next.decision_snapshot.state.potions = after
    return next
  },async()=>{throw Error('unexpected inference')},()=>true,
  (sequence,note,complete)=>{result=withTurnPreview(base,sequence,note,complete)})
  return render({recommendation:result,alternatives:[]})
}
assert.match(await fairyPreview(), /Fairy in a Bottle consumed/)
assert.match(await fairyPreview({verb:'UsePotion',before:['FIRE_POTION','FAIRY_IN_A_BOTTLE'],after:[null,null]}), /Fairy in a Bottle consumed/)
assert.match(await fairyPreview({before:['FAIRY_IN_A_BOTTLE','FAIRY_IN_A_BOTTLE'],after:[null,'FAIRY_IN_A_BOTTLE']}), /Fairy in a Bottle consumed/)
for (const options of [{after:['FAIRY_IN_A_BOTTLE']},{after:[]},{after:['BLOCK_POTION']},
  {after:null},{matched:false},{status:'wiped'},{status:'won'},{verb:'DiscardPotion'},{verb:'EndTurn'},
  {before:['FAIRY_IN_A_BOTTLE',null],after:[null,'FAIRY_IN_A_BOTTLE']},
  {before:['FAIRY_IN_A_BOTTLE',null],after:[null,{}]},
  {hp:0},{hp:null},{hp:'6'},{round:2},{side:'Enemy'},{depth:0}]) {
  assert.doesNotMatch(await fairyPreview(options), /Fairy in a Bottle consumed/)
}
const brewChoice = (verb,index,id) => ({verb,index,card_id:id,decision_kind:'CardSelect',
  selection_kind:'HandDiscard',fingerprint:verb+'-'+index})
const brewPickTwo = [brewChoice('SelectCard',2,'DEFEND'),brewChoice('SelectCard',0,'STRIKE'),brewChoice('ConfirmSelection',3,null)]
async function brewPreview(choices) {
  const calls=[]
  let preview
  const decision = depth => {
    const out=frame(depth)
    const chosen=choices[depth] ?? action(depth,true)
    out.decision_snapshot.actions=[chosen]
    out.policy_history=choices.slice(0,depth).map(a=>({action:a.index}))
    return out
  }
  await planTurn({},decision(0),choices[0],a=>({
    verb:a.verb,kind:a.verb==='SelectCard'?'discard-card':a.verb==='Skip'?'skip-selection':'other',
    label:a.card_id ?? a.verb.toLowerCase(),cardId:a.card_id
  }),async request=>{
    calls.push(Array.from(request.branch_action_fingerprints))
    return decision(request.branch_actions.length)
  },async result=>({n_actions:1,actions:[{row:result.decision_snapshot.actions[0].index,prob:1}]}),
  ()=>true,(sequence,note,complete)=>{preview=withTurnPreview(base,sequence,note,complete)})
  assert.deepEqual(calls,choices.map((_,i)=>choices.slice(0,i+1).map(a=>a.fingerprint)))
  assert.deepEqual(Array.from(preview.sequence.slice(0,choices.length),a=>a.verb),choices.map(a=>a.verb))
  return render({recommendation:preview,alternatives:[]})
}
assert.match(await brewPreview(brewPickTwo), /Confirm selection/)
assert.match(await brewPreview([brewChoice('Skip',4,null)]), /Choose no cards/)
// Opening-only recommendations use the same production step constructor.
const fakeSelectionStep = a => ({...step(a),kind:a.verb==='Skip'?'skip-selection':'other',label:'Original label'})
for (const [verb,kind,label] of [['ConfirmSelection','confirm-selection','Confirm selection'],['Skip','skip-selection','Choose no cards']]) {
  const actual = policyStepAtSnapshot(brewChoice(verb,3,null),frame(0).decision_snapshot,fakeSelectionStep)
  assert.equal(actual.kind,kind)
  assert.equal(actual.label,label)
  assert.equal(actual.verb,verb)
  const unrelated = policyStepAtSnapshot({...brewChoice(verb,3,null),decision_kind:'Other'},frame(0).decision_snapshot,fakeSelectionStep)
  assert.equal(unrelated.label,'Original label','Unrelated decision kinds retain original action labels')
}
const cancel = policyStepAtSnapshot(brewChoice('Cancel',3,null),frame(0).decision_snapshot,a=>({...step(a),kind:'cancel-selection',label:'Cancel selection'}))
assert.equal(cancel.label,'Cancel selection')
const rocket = {verb:'PlayCard',card_id:'ROCKET_PUNCH',card_upgrade:0,card_cost:2,card_costs_x:false,source_kind:'Card',source_id:'ROCKET_PUNCH',target_id:1}
const distinctCopies = [
  {...rocket,index:0,source_index:8,card_resolved_cost:0},
  {...rocket,index:1,source_index:9,card_resolved_cost:0},
  {...rocket,index:2,source_index:10,card_resolved_cost:2}
].map(copy => ({...copy,card_modifiers:{enchantment:null,affliction:null}}))
function openingRows(actions) {
  return Array.from(distinctOpenings({
    n_actions:actions.length,actions:actions.map(({index},i)=>({row:index,prob:1-i/10,banned:false}))
  },{action_count:actions.length,actions}), row=>row.action.index)
}
assert.deepEqual(openingRows(distinctCopies),[0,2],'a discounted copy and a full-cost copy are distinct')
const potion = {verb:'UsePotion',source_kind:'PotionSlot',source_id:'BLOCK_POTION',potion_id:'BLOCK_POTION'}
const distinctSlots = [{...potion,index:0,source_index:0},{...potion,index:1,source_index:2}]
assert.deepEqual(openingRows(distinctSlots),[0,1],'identical potion models in different inventory slots remain actionable')
const previewStep = a => policyStepAtSnapshot(a,frame(0).decision_snapshot,a => ({
  kind:a.verb==='UsePotion'?'use-potion':'play-card',label:a.source_id,verb:a.verb,sourceIndex:a.source_index
}))
const renderOpening = a => render({recommendation:{...base,sequence:[previewStep(a)]},alternatives:[]})
const selectDefend = {verb:'SelectCard',decision_kind:'CardSelect',selection_kind:'HandDiscard',
  selection_pile:'Hand',source_kind:'Card',card_id:'DEFEND_SILENT',source_id:'DEFEND_SILENT',card_upgrade:0,
  card_cost:1,card_modifiers:{enchantment:null,affliction:null}}
const selectionRows = [
  {...selectDefend,index:0,source_index:1,fingerprint:'select-defend-a'},
  {...selectDefend,index:1,source_index:4,fingerprint:'select-defend-b'}
]
assert.deepEqual(openingRows(selectionRows),[0,1],'host-exposed same-model selection rows are distinct')
for (const [selection_kind,selection_pile] of [['HandDiscard','Hand'],['Hand','Hand'],['CombatPile','Draw'],['CombatPile','Discard'],['CombatPile','Exhaust'],['ChooseACard',null]]) {
  const options=selectionRows.map(row=>({...row,selection_kind,selection_pile}))
  assert.deepEqual(openingRows(options),[0,1])
  const root=frame(0)
  root.decision_snapshot.actions=options
  root.decision_snapshot.action_count=options.length
  let line
  await planTurn({},root,options[1],a=>({...step(a),kind:'select-card',cardId:a.card_id,selectionKind:a.selection_kind,selectionPile:a.selection_pile}),async req=>{
    assert.equal(req.branch_actions[0],1,'selected legal row remains intact')
    assert.equal(req.branch_action_fingerprints[0],'select-defend-b')
    const child=frame(1)
    child.policy_history[0].action=1
    child.decision_snapshot.actions=[action(1,true)]
    return child
  },async()=>{throw Error('unexpected inference')},()=>true,
  (sequence,note,complete)=>{line=withTurnPreview(base,sequence,note,complete)})
  const selectionHtml=render({recommendation:line,alternatives:[]})
  assert.match(selectionHtml,/Multiple matching options · check in game/)
  assert.match(selectionHtml,/aria-label="[^"]*multiple matching options, check in game/)
  assert.doesNotMatch(selectionHtml,/Hand slot|Hand card 5|Option 5/)
}
// Distinct legal generated rows share no screen position. A visible upgrade
// distinction or a genuinely unique option does not require the warning.
const selectionView = (option, actions) => {
  const snapshot = {...frame(0).decision_snapshot,actions,action_count:actions.length}
  const chosen = policyStepAtSnapshot(option,snapshot,a=>({...step(a),kind:'select-card',cardId:a.card_id,cardUpgrade:a.card_upgrade}))
  return render({recommendation:{...base,sequence:[chosen]},alternatives:[]})
}
assert.doesNotMatch(selectionView(selectionRows[0],[selectionRows[0]]),/Multiple matching options/)
assert.doesNotMatch(selectionView(selectionRows[0],[selectionRows[0],{...selectionRows[1],card_upgrade:1}]),/Multiple matching options/)
assert.deepEqual(openingRows([...selectionRows,{...selectionRows[0],index:2,source_index:5},{...selectionRows[1],index:3,source_index:6}]),[0,1,2], 'existing alternative cap remains')
const tainted = {...distinctCopies[0],index:1,source_index:9,
  card_modifiers:{enchantment:null,affliction:{id:'TAINTED',amount:2}}}
const plain = {...distinctCopies[0],card_modifiers:{enchantment:null,affliction:null}}
assert.deepEqual(openingRows([plain,tainted]),[0,1],'Tainted and plain equal-cost copies must remain distinct')
assert.match(renderOpening(tainted), /Tainted ×2/)
const enchantments = [0,1].map((status,index)=>({...plain,index,card_modifiers:{
  enchantment:{id:'CORRUPTED',amount:0,status},affliction:null
}}))
assert.deepEqual(openingRows(enchantments),[0,1],'enchantment lifecycle differs')
assert.match(renderOpening(enchantments[1]), /Corrupted ×0 · Disabled/)
const stacked = {...tainted,index:2,card_modifiers:{enchantment:null,affliction:{id:'TAINTED',amount:6}}}
assert.deepEqual(openingRows([plain,tainted,stacked]),[0,1,2],'affliction amount differs')
assert.match(renderOpening(stacked), /Tainted ×6/)
assert.match(renderOpening({...tainted,card_modifiers:{enchantment:null,affliction:{id:'TAINTED',amount:0}}}), /Tainted ×0/)
assert.doesNotMatch(renderOpening(plain), /Modifiers unknown/)
const otherEnchantment = {...enchantments[0],index:1,card_modifiers:{
  enchantment:{id:'SHARP',amount:0,status:0},affliction:null
}}
assert.deepEqual(openingRows([enchantments[0],otherEnchantment]),[0,1],'different enchantment IDs remain separate')
assert.deepEqual(openingRows([{...tainted,index:0},{...tainted,index:1}]),[0],'identical observed modifiers group')
for (const card_modifiers of [
  undefined,null,[],{affliction:null},{enchantment:null},
  ...['2',0.5,Infinity,2147483648].map(amount=>({enchantment:null,affliction:{id:'TAINTED',amount}})),
  ...[undefined,null,'0',2].map(status=>({enchantment:{id:'CORRUPTED',amount:0,status},affliction:null})),
  {enchantment:null,affliction:{id:'',amount:0}}
]) {
  assert.match(renderOpening({...plain,card_modifiers}), /Modifiers unknown/)
  assert.deepEqual(openingRows([{...plain,card_modifiers},{...tainted,card_modifiers}]),[0,1])
}
assert.match(renderOpening(distinctCopies[0]), /Cost 0 E/)
assert.match(renderOpening(distinctCopies[2]), /Cost 2 E/)
assert.match(renderOpening({...rocket,card_costs_x:true}), /Cost X/)
assert.match(renderOpening(rocket), /Current cost unknown/)
for (const value of [-1, 0.5, '0', null, undefined]) {
  assert.match(renderOpening({...rocket,card_resolved_cost:value}), /Current cost unknown/)
}
assert.match(renderOpening({...rocket,card_costs_x:null,card_resolved_cost:0}), /Current cost unknown/)
assert.doesNotMatch(renderOpening(distinctCopies[0]), /Hand slot|Hand card 9|Potion slot/, 'contextual source index is not a visual ordinal')
assert.match(renderOpening(distinctSlots[0]), /Potion slot 1/)
assert.match(renderOpening(distinctSlots[1]), /Potion slot 3/)
assert.match(renderOpening({...potion,source_kind:'Card',source_index:2}), /Potion slot unknown/)
for (const source_index of [-1, 0.5, null, '2']) {
  assert.match(renderOpening({...potion,source_index}), /Potion slot unknown/)
}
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
// Actual host decision snapshots supply the before/after star balance; a
// legal but unsimulated action must not acquire an inferred after balance.
const starStep = (a, energyBefore) => ({...step(a), energyBefore, energyAfter:null})
async function starFixture(values, {terminal=false,staleAt=0,unverifiedAt=0,newTurnAt=0}={}) {
  const snapshot = depth => {
    const next=frame(depth)
    next.decision_snapshot.state.player = {energy:3-depth,stars:values[depth]}
    if(depth===values.length-1) next.decision_snapshot.actions=[action(depth,true)]
    return next
  }
  let result, current=true
  await planTurn({},snapshot(0),action(0),starStep,async req=>{
    const depth=req.branch_actions.length
    const next=snapshot(depth)
    if(terminal) {next.status='turn_finished'; delete next.decision_snapshot}
    if(staleAt===depth) current=false
    if(unverifiedAt===depth) next.live_state_match=false
    if(newTurnAt===depth) next.decision_snapshot.state.round_number++
    return next
  },async()=>({n_actions:1,actions:[{row:0,prob:1,banned:false}]}),()=>current,
  (sequence,note,complete)=>{result=withTurnPreview(base,sequence,note,complete)})
  return result
}
const starPlan=await starFixture([0,3,1,1])
const foul = {...action(0),verb:'UsePotion',potion_id:'FOUL_POTION',fingerprint:'slot-0-foul-no-target'}
async function foulFixture(status, {matched=true, ok=true, hp=8, rootHp=20, inferFails=false}={}) {
  const root = frame(0)
  root.decision_snapshot.actions = [foul]
  root.decision_snapshot.state.player.current_hp = rootHp
  let result
  await planTurn({},root,foul,() => ({kind:'use-potion',label:'Foul Potion',verb:'UsePotion',potionId:'FOUL_POTION'}),
    async request => {
      assert.equal(request.branch_action_fingerprints[0], foul.fingerprint)
      const next = frame(1)
      next.live_state_match = matched
      next.ok = ok
      next.status = status
      next.hp_after = hp
      next.decision_snapshot.state.player.current_hp = hp
      next.decision_snapshot.actions = [action(1,!inferFails)]
      if (status !== 'decision') delete next.decision_snapshot
      return next
    },async()=>{throw Error(inferFails ? 'fixture inference unavailable' : 'unexpected policy call')},()=>true,
    (sequence,note,complete)=>{result=withTurnPreview(base,sequence,note,complete)})
  return result
}
const damaged = await foulFixture('decision')
const renderFoul = recommendation => render({recommendation,alternatives:[]})
assert.match(renderFoul(damaged), /HP 20 → 8/)
const defeated = await foulFixture('wiped',{hp:0,rootHp:10})
const defeatedHtml = renderFoul(defeated)
assert.match(defeatedHtml, /Projected defeat · do not follow this line/)
assert.match(defeatedHtml, /AVOID THIS LINE/)
assert.doesNotMatch(defeatedHtml, />NOW</, 'a verified losing line is not a NOW instruction')
const fatalAlternative = render({recommendation:damaged,alternatives:[defeated]})
assert.match(fatalAlternative, /Projected defeat · do not follow this line/)
assert.match(fatalAlternative, />AVOID</)
assert.match(renderFoul(await foulFixture('won')), /HP 20 → 8/)
const knownPartial = await foulFixture('decision', {inferFails:true})
assert.match(knownPartial.preview.note, /Partial plan/)
assert.match(renderFoul(knownPartial), /HP 20 → 8/, 'a failed next policy cannot erase verified immediate HP')
for (const unknown of [await foulFixture('decision',{matched:false}), await foulFixture('turn_finished'),
  await foulFixture('wiped',{ok:false,hp:0}), await foulFixture('decision',{hp:null})]) {
  assert.match(renderFoul(unknown), /Can harm you · HP outcome unknown/)
  assert.equal(unknown.sequence[0].potionHp, undefined)
}
assert.equal(JSON.stringify(starPlan.sequence.map(s=>[s.starsBefore,s.starsAfter])),JSON.stringify([[0,3],[3,1],[1,1],[1,null]]))
assert.equal(JSON.stringify(starPlan.sequence.map(s=>[s.energyBefore,s.energyAfter])),JSON.stringify([[3,2],[2,1],[1,0],[0,null]]))
const opening=policyStepAtSnapshot(action(0),{...frame(0).decision_snapshot,state:{player:{energy:0,stars:0}}},starStep)
assert.equal(opening.starsBefore,0)
assert.equal(opening.starsAfter,null,'opening-only action must not invent an after balance')
for (const options of [{terminal:true},{staleAt:1},{unverifiedAt:1},{newTurnAt:1}]) {
  const incomplete=await starFixture([0,3],options)
  assert.equal(incomplete.sequence.length,1)
  assert.equal(incomplete.sequence[0].starsBefore,0)
  assert.equal(incomplete.sequence[0].starsAfter,null,'unsettled/terminal action has no simulated star balance')
}
const unreadable=await starFixture([0,undefined,2,2])
assert.equal(JSON.stringify(unreadable.sequence.map(s=>[s.starsBefore,s.starsAfter])),JSON.stringify([[0,null],[null,2],[2,2],[2,null]]))
for (const malformed of [-1,1.5,NaN,Infinity,'2',null,undefined]) {
  assert.equal(policyStepAtSnapshot(action(0),{...frame(0).decision_snapshot,state:{player:{energy:3,stars:malformed}}},starStep).starsBefore,null)
}
const htmlStars=render({recommendation:starPlan,alternatives:[starPlan],currentStars:0})
for(const text of ['engine stars: 0 to 3','engine stars: 3 to 1','engine stars: 1 to 1','★ 0 → 3','★ 3 → 1','3 → 2 E']) assert.ok(htmlStars.includes(text),text)
assert.equal(htmlStars.split('engine stars: 0 to 3').length-1,2,'primary and alternate each show a verified star delta')
const mismatchedAlt={...starPlan,sequence:[{...starPlan.sequence[0],starsBefore:5},...starPlan.sequence.slice(1)]}
assert.equal(render({recommendation:starPlan,alternatives:[mismatchedAlt],currentStars:0}).split('engine stars: 0 to 3').length-1,1,'each preview must agree with the live root independently')
assert.ok(!render({recommendation:starPlan,alternatives:[],currentStars:5}).includes('Engine-observed star balance'),'stale root balance must hide star previews')
assert.ok(!render({recommendation:starPlan,alternatives:[]}).includes('Engine-observed star balance'),'missing live balance must hide star previews')
assert.ok(!render({recommendation:{...starPlan,sequence:[{...starPlan.sequence.at(-1),starsAfter:2}]},alternatives:[],currentStars:1}).includes('Engine-observed star balance'),'never claim an End Turn star outcome')
assert.ok(!render({recommendation:unreadable,alternatives:[],currentStars:0}).includes('engine stars: 0 to'))
assert.ok(!render({recommendation:unreadable,alternatives:[],currentStars:0}).includes('engine stars: 0 to 2'),'do not fill missing intermediate balance')

const advisorFixture=(characterId,stars,overrides={})=>renderAdvisor({
  characterId, enemiesState:{enemies:[],player:{energy:3,currentHp:45,maxHp:60,stars}},
  headlessState:{recommendation:starPlan,alternatives:[],status:'recommended',liveStateMatch:true,
    policyCharacter:'REGENT',replayEvents:1,comparedFields:10,...overrides}
})
const regent=advisorFixture('REGENT',0)
assert.match(regent,/STARS<\/span><strong>0<\/strong>/)
assert.ok(regent.includes('★ 0 → 3'),'production CombatAdvisor shows verified Regent delta')
assert.ok(regent.includes('ENERGY'))
assert.ok(advisorFixture('the_regent',0).includes('★ 0 → 3'),'known class alias')
for (const missing of [undefined,null,NaN,-1,1.5,'0']) {
  const html=advisorFixture('REGENT',missing)
  assert.match(html,/STARS<\/span><strong>—<\/strong>/)
  assert.ok(!html.includes('Engine-observed star balance'),'unavailable live count must not display old preview')
}
for (const other of ['IRONCLAD','DEFECT','SILENT','NECROBINDER','FOOL',null,'regent-like']) {
  const html=advisorFixture(other,0)
  assert.ok(!html.includes('Live star balance'))
  assert.ok(!html.includes('Engine-observed star balance'))
  assert.ok(html.includes('3 → 2 E'),'non-Regent energy remains visible')
}
for (const stale of [{liveStateMatch:false},{status:'rejected'},{policyCharacter:'SILENT'}]) {
  assert.ok(!advisorFixture('REGENT',0,stale).includes('Engine-observed star balance'))
}
assert.ok(!advisorFixture('REGENT',2).includes('Engine-observed star balance'),'revised live balance must suppress older preview')
assert.ok(!advisorFixture('REGENT',0,{recommendation:{...base,sequence:[opening]}}).includes('Engine-observed star balance'),'opening preview is unsimulated')

const main=await readFile('src/main/index.ts','utf8')
assert.ok(main.includes('policyStepAtSnapshot(rankedAction.action, snapshot, policyStep)'))
assert.ok(main.includes('policyStepAtSnapshot(forced, snapshot, policyStep)'))
const overlay=await readFile('src/renderer/src/overlays/sts2/Sts2Overlay.tsx','utf8')
assert.ok(overlay.includes('characterId={nGameState?.localPlayer?.characterId ?? null}'))
assert.ok(main.includes('primary = withTurnPreview(recommendation, sequence, turnNote, searchComplete)'))
assert.ok(main.includes('alternatives[line - 1] = withTurnPreview(alternatives[line - 1]!, sequence, turnNote, searchComplete)'))
console.log('Production turn planner → preview payload → renderer: primary/alternative horizons, unsimulated End Turn, failures, stale updates and deterministic call bounds passed.')

console.log('Regent stars: verified engine before/after, zero/missing, gain/spend, stale/unsimulated, live strip and other classes passed.')

// Defect queue observation is explicitly labeled until the native layout
// has live validation. An unavailable shape must not hide an otherwise
// usable recommendation or become a fake empty queue.
const defectAdvisor=(characterId,orbQueue)=>renderAdvisor({
  characterId, enemiesState:{enemies:[],player:{energy:3,currentHp:45,maxHp:75,stars:0,orbQueue}},
  headlessState:{recommendation:primary.result,alternatives:[],status:'recommended',liveStateMatch:true,
    policyCharacter:'DEFECT',replayEvents:1,comparedFields:10}
})
const unavailableOrb=defectAdvisor('DEFECT',{status:'unavailable',queue:null})
assert.ok(unavailableOrb.includes('Orb queue not independently observed · replay only'))
assert.ok(unavailableOrb.includes('ENERGY'))
assert.ok(defectAdvisor('DEFECT',undefined).includes('Orb queue not independently observed · replay only'))
assert.ok(defectAdvisor('DEFECT',{status:'incomplete',queue:null}).includes('Orb queue read incomplete · waiting for a stable snapshot'))
assert.ok(!defectAdvisor('DEFECT',{status:'observed',queue:{capacity:0,ids:[]}}).includes('Orb queue not independently observed'))
assert.ok(!defectAdvisor('IRONCLAD',{status:'unavailable',queue:null}).includes('Orb queue not independently observed'))
assert.ok(main.includes('classStateProofFailure(liveState.state, summary.decision_snapshot?.state)'))
assert.ok(main.includes('const verified = classProof && summary.ok === true'))
assert.ok(main.includes('liveStateMatch: summary.live_state_match === true && classProof'))
const classProofSource = await readFile('src/main/headless/ClassStateProof.ts','utf8')
assert.ok(classProofSource.includes("missing('the observed Defect orb queue')"))
console.log('Defect orb queue: explicit unavailable/partial UI, observed zero and non-Defect isolation passed.')

const coop=renderCoop({comparison:{localSeat:1,total:8,checked:2,pending:false,cards:[
 {cardId:'STRIKE',upgrade:0,handIndex:0,targetName:'BEETLE',targetSide:'enemy',enemyHpRemoved:6,enemyBlockRemoved:2,localHpDelta:0,localBlockDelta:0,localEnergyDelta:-1,teammateHpDelta:0,teammateBlockDelta:0,bestDamage:true,bestBlock:false},
 {cardId:'DEFEND',upgrade:1,handIndex:1,targetName:null,targetSide:null,enemyHpRemoved:0,enemyBlockRemoved:0,localHpDelta:0,localBlockDelta:5,localEnergyDelta:-1,teammateHpDelta:0,teammateBlockDelta:2,bestDamage:false,bestBlock:true}]}})
for(const piece of ['YOUR TURN','LOW LOAD','2/8 options checked','not a sequence','best among measured options only','Strike','Defend','6 HP dmg','+5 block','Allies block +2'])assert.ok(coop.includes(piece),piece)
assert.doesNotMatch(coop,/Recommended action sequence|Policy previews|Engine-observed star balance/)
console.log('Co-op visual tile layout: independent measured local options and explicit partial coverage.')
