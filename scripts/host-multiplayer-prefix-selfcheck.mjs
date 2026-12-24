// Compile the actual adapter files against source-shaped minimal contracts.
// This checks API shape and local ownership, not the real game's simulator.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, copyFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
export async function checkMultiplayerPrefix(){
  const sdk=spawnSync('dotnet',['--version'],{encoding:'utf8'})
  if(sdk.error||sdk.status!==0){
    if(process.platform==='win32')throw new Error('dotnet SDK required for multiplayer prefix contracts')
    console.log('SKIP compiled multiplayer prefix contracts: dotnet unavailable')
    return
  }
  const major=Number(sdk.stdout.trim().split('.')[0])
  const dir=await mkdtemp(join(tmpdir(),'reliquary-prefix-contracts-'))
  try{
    await writeFile(join(dir,'check.csproj'),`<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net${major}.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup></Project>`)
    for(const f of ['MultiplayerPrefixInput.cs','MultiplayerPrefixAdvisor.cs'])await copyFile(join('headless/spirenet-patches',f),join(dir,f))
    await copyFile('scripts/fixtures/MultiplayerPrefixContracts.cs',join(dir,'Contracts.cs'))
    const res=spawnSync('dotnet',['run','--project',join(dir,'check.csproj')],{encoding:'utf8',timeout:120_000})
    assert.equal(res.status,0,res.stdout+'\n'+res.stderr)
    console.log(res.stdout.trim())
  }finally{await rm(dir,{recursive:true,force:true})}
}
