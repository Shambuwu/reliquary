/**
 * Exercise the real PostHog SDK with the production consent/transport gate.
 * Electron is stubbed to a scratch profile; no real user data or network.
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { gunzipSync } from 'node:zlib'
import { build } from 'esbuild'

const temp = await mkdtemp(join(tmpdir(), 'reliquary-telemetry-test-'))
const require = createRequire(import.meta.url)
const originalFetch = globalThis.fetch
const prior = { ...process.env }
const events = []
let requestCount = 0
let holdResponse = false
let aborted = false
let inFlightStarted
const mockFetch = async (url, opts) => {
  assert.match(String(url), /^https:\/\/telemetry-test\.invalid\//)
  requestCount++
  let body = typeof opts.body === 'string' ? Buffer.from(opts.body) : Buffer.from(await opts.body.arrayBuffer())
  if (opts.headers['Content-Encoding'] === 'gzip') body = gunzipSync(body)
  events.push(...JSON.parse(body).batch)
  if (holdResponse) {
    inFlightStarted?.()
    return new Promise((_resolve, reject) => {
      const cancel = () => { aborted = true; reject(opts.signal.reason) }
      if (opts.signal.aborted) cancel()
      else opts.signal.addEventListener('abort', cancel, { once: true })
    })
  }
  return new Response('{}', { status: 200 })
}
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms))

try {
  // The actual SDK itself is external to the test bundle (not a stub).
  globalThis.fetch = mockFetch
  process.env.POSTHOG_KEY = 'phc_test_only'
  process.env.POSTHOG_HOST = 'https://telemetry-test.invalid'
  delete process.env.SPECTRA_TELEMETRY

  const result = await build({
    stdin: {
      contents: "export { TelemetryClient, scrub, telemetry } from './src/main/telemetry/Telemetry.ts'; export { recordLocalDiagnostic, logHistory, setLogSink } from './src/main/logBus.ts'; export { SettingsStore } from './src/main/settings/SettingsStore.ts'",
      resolveDir: process.cwd(), loader: 'ts'
    },
    tsconfig: 'tsconfig.node.json',
    bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node20',
    external: ['posthog-node'], logLevel: 'warning',
    plugins: [{
      name: 'electron-scratch-profile', setup(b) {
        b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: `export const app = { getPath: () => ${JSON.stringify(temp)}, getLocale: () => 'en-US', isPackaged: false }`,
          loader: 'js'
        }))
      }
    }]
  })
  const mod = { exports: {} }
  runInNewContext(result.outputFiles[0].text, {
    module: mod, exports: mod.exports, require, console, process,
    AbortController, AbortSignal, fetch: mockFetch
  })
  const { TelemetryClient, SettingsStore, scrub, telemetry, recordLocalDiagnostic, logHistory, setLogSink } = mod.exports

  // Map-probe diagnostics are delivered to the local Logs ring, never to the
  // console/telemetry path. Test the actual production function with a spy.
  const calls = []
  const methods = ['noteLog', 'issue', 'crumb', 'capture']
  const originals = Object.fromEntries(methods.map(name => [name, telemetry[name]]))
  for (const name of methods) telemetry[name] = (...args) => { calls.push([name,...args]) }
  let delivered = null
  setLogSink(line => { delivered = line })
  recordLocalDiagnostic('[map-probe] synthetic-private-map')
  assert.equal(delivered.text, '[map-probe] synthetic-private-map')
  assert.equal(logHistory().at(-1).text, delivered.text)
  assert.equal(calls.length, 0, 'local map probe must never enter telemetry')
  assert.equal(requestCount, 0)
  setLogSink(null)
  for (const name of methods) telemetry[name] = originals[name]
  console.log('Local-only map diagnostic bypasses telemetry and reaches Logs ring.')

  // Guard the real application's wiring as well as the tested reporter.
  const source = await readFile(new URL('../src/main/index.ts', import.meta.url), 'utf8')
  const startup = source.slice(source.indexOf('app.whenReady().then(async () =>'))
  assert.ok(startup.indexOf('settingsStore = new SettingsStore()') >= 0)
  assert.ok(startup.indexOf('settingsStore = new SettingsStore()') < startup.indexOf('telemetry.init(!settingsStore.get().enableTelemetry)'))
  const settingHandler = source.slice(source.indexOf('on(IPC.SetSettings,'), source.indexOf('on(IPC.UpdateAction,'))
  const ordered = ['telemetry.setOptOut(true)', 'settingsStore.patch(patch)', 'telemetry.setOptOut(!next.enableTelemetry)', "telemetry.capture('settings_changed'"]
    .map(text => settingHandler.indexOf(text))
  assert.ok(ordered.every((pos, i) => pos >= 0 && (i === 0 || pos > ordered[i - 1])))

  await writeFile(join(temp, 'settings.json'), JSON.stringify({ enableTelemetry: false }))
  const disabled = new TelemetryClient()
  disabled.init(!new SettingsStore().get().enableTelemetry)
  disabled.capture('startup-while-disabled')
  disabled.issue('disabled-issue', 'error', { marker: 'paused-secret' })
  disabled.noteLog('info', 'paused-private-log')
  await disabled.shutdown()
  assert.equal(requestCount, 0)
  assert.equal(disabled.isEnabled(), false)
  assert.equal(disabled.status().eventsQueued, 0)
  await assert.rejects(readFile(join(temp, 'telemetry-id.json')), { code: 'ENOENT' })

  disabled.setOptOut(false)
  disabled.issue('fresh-issue', 'error', { marker: 'fresh' })
  await disabled.shutdown()
  assert.ok(requestCount > 0)
  assert.ok(events.some(e => e.properties.issue_key === 'fresh-issue'))
  assert.ok(!JSON.stringify(events).includes('paused-secret'))
  assert.ok(!JSON.stringify(events).includes('paused-private-log'))
  assert.ok(!events.some(e => e.event === 'startup-while-disabled'))

  // A pre-toggle SDK batch is buffered (flushAt: 5 / interval: 5s).
  // Immediately revoke, re-enable, and flush the *new* reporter. The old
  // launch event and queued markers must never reach the network spy.
  const buffered = new TelemetryClient()
  buffered.init(false)
  buffered.capture('old-buffered-marker')
  buffered.noteLog('info', 'old-buffered-log')
  // capture() schedules SDK preparation on its promise queue; let it enqueue
  // before revocation, well below flushInterval and below flushAt.
  const before = requestCount
  await wait(50)
  assert.equal(requestCount, before)
  buffered.setOptOut(true)
  buffered.capture('after-disable-marker')
  buffered.noteLog('info', 'after-disable-log')
  await buffered.shutdown()
  assert.equal(requestCount, before)
  buffered.setOptOut(false)
  buffered.issue('new-buffered-marker', 'error')
  await buffered.shutdown()
  assert.ok(events.some(e => e.properties.issue_key === 'new-buffered-marker'))
  assert.ok(!events.some(e => ['app_installed_or_launched', 'old-buffered-marker', 'after-disable-marker'].includes(e.event)))
  assert.ok(!JSON.stringify(events).includes('old-buffered-log'))
  assert.ok(!JSON.stringify(events).includes('after-disable-log'))

  // A request already handed to fetch cannot be recalled remotely, but our
  // gate combines its AbortSignal with the SDK's signal and cancels locally.
  const live = new TelemetryClient()
  live.init(false)
  holdResponse = true
  const started = new Promise(resolve => { inFlightStarted = resolve })
  live.capture('in-flight-marker')
  const draining = live.shutdown()
  await Promise.race([started, wait(2_000).then(() => { throw Error('SDK flush never reached transport') })])
  const inFlightRequests = requestCount
  live.setOptOut(true)
  assert.equal(aborted, true)
  holdResponse = false
  await draining
  assert.equal(requestCount, inFlightRequests, 'revoked retries must not leave the process')

  // Environment disable remains authoritative after a user toggle.
  process.env.SPECTRA_TELEMETRY = '0'
  const envDisabled = new TelemetryClient()
  envDisabled.init(false)
  const beforeEnv = requestCount
  envDisabled.setOptOut(true)
  envDisabled.setOptOut(false)
  envDisabled.capture('env-disabled-marker')
  await envDisabled.shutdown()
  assert.equal(requestCount, beforeEnv)
  assert.equal(envDisabled.isEnabled(), false)

  const nested = { a: { b: { c: { d: { e: { f: { g: { secret: 'deep-secret' } } } } } } } }
  assert.ok(!JSON.stringify(scrub(nested)).includes('deep-secret'))
  assert.equal(JSON.stringify(scrub({ token: 'secret-value' })), '{"token":"[redacted]"}')
  // Let any old SDK-local retirement callbacks settle, then confirm no
  // retry against an irreversibly revoked gate reached the fetch spy.
  await wait(6_000)
  assert.equal(requestCount, beforeEnv)
  console.log('Telemetry consent: persisted startup disable, buffered/re-enabled isolation, in-flight abort, environment disable, and depth scrubbing passed.')
} finally {
  globalThis.fetch = originalFetch
  for (const key of ['POSTHOG_KEY', 'POSTHOG_HOST', 'SPECTRA_TELEMETRY']) {
    if (prior[key] === undefined) delete process.env[key]
    else process.env[key] = prior[key]
  }
  await rm(temp, { recursive: true, force: true })
}
