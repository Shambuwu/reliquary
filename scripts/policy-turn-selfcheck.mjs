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
