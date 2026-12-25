/** Deterministic regressions for the real CompendiumService and CodexHttp.
 * No network, Electron process or real cache files are used. Only their external
 * dependencies are replaced; the production refresh and streaming code executes. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';

const require = createRequire(import.meta.url);
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, no) => { resolve = ok; reject = no; });
  return { promise, resolve, reject };
}
const fixture = { now: null, files: new Map(), writes: [], issues: [], requests: [], blockNextWrite: false };
Object.assign(fixture, {
  async readFile(path) { if (!fixture.files.has(path)) throw Error('missing'); return fixture.files.get(path); },
  async writeFile(path, contents) {
    const write = { path, contents, gate: fixture.blockNextWrite ? deferred() : null };
    fixture.blockNextWrite = false;
    fixture.writes.push(write);
    if (write.gate) await write.gate.promise;
    fixture.files.set(path, contents);
  },
  request(url, options, onResponse) {
    const req = new EventEmitter();
    req.write = () => {};
    req.end = () => {};
    req.destroy = error => { if (error) req.emit('error', error); };
    fixture.requests.push({ url, options, req, respond(statusCode = 200, headers = {}) {
      const res = new EventEmitter();
      Object.assign(res, { statusCode, headers, complete: false,
        setEncoding() {}, resume() {} });
      onResponse(res);
      return res;
    } });
    return req;
  }
});
const result = await build({
  stdin: { contents: "export { CompendiumService } from './src/main/codex/CompendiumService'; export { CodexHttp, codexHttp } from './src/main/codex/http'", resolveDir: process.cwd(), loader: 'ts' },
  tsconfig: 'tsconfig.node.json', bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node20', logLevel: 'warning',
  plugins: [{ name: 'codex-fixture', setup(b) {
    b.onResolve({ filter: /^(electron|https|fs\/promises)$|telemetry\/Telemetry$/ }, args => ({ path: args.path, namespace: 'fixture' }));
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => ({ contents:
      path === 'electron' ? 'export const app={getPath:()=>"/fixture"}' :
      path === 'https' ? 'export const request=(...args)=>fixture.request(...args)' :
      path === 'fs/promises' ? 'export const mkdir=async()=>{}; export const readFile=(...args)=>fixture.readFile(...args); export const writeFile=(...args)=>fixture.writeFile(...args)' :
      'export const telemetry={issue:(...args)=>fixture.issues.push(args)}', loader: 'js' }));
  }}]
});
const mod = { exports: {} };
runInNewContext(result.outputFiles[0].text, { module: mod, exports: mod.exports, require, console, process, fixture, URLSearchParams, Buffer, URL, setTimeout, clearTimeout, Date: class FixtureDate extends Date { static now() { return fixture.now ?? Date.now() } } });
const { CompendiumService, CodexHttp, codexHttp } = mod.exports;
const originalGet = codexHttp.get;
function compendium() {
  fixture.files.clear(); fixture.writes.length = 0;
  fixture.blockNextWrite = false;
  const pushes = [], requests = [];
  codexHttp.get = path => {
    if (path === '/api/runs/snapshot-status') return Promise.resolve({ version: 1 });
    assert.equal(path, '/api/cards');
    const gate = deferred(); requests.push(gate); return gate.promise;
  };
  return { service: new CompendiumService(p => pushes.push(p.value.data[0].id)), requests, pushes };
}
const card = id => [{ id }];
const persistedId = () => {
  const saved = [...fixture.files.values()][0];
  return saved === undefined ? undefined : JSON.parse(saved).data[0].id;
};

async function runCompendiumTests() {
  // Newer forced refresh completes first. The old response must not overwrite
  // the latest in-memory or persisted data, or push a stale payload afterwards.
  const a = compendium();
  const old = a.service.refresh('cards');
  const fresh = a.service.refresh('cards');
  assert.equal(a.requests.length, 2);
  a.requests[1].resolve(card('new')); await fresh;
  a.requests[0].resolve(card('old')); await old;
  await tick();
  assert.deepEqual(a.pushes, ['new'], 'a superseded refresh must not push');
  assert.equal((await a.service.catalog('cards')).data[0].id, 'new');
  assert.equal(persistedId(), 'new');

  // The superseded response resolves while the latest request is still in
  // flight. The old finally must not release the active request's owner slot.
  const b = compendium();
  const superseded = b.service.refresh('cards');
  const latest = b.service.refresh('cards');
  b.requests[0].resolve(card('old-only')); await tick();
  assert.deepEqual(b.pushes, [], 'superseded in-flight responses never publish');
  const reader = b.service.catalog('cards'); await tick();
  assert.equal(b.requests.length, 2, 'cold reader must join latest flight, not start a third');
  b.requests[1].resolve(card('latest'));
  await Promise.all([superseded, latest]);
  assert.equal((await reader).data[0].id, 'latest');
  assert.deepEqual(b.pushes, ['latest']);

  // A cold caller awaiting the first request must not paint an obsolete result
  // after a newer explicitly requested refresh lands.
  const c = compendium();
  const firstReader = c.service.catalog('cards'); await tick();
  assert.equal(c.requests.length, 1);
  const refresh = c.service.refresh('cards');
  c.requests[1].resolve(card('freshest')); await refresh;
  c.requests[0].resolve(card('old-reader'));
  assert.equal((await firstReader).data[0].id, 'freshest');
  assert.deepEqual(c.pushes, ['freshest']);

  // Once an older accepted entry starts persisting, the next accepted entry
  // must wait for that same-key write instead of racing it on disk.
  const d = compendium(); fixture.blockNextWrite = true;
  const one = d.service.refresh('cards');
  d.requests[0].resolve(card('disk-old')); await one; await tick();
  assert.equal(fixture.writes.length, 1);
  const two = d.service.refresh('cards');
  d.requests[1].resolve(card('disk-new')); await two; await tick();
  assert.equal(fixture.writes.length, 1, 'same-key disk writes must be serialized');
  fixture.writes[0].gate.resolve(); await tick();
  assert.equal(fixture.writes.length, 2);
  assert.equal(persistedId(), 'disk-new');
  assert.deepEqual(d.pushes, ['disk-old', 'disk-new']);
  assert.equal((await d.service.catalog('cards')).data[0].id, 'disk-new');
  // A newer failed refresh owns failure too: a superseded cold response is
  // not promoted as a success, and the next request can recover normally.
  const e = compendium();
  const cold = e.service.catalog('cards'); await tick();
  const failedRefresh = e.service.refresh('cards');
  e.requests[1].reject(Error('new network failure')); await failedRefresh;
  e.requests[0].resolve(card('obsolete-success'));
  assert.ok((await cold).error);
  assert.deepEqual(e.pushes, []);
  assert.equal(persistedId(), undefined);
  const recovered = e.service.refresh('cards');
  e.requests[2].resolve(card('recovered')); await recovered; await tick();
  assert.deepEqual(e.pushes, ['recovered']);
  assert.equal(persistedId(), 'recovered');
  codexHttp.get = originalGet;
}

async function runModernMetricsTests() {
  fixture.files.clear(); fixture.writes.length = 0; fixture.now = 1760000000000;
  let status = { building: false, built_at: null, data_through: '2026-12-24 00:20:27.553000', total_runs: 3452920 };
  let score = 65;
  const requests = [], pushes = [];
  let pending = null, failStatus = false, noRows = false;
  const query = {kind:'cards',bracket:'all',character:null};
  const table = () => ({entity_type:'cards',bracket:'all',character:null,rows:noRows?[]:[{id:'A',score}]});
  codexHttp.get = path => {
    requests.push(path);
    if (path === '/api/runs/snapshot-status') return failStatus ? Promise.reject(Error('offline status')) : Promise.resolve({...status});
    if (path === '/api/cards') return Promise.resolve(card('catalog'));
    if (pending && path.includes('character=SILENT')) return pending.promise;
    if (pending && path.toLowerCase().includes('character=silent')) return pending.promise;
    return Promise.resolve(table());
  };
  const n = path => requests.filter(p=>p===path).length;
  const metricRequests=()=>requests.filter(p=>p.includes('/metrics/')).length;
  const service = new CompendiumService(x=>pushes.push(x));
  try {
    assert.equal((await service.metrics(query)).data.rows[0].score,65);
    await tick();
    status={...status,total_runs:3453500};
    score=70;
    fixture.now+=5*60_000;
    // The next actual read serves the held table, then asynchronously
    // refreshes after a changed signal, even though its age is only 5 min.
    assert.equal((await service.metrics(query)).data.rows[0].score,65);
    await tick(); await tick();
    assert.equal((await service.metrics(query)).data.rows[0].score,70,'modern aggregate changed before 30min metric expiry');
    assert.equal(pushes.at(-1)?.value.data.rows[0].score,70);
    assert.equal(pushes.at(-1)?.value.apiVersion,null);
    assert.equal(n('/api/runs/snapshot-status'),2,'status checked once on cold and once on revalidation');
    const before=metricRequests();
    fixture.now+=5*60_000;
    await service.metrics(query); await tick();
    assert.equal(metricRequests(),before,'unchanged signal does not redownload a young table');
    // A lake cursor is not a game-patch revision. Catalog uses its age/legacy
    // numeric version, avoiding unnecessary downloads when new runs arrive.
    await service.catalog('cards');
    const catalogs=n('/api/cards');
    status={...status,total_runs:3453600};
    fixture.now+=5*60_000;
    await service.catalog('cards'); await tick();
    assert.equal(n('/api/cards'),catalogs);
    // Disk cache retains the observed marker; a second service knows that the
    // earlier persisted data cannot be labeled current after a new cursor.
    const reloaded=new CompendiumService(x=>pushes.push(x));
    score=83;
    assert.equal((await reloaded.metrics(query)).data.rows[0].score,70);
    await tick(); await tick();
    assert.equal((await reloaded.metrics(query)).data.rows[0].score,83);
    // Upstream warming means empty shells, not evidence that the cohort
    // genuinely has no results. Keep the prior cached data and avoid fetch.
    status={...status,building:true};
    fixture.now+=5*60_000;
    const m=metricRequests();
    await reloaded.metrics(query); await tick();
    const held=await reloaded.metrics(query);
    assert.equal(held.data.rows[0].score,83);
    assert.equal(held.stale,true);
    assert.equal(metricRequests(),m,'no metrics requests while rebuilding');
    assert.ok((await reloaded.metrics({...query,kind:'relics'})).error,'cold warming cohort must not become a cache entry');
    assert.equal(metricRequests(),m);
    // When the status endpoint fails, don't hammer it on every cold key;
    // nonempty actual data can be served without inventing a version.
    fixture.now+=5*60_000;
    failStatus=true;
    const count=n('/api/runs/snapshot-status');
    const unknown=await reloaded.metrics({...query,kind:'relics'});
    assert.equal(unknown.data.rows[0].score,83);
    assert.equal(unknown.apiVersion,null);
    assert.equal(unknown.stale,true,'a failed check cannot erase the last observed rebuild');
    assert.equal((await reloaded.metrics(query)).stale,true,'held metrics remain stale after a failed status refresh');
    noRows=true;
    assert.ok((await reloaded.metrics({...query,kind:'potions'})).error,'unknown status + empty shell must not be cached');
    assert.equal(n('/api/runs/snapshot-status'),count+1,'failed status shared across cohorts');
    noRows=false;failStatus=false;
    // Observed revision changes during an outstanding metric fetch; the old
    // response must not be persisted or published as current after another
    // key has seen the new signal.
    fixture.now+=5*60_000;
    status={...status,building:false,total_runs:3453700};
    pending=deferred();
    const old=reloaded.metrics({...query,character:'silent'});
    await tick();
    assert.ok(requests.some(p=>p.toLowerCase().includes('character=silent')));
    fixture.now+=5*60_000;
    status={...status,total_runs:3453800};
    await reloaded.metrics({...query,character:'regent'});
    pending.resolve({...table(),rows:[{id:'A',score:11}]});
    assert.ok((await old).error,'superseded aggregate signal cannot label old result current');
    pending=null;
    const latest=await reloaded.metrics({...query,character:'silent'});
    assert.equal(latest.data.rows[0].score,83);
    await tick();
  } finally { fixture.now=null; codexHttp.get=originalGet; }
}

async function runActiveCodexQueryTests() {
  const uiFixture={ options:null, current:null, reply:null };
  const bundle=await build({
    stdin:{contents:"export {useMetrics, installCodexFixtures} from './src/renderer/src/codex/data'",resolveDir:process.cwd(),loader:'ts'},
    tsconfig:'tsconfig.web.json',bundle:true,write:false,platform:'node',format:'cjs',target:'node20',logLevel:'warning',
    plugins:[{name:'query-fixture',setup(b){
      b.onResolve({filter:/^(react|@tanstack\/react-query|\.\.\/queryClient)$/},args=>({path:args.path,namespace:'qfixture'}));
      b.onLoad({filter:/.*/,namespace:'qfixture'},({path})=>({loader:'js',contents:path==='react'?
        'export const useCallback=f=>f,useMemo=f=>f()' : path==='@tanstack/react-query'?
        'export const keepPreviousData=undefined; export function useQuery(options){uiFixture.options=options;return {data:null,isFetching:false,isPending:true,error:null}}' :
        'export const queryClient={getQueryData(){return uiFixture.current},getQueryCache(){return {find(){return true}}},setQueryData(){},invalidateQueries(){}}'}));
    }}]
  });
  const result={exports:{}};
  runInNewContext(bundle.outputFiles[0].text,{module:result,exports:result.exports,require,console,process,uiFixture,window:{spectra:{onCodexPush(){},codexMetrics(){return uiFixture.reply}}}});
  result.exports.useMetrics('cards','all',null);
  const options=uiFixture.options;
  assert.equal(options.staleTime,5*60_000,'active view must age rather than staying current forever');
  assert.equal(options.refetchInterval,5*60_000);
  assert.equal(options.refetchIntervalInBackground,false);
  assert.equal(options.refetchOnMount,true);
  uiFixture.current={data:{rows:[{id:'A',score:90}]},fetchedAt:200,stale:false,apiVersion:null};
  uiFixture.reply=Promise.resolve({data:{rows:[{id:'A',score:65}]},fetchedAt:100,stale:true,apiVersion:null});
  assert.equal((await options.queryFn()).data.rows[0].score,90,'old IPC answer cannot overwrite a newer push');
  result.exports.installCodexFixtures(()=>null); result.exports.useMetrics('cards','all',null);
  assert.equal(uiFixture.options.refetchInterval,false,'fixture screens have no polling');
}

