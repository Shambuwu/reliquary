// The bridge is an ordinary framework-dependent .NET 9 assembly. It uses
// the already provisioned SpireNet runtime, not new game/host assemblies.
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
const project=resolve('headless/coop-snapshot-bridge/CoopSnapshotBridge.csproj')
const output=resolve('resources/CoopSnapshotBridge')
const env={...process.env,DOTNET_CLI_TELEMETRY_OPTOUT:'1'}
const optional=process.argv.includes('--if-sdk')
const sdk=spawnSync('dotnet',['--version'],{encoding:'utf8',env})
if(sdk.status!==0) {
  if(optional && process.platform!=='win32') {
    console.log('Co-op snapshot bridge: skipped; .NET 9 SDK not available.')
    process.exit(0)
  }
  throw Error('Co-op snapshot bridge requires the .NET 9 SDK.')
}
function run(args){
  const r=spawnSync('dotnet',args,{stdio:'inherit',env})
  if(r.status!==0)throw Error('Co-op snapshot bridge build failed.')
}
run(['restore',project,'--locked-mode'])
rmSync(output,{recursive:true,force:true})
run(['publish',project,'--no-restore','-c','Release','--self-contained','false','-p:UseAppHost=false','-o',output])
for(const f of ['CoopSnapshotBridge.dll','CoopSnapshotBridge.deps.json','CoopSnapshotBridge.runtimeconfig.json','Microsoft.Diagnostics.Runtime.dll'])
  if(!existsSync(join(output,f)))throw Error('Incomplete co-op snapshot bridge.')
console.log('Framework-dependent co-op snapshot bridge built ('+readdirSync(output).length+' entries).')
