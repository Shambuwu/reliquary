import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

async function moduleFrom(name) {
  const bundle = await build({ entryPoints: ['src/main/headless/' + name + '.ts'],
    write: false, bundle: true, platform: 'node', format: 'esm' })
  return import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
}

const { planTurn, rankActions } = await moduleFrom('PolicyTurn')
const { stopProcess } = await moduleFrom('stopProcess')
const actions = ['Charge', 'Draw', 'Strike', 'EndTurn'].map((name, index) => ({
  index: 0, verb: name === 'EndTurn' ? name : 'PlayCard', fingerprint: name + '|target' + index
}))
const frame = depth => ({
  ok: true, status: 'decision', branch_depth: depth, live_state_match: true,
  trailing_obs: 'frame', policy_history: actions.slice(0,depth).map(() => ({action: 0})),
  decision_snapshot: { state: { round_number: 1, current_side: 'Player', player: {energy: [0,2,1,0][depth]} },
    actions: [actions[depth]], action_count: 1, state_signature: String(depth) }
})
const prediction = { n_actions: 1, actions: [{row: 0, prob: 1, banned: false}] }
const step = (action, energyBefore) => ({name: action.fingerprint, energyBefore})
const results = []
const publish = (steps, note, complete) => results.push({steps, note, complete})
await planTurn({}, frame(0), actions[0], step, async req => {
  const depth = req.branch_actions.length
  assert.deepEqual(req.branch_action_fingerprints, actions.slice(0,depth).map(a => a.fingerprint))
  return frame(depth)
}, async () => prediction, () => true, publish)
assert.equal(results.at(-1).complete, true)
assert.deepEqual(results.at(-1).steps.map(s => s.energyAfter), [2,1,0,undefined])
assert.equal(results[0].steps.length, 1)
assert.throws(() => rankActions({...prediction, n_actions: 2}, frame(0).decision_snapshot))
for (const changed of ['stale','wrong-depth','new-turn','old-host','mismatch']) {
  let current = true
  results.length = 0
  await planTurn({}, changed === 'old-host' ? {...frame(0),branch_depth:undefined} : frame(0),
    actions[0], step, async () => {
      const result = frame(1)
      if (changed === 'stale') current = false
      if (changed === 'wrong-depth') result.branch_depth = 0
      if (changed === 'new-turn') result.decision_snapshot.state.round_number++
      if (changed === 'mismatch') result.live_state_match = false
      return result
    }, async () => prediction, () => current, publish)
  assert.equal(results.at(-1).steps.length, 1)
  assert.equal(results.at(-1).complete, changed === 'new-turn')
  if (changed === 'stale') assert.equal(results.length, 1)
  if (changed === 'old-host') assert.match(results[0].note, /repair/)
}
const launcher = process.platform === 'win32'
  ? "const worker = require('child_process').spawn(process.execPath, ['-e','setInterval(() => {}, 1000)']); console.log(worker.pid)"
  : "console.log(process.pid); setInterval(() => {}, 1000)"
const child = spawn(process.execPath, ['-e', launcher], {stdio:['ignore','pipe','ignore']})
await once(child,'spawn')
try {
  const [data] = await once(child.stdout, 'data')
  const pid = Number(data.toString().trim())
  assert.ok(pid > 0)
  await stopProcess(child, true)
  assert.throws(() => process.kill(pid, 0), {code: 'ESRCH'})
  assert.ok(child.exitCode !== null || child.signalCode !== null)
} finally { child.kill() }
console.log('Turn planning, stale branches, energy changes and worker shutdown passed.')