function observed(promise) {
  const record = {};
  promise.then(value => { record.value = value; }, error => { record.error = error; });
  return record;
}
async function runHttpTests() {
  const client = new CodexHttp('https://fixture');
  fixture.issues.length = 0; fixture.requests.length = 0;
  const normal = observed(client.get('/api/cards'));
  const res = fixture.requests.at(-1).respond();
  res.emit('data', '{"ok":true}'); res.complete = true; res.emit('end'); res.emit('close');
  await tick(); assert.equal(normal.value.ok, true); assert.equal(fixture.issues.length, 0);

  for (const signal of ['aborted', 'error', 'close']) {
    const result = observed(client.get('/api/cards'));
    const stream = fixture.requests.at(-1).respond();
    stream.emit('data', '{"partially":');
    assert.doesNotThrow(() => signal === 'error'
      ? stream.emit(signal, Error('socket reset')) : stream.emit(signal), 'stream errors must be consumed');
    await tick();
    assert.ok(result.error, `${signal} must reject rather than strand the request`);
    const logged = fixture.issues.length;
    assert.doesNotThrow(() => stream.emit('error', Error('late socket error')));
    stream.emit('aborted'); stream.emit('close');
    await tick(); assert.equal(fixture.issues.length, logged, 'settled request must not log another failure');
    assert.equal(result.value, undefined);
  }
  assert.equal(fixture.issues.length, 3, 'one failure per interrupted response');

  // A complete transport but malformed JSON is a distinct, bounded failure.
  const malformed = observed(client.get('/api/cards'));
  const bad = fixture.requests.at(-1).respond(); bad.emit('data', 'not json'); bad.complete = true; bad.emit('end'); bad.emit('close');
  await tick(); assert.ok(malformed.error);
  assert.equal(fixture.issues.at(-1)[0], 'codex_bad_json');
  // Valid JSON alone cannot prove that the declared HTTP body is complete.
  const truncated = observed(client.get('/api/cards'));
  const truncatedRes = fixture.requests.at(-1).respond();
  truncatedRes.emit('data', '{"looksComplete":true}'); truncatedRes.emit('end'); truncatedRes.emit('close');
  await tick(); assert.ok(truncated.error); assert.equal(truncated.value, undefined);
  assert.equal(fixture.issues.at(-1)[0], 'codex_response_error');

  const transportError = observed(client.get('/api/cards'));
  const failedRequest = fixture.requests.at(-1);
  failedRequest.req.emit('error', Error('connection failed'));
  await tick(); assert.ok(transportError.error);
  const failureCount = fixture.issues.length;
  const late = failedRequest.respond(); late.emit('error', Error('late response failure')); late.emit('close');
  await tick(); assert.equal(fixture.issues.length, failureCount);

  // Preserve timeout / cooldown policy; no automatic retry and query variants
  // of a throttled endpoint share the same cooldown. Late stream signals must
  // never create a second failure or erase the cooldown.
  const timeout = observed(client.get('/api/cards'));
  const timeoutReq = fixture.requests.at(-1).req;
  const timeoutBefore = fixture.issues.length;
  timeoutReq.emit('timeout'); await tick(); assert.ok(timeout.error);
  assert.equal(fixture.issues.length, timeoutBefore + 1);
  const rejected = observed(client.get('/api/cards?foo=1'));
  const throttled = fixture.requests.at(-1).respond(429, { 'retry-after': '5' });
  await tick(); assert.ok(rejected.error); assert.ok(client.cooling('/api/cards?foo=2'));
  const count = fixture.requests.length; const issues = fixture.issues.length;
  assert.doesNotThrow(() => throttled.emit('error', Error('late body error')));
  throttled.emit('close');
  const cooling = observed(client.get('/api/cards?foo=2')); await tick();
  assert.ok(cooling.error); assert.equal(fixture.requests.length, count); assert.equal(fixture.issues.length, issues);
  const other = observed(client.get('/api/relics'));
  const otherRes = fixture.requests.at(-1).respond();
  otherRes.emit('data', '[]'); otherRes.complete = true; otherRes.emit('end'); otherRes.emit('close');
  await tick(); assert.ok(Array.isArray(other.value));

  // Already-concurrent responses cannot shorten an endpoint's longer wait.
  const long = observed(client.get('/api/potions?foo=1'));
  const longReq = fixture.requests.at(-1);
  const short = observed(client.get('/api/potions?foo=2'));
  const shortReq = fixture.requests.at(-1);
  longReq.respond(503, { 'retry-after': '60' }).emit('close');
  const longerUntil = client.cooldownUntil.get('/api/potions');
  shortReq.respond(429, { 'retry-after': '1' }).emit('close');
  await tick(); assert.ok(long.error); assert.ok(short.error);
  assert.ok(longerUntil > Date.now());
  assert.equal(client.cooldownUntil.get('/api/potions'), longerUntil);
  assert.ok(client.cooling('/api/potions?foo=3'));
}

let failed = false;
for (const [label, run] of [['Compendium refresh ownership and disk ordering', runCompendiumTests], ['Compendium modern metrics refresh', runModernMetricsTests], ['Active Codex query refresh and push ordering', runActiveCodexQueryTests], ['Codex HTTP interrupted stream and cooldown', runHttpTests]]) {
  try { await run(); console.log(`  ok   ${label}`); }
  catch (error) { failed = true; console.error(`FAIL ${label}:`, error); }
}
if (failed) throw Error('Codex resilience self-check failed');
