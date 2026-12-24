// Research-only gate: test the supported Windows PSS snapshot against a
// synthetic child, not the live game or any arbitrary PID. A runner that
// disallows snapshots does not invalidate independent production checks.
import { spawnSync } from 'node:child_process'
import { mkdtemp, copyFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export async function researchLosslessSnapshot() {
  if(process.platform !== 'win32') {
    console.log('LOSSLESS_SNAPSHOT_PROOF: SKIP (Windows PSS required)')
    return
  }
  const dir=await mkdtemp(join(tmpdir(),'reliquary-lossless-proof-'))
  try {
    for(const file of ['Program.cs','LosslessSnapshotProof.csproj','packages.lock.json'])
      await copyFile(join('scripts','fixtures','lossless-snapshot',file),join(dir,file))
    const project=join(dir,'LosslessSnapshotProof.csproj')
    const env={...process.env,DOTNET_CLI_TELEMETRY_OPTOUT:'1'}
    const restore=spawnSync('dotnet',['restore',project,'--locked-mode'],{encoding:'utf8',timeout:120_000,env})
    if(restore.status!==0) {
      console.log('LOSSLESS_SNAPSHOT_PROOF: BLOCKED (pinned package restore unavailable)')
      return
    }
    const result=spawnSync('dotnet',['run','--project',project,'--no-restore','--configuration','Release'],
      {encoding:'utf8',timeout:120_000,env})
    const output=result.stdout?.split(/\r?\n/).find(line=>line.startsWith('{"status":"ok"'))
    if(result.status===0 && output) {
      const row=JSON.parse(output)
      if(row.exactValuesVerified===3&&Number.isFinite(row.snapshotMs)) {
        console.log('LOSSLESS_SNAPSHOT_PROOF: PASS exact synthetic UInt64/nullable/dictionary/events; milliseconds='+row.snapshotMs)
        return
      }
    }
    // Output only the synthetic test's exception type. No addresses, data or
    // stack traces. This is a feasibility test, not a production gate.
    const exception=(result.stderr??'').match(/(?:Unhandled exception\. )([A-Za-z.]+Exception):/)?.[1]
    console.log('LOSSLESS_SNAPSHOT_PROOF: BLOCKED ('+(exception??'synthetic test failed or timed out')+')')
  } finally {await rm(dir,{recursive:true,force:true})}
}