// Simulate accepting the first play from an alternate row. After the host
// re-verifies the root, the remaining simulated edge needs no inference.
const { TurnMemory, onlyEndTurn } = await moduleFrom('PolicyTurn')
const memory = new TurnMemory()
memory.begin('combat-1/round-1')
const verified = depth => ({
  ...frame(depth), decision_hash: 'obs' + depth,
  policy_history: actions.slice(0,depth).map((_,i) => ({step_id:i, action:0, obs_hash:'obs'+i}))
})
const root = verified(0)
memory.remember(memory.key(root), root.decision_snapshot, prediction)
const calls = { host: 0, model: 0 }
const runLine = async (depth, line) => {
  const start = {...verified(depth),branch_depth:0}
  await planTurn({}, start, actions[depth], step, async req => {
    calls.host++
    const n = req.branch_actions.length
    return {...verified(depth+n),branch_depth:n}
  }, async () => { calls.model++; return prediction }, () => true, publish, memory, line)
}
await runLine(0,1)
assert.deepEqual(calls,{host:2,model:2})
assert.equal(memory.origin(memory.key(verified(1))),1)
await runLine(1,0)
assert.deepEqual(calls,{host:3,model:2})
assert.equal(results.at(-1).steps[0].name, actions[1].fingerprint)
assert.equal(results.at(-1).steps.length,3)
await runLine(2,0)
assert.deepEqual(calls,{host:3,model:2})
assert.equal(onlyEndTurn(frame(3).decision_snapshot).verb,'EndTurn')
assert.equal(onlyEndTurn(frame(0).decision_snapshot),undefined)
assert.equal(onlyEndTurn({...frame(3).decision_snapshot,action_count:2}),undefined)
const beforeAlt = {...calls}
await planTurn({},root,{...actions[0],fingerprint:'new-target'},step,
  async () => { calls.host++; return frame(1) },
  async () => { calls.model++; return prediction }, () => true, publish,memory,1,true)
assert.deepEqual(calls,beforeAlt)
assert.equal(results.at(-1).steps.length,1)
const wrongTarget = verified(1)
wrongTarget.policy_history[0].action = 7
assert.equal(memory.get(memory.key(wrongTarget)),undefined)
const changedDraw = verified(1)
changedDraw.decision_snapshot.state_signature = 'different-hand'
assert.equal(memory.get(memory.key(changedDraw)),undefined)
memory.begin('combat-1/round-2')
assert.equal(memory.get(memory.key(verified(1))),undefined)

// Exercise the actual recurrent protocol with a fake transport.
const { SpireAdvisorRuntime } = await moduleFrom('SpireAdvisorRuntime')
const runtime = new SpireAdvisorRuntime('','','')
runtime.ensureStarted = async () => ({reset_flags: 1})
const messages = []
runtime.exchange = async header => { messages.push(header); return {ok:true,...prediction} }
for (const depth of [0,1,2]) {
  const history = verified(depth).policy_history.map(row => ({...row,frame:'AQ=='}))
  await runtime.inferReplay('test',history,'AQ==','obs'+depth)
}
assert.deepEqual(messages.map(x=>x.op), ['reset','infer','infer','infer'])
assert.equal(messages.at(-1).prev_step_id,1)
await runtime.inferReplay('test',[{obs_hash:'obs0', action:1, step_id:0, frame:'AQ=='}],'AQ==','alt')
await runtime.endReplay('test')
assert.deepEqual(messages.slice(4).map(x=>x.op),['reset','infer','infer','reset'])
console.log('Alternate promotion, continuation reuse and recurrent prefix checks passed.')

const { HandSettlement, PendingFailure } = await moduleFrom('HandSettlement')
const draws = new HandSettlement()
const observe = (now, ids, draw, round = 1) => draws.observe({
  enemies: {isCombatInProgress:true, currentSide:1, roundNumber:round},
  pile: {hand:ids.map(id=>({id})),handCount:ids.length,drawCount:draw}
}, 'combat', now)
assert.equal(observe(0,[],5),true)
assert.equal(observe(250,['A'],4),true)
assert.equal(observe(750,['A'],4),true)
assert.equal(observe(1000,['A','A'],3),true)
assert.equal(observe(1500,['A','A'],3),true)
assert.equal(observe(1750,['A','A'],3),false)
assert.equal(observe(2000,['A'],3),false)
assert.equal(observe(2250,['B'],2),true)
assert.equal(observe(3250,['B'],2),false)
assert.equal(observe(3500,['B'],2,2),true)
const failures = new PendingFailure()
failures.hold('partial','mismatch',0)
assert.equal(failures.poll('partial',500),'waiting')
assert.equal(failures.poll('new-hand',750),undefined)
assert.equal(failures.poll('partial',1000),undefined)
failures.hold('stable','real mismatch',1250)
assert.equal(failures.poll('stable',2000),'real mismatch')
assert.equal(failures.poll('stable',2250),undefined)
console.log('Draw settlement and transient error checks passed.')
