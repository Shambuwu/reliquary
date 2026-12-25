import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
export async function checkWindowsSnapshotIntegration(){
  const source=await readFile('src/main/scry/nativeCheckpointSchema.ts','utf8')
  const a=source.indexOf('= {')+2,b=source.indexOf('\nexport const checkpointEnums')
  const embedded=JSON.parse(await readFile('headless/coop-snapshot-bridge/checkpointSchema.json','utf8'))
  assert.deepEqual(embedded.objects,JSON.parse(source.slice(a,b).trim().replace(/;$/,'')),'C# embedded pinned field graph must equal the production TS schema')
  assert.deepEqual(embedded.enums,JSON.parse(source.slice(source.indexOf('= {',b)+2).trim().replace(/;$/,'')),'C# enum graph must equal production TS schema')
  if(process.platform!=='win32'){
    console.log('WINDOWS_COOP_SNAPSHOT_INTEGRATION: runtime check requires Windows PSS')
    return
  }
  const project='scripts/fixtures/coop-snapshot-integration/CoopSnapshotIntegrationProof.csproj'
  const env={...process.env,DOTNET_CLI_TELEMETRY_OPTOUT:'1'}
  const restore=spawnSync('dotnet',['restore',project,'--locked-mode'],{encoding:'utf8',timeout:120_000,env})
  assert.equal(restore.status,0,'Synthetic bridge restore failed')
  const result=spawnSync('dotnet',['run','--project',project,'--no-restore','-c','Release'],
    {encoding:'utf8',timeout:120_000,env,maxBuffer:40*1024*1024})
  // Output is from our own synthetic fixture only. In case of failure,
  // report the fixture failure (not the JSON graph) for precise diagnosis.
  assert.equal(result.status,0,(result.stderr??'').slice(-4000))
  const phases=(result.stderr??'').split(/\r?\n/).map(x=>/^phase:([a-z-]+):([0-9]+(?:\.[0-9]+)?)$/.exec(x.trim())).filter(Boolean)
  assert.deepEqual(phases.map(x=>x[1]),['snapshot-enter','snapshot-return','clr-ready','graph-complete','snapshot-dispose'],'actual PSS phase sequence')
  assert.ok(phases.every((x,i)=>Number.isFinite(Number(x[2]))&&Number(x[2])>=0&&(!i||Number(x[2])>=Number(phases[i-1][2]))),'phase clock monotonic')
  console.log('WINDOWS_COOP_CAPTURE_PHASE_ORDER: PASS synthetic PSS enter, return, CLR, graph and disposal')
  const line=result.stdout.split(/\r?\n/).find(s=>s.startsWith('{"replayToken"'))
  assert.ok(line,'Synthetic bridge JSON absent')
  const reply=JSON.parse(line)
  const bundle=await build({stdin:{contents:"export { runWindowsSnapshotIntegration } from './src/main/scry/snapshotBridge.test.ts'",resolveDir:process.cwd(),loader:'ts'},
    bundle:true,write:false,platform:'node',format:'cjs',target:'node20'})
  const mod={exports:{}}
  runInNewContext(bundle.outputFiles[0].text,{module:mod,exports:mod.exports,require:createRequire(import.meta.url),console,process,Buffer})
  mod.exports.runWindowsSnapshotIntegration(reply)
}
