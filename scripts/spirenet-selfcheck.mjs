/**
 * Source and packaging contract checks for the in-app SpireNet feature.
 *
 *   npm run spirenet:selfcheck
 */
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const read = (path) => readFile(join(root, path), 'utf8');
const exists = async (path) => access(join(root, path));

const pkg = JSON.parse(await read('package.json'));
assert.equal(pkg.version, '0.10.52', 'app version should show typed SpireNet steps, targets, potions and root-action coverage');
const extraResources = pkg.build.extraResources ?? [];
const packaged = new Map(extraResources.map((item) => [item.to, item.from]));
const requiredResources = [
  ['SpireNetSetup/scripts/build-headless-host.ps1', 'scripts/build-headless-host.ps1'],
  ['SpireNetSetup/scripts/setup-spirenet.ps1', 'scripts/setup-spirenet.ps1'],
  ['SpireNetSetup/scripts/patch-spirenet-v111-compat.ps1', 'scripts/patch-spirenet-v111-compat.ps1'],
  ['SpireNetSetup/scripts/patch-spirenet-v115-compat.ps1', 'scripts/patch-spirenet-v115-compat.ps1'],
  ['SpireNetSetup/scripts/patch-spirenet-shadow-replay.ps1', 'scripts/patch-spirenet-shadow-replay.ps1'],
  ['SpireNetSetup/headless/spirenet-patches', 'headless/spirenet-patches']
];
for (const [destination, source] of requiredResources) {
  assert.equal(packaged.get(destination), source, 'electron-builder must package ' + source + ' as ' + destination);
  await exists(source);
}

const v115Compat = await read('scripts/patch-spirenet-v115-compat.ps1');
assert.ok(v115Compat.includes('SpireHost.Boot.GameAssemblies.Sts2Sha256'));
assert.ok(v115Compat.includes('Options.ExactGameCalls = true;'));
assert.ok(v115Compat.includes('395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0'));

assert.ok(v115Compat.includes('localization-managed-tables'));
assert.ok(v115Compat.includes("selected game's locally extracted English bundle"));
assert.ok(v115Compat.includes('CreatureCmd+<Kill>d__20::MoveNext'));

const [main, preload, shared, titleBar, app, page, manager, modelLibrary, hostClient, builder, bootstrap, combatAdvisor, sts2Overlay, watchlistPanel, scryProvider, planner, decisionSnapshot] = await Promise.all([
  read('src/main/index.ts'),
  read('src/preload/index.ts'),
  read('src/shared/types.ts'),
  read('src/renderer/src/dashboard/TitleBar.tsx'),
  read('src/renderer/src/App.tsx'),
  read('src/renderer/src/dashboard/SpireNet.tsx'),
  read('src/main/headless/SpireNetManager.ts'),
  read('src/main/headless/SpireNetModelLibrary.ts'),
  read('src/main/headless/SpireNetHostClient.ts'),
  read('scripts/build-headless-host.ps1'),
  read('scripts/setup-spirenet.ps1'),
  read('src/renderer/src/overlays/sts2/CombatAdvisor.tsx'),
  read('src/renderer/src/overlays/sts2/Sts2Overlay.tsx'),
  read('src/renderer/src/overlays/sts2/WatchlistPanel.tsx'),
  read('src/main/scry/provider.ts'),
  read('src/main/headless/CombatSearchPlanner.ts'),
  read('headless/spirenet-patches/ShadowDecisionSnapshot.cs')
]);

assert.ok(titleBar.includes("id: 'spirenet', label: 'SpireNet', to: '/spirenet'"));
assert.ok(app.includes("path: '/spirenet'"));
assert.ok(app.includes('component: SpireNet'));
assert.ok(page.includes('Installation and connection'));
assert.ok(page.includes('Combat verification'));
assert.ok(page.includes('Choose game folder'));
assert.ok(page.includes('Install SpireNet'));
assert.ok(page.includes('Policy model library'));
assert.ok(page.includes('Download all models'));
assert.ok(page.includes('modelsCompatible'));
assert.ok(shared.includes('interface SpireNetModelLibraryState'));
assert.ok(shared.includes('SpireNetDownloadModels'));
assert.ok(shared.includes('spireNetDownloadModels(): Promise<SpireNetRuntimeState>'));
assert.ok(main.includes('IPC.SpireNetDownloadModels'));
assert.ok(preload.includes('IPC.SpireNetDownloadModels'));
assert.ok(manager.includes('new SpireNetModelLibrary('));
assert.ok(manager.includes('this.modelLibrary.downloadAll()'));
assert.ok(modelLibrary.includes("const RELEASE = 'v2.2'"));
assert.ok(modelLibrary.includes('SHA-256'));
assert.ok(modelLibrary.includes('createWriteStream(temporary'));
assert.ok(modelLibrary.includes('rename(temporary, destination)'));
assert.ok(modelLibrary.includes('Math.floor((downloadedBytes / TOTAL_BYTES) * 100)'));
for (const filename of [
  'DEFECT-s48d12-h15-v104813-ema.pt',
  'FOOL-s44fr4-h15-v255133-ema.pt',
  'IRONCLAD-s49r4-h18-v97070-ema.pt',
  'NECROBINDER-s50r4-h12-v107696-ema.pt',
  'REGENT-s58r4-h15-v64618-ema.pt',
  'SILENT-s59r4-h18-v244774-ema.pt'
]) assert.ok(modelLibrary.includes(filename), 'model library must include ' + filename);
assert.ok(combatAdvisor.includes('RecommendedSequence'));
assert.ok(combatAdvisor.includes('rootActionsEvaluated'));
assert.ok(combatAdvisor.includes('targetSide'));
assert.ok(combatAdvisor.includes('DISCARD'));
assert.ok(shared.includes('interface Sts2CombatAdvisorStep'));
assert.ok(shared.includes('sequence: Sts2CombatAdvisorStep[]'));
assert.ok(planner.includes('Every legal opening action was evaluated'));
assert.ok(planner.includes("power.id.includes('WEAK')"));
assert.ok(planner.includes("case 'use-potion'"));
assert.ok(planner.includes("case 'discard-card'"));
assert.ok(decisionSnapshot.includes('["target_name"] = target?.Name'));
assert.ok(decisionSnapshot.includes('action.Verb == Verb.PlayCard ? card?.TargetType.ToString()'));
assert.ok(decisionSnapshot.includes('["target_side"] = target == null ? null : target.IsEnemy ? "enemy" : "ally"'));
assert.ok(decisionSnapshot.includes('power.TypeForCurrentAmount.ToString()'));
assert.ok(decisionSnapshot.includes('selectionContext?.Kind.ToString()'));
assert.ok(combatAdvisor.includes('isStub && plan && plan.actions.length > 0'));
assert.ok(combatAdvisor.includes('SequenceTile'));
assert.ok(combatAdvisor.includes('getCardArtUrl'));
assert.ok(!combatAdvisor.includes('CombatAdvisorWatchlist'));
assert.ok(!sts2Overlay.includes('watchlistItems={layout?.watchlist?.items ?? []}'));
assert.ok(!watchlistPanel.includes('export function CombatAdvisorWatchlist'));
assert.ok(scryProvider.includes('transient memory read miss'));
assert.ok(main.includes('currentHeadlessRevisionKey'));
assert.ok(main.includes('pendingHeadlessAttemptKey'));
assert.ok(page.includes('role="progressbar"'));
assert.ok(page.includes('runtime?.progressPercent'));
assert.ok(!page.includes('animation: progress'), 'setup progress must be determinate');
assert.ok(shared.includes('export interface SpireNetRuntimeState'));
assert.ok(shared.includes('progressPercent?: number'));
assert.ok(manager.includes('progressPercent: percent'));
assert.ok(shared.includes("SpireNetInstall: 'spectra:spirenet-install'"));
assert.ok(shared.includes('spireNetChooseGameDirectory(): Promise<SpireNetRuntimeState>'));
assert.ok(preload.includes('spireNetInstall(): Promise<SpireNetRuntimeState>'));
assert.ok(preload.includes('onSpireNetStatus'));
assert.ok(main.includes('new SpireNetManager('));
assert.ok(main.includes('await spireNetManager.initialize()'));
assert.ok(main.includes('gameDirectory,'));
assert.ok(main.includes('dotnetRoot: spireNetManager.dotnetRoot'));
assert.ok(builder.includes('https://github.com/YuuLuo/spirenet/archive/refs/tags/v1.1.zip'));
assert.ok(builder.includes('Write-ProgressLine 45'));
assert.ok(bootstrap.includes('Write-ProgressLine 3'));
assert.ok(bootstrap.includes('Write-ProgressLine 100'));
assert.ok(!builder.includes('SpireNet v1.1 notes directory was not found'));
assert.ok(!builder.includes('Join-Path $sourceRoot.FullName "notes"'));
assert.ok(builder.includes('& $packagedExe --verify-dist --game-dir (Join-Path $hostRoot "game")'));
assert.ok(!builder.includes('& $packagedExe --game-dir'));
assert.ok(manager.includes("'v0.115.0'"));
assert.ok(manager.includes("profileText.replace(/^\\uFEFF/, '')"), 'installed profile reader must tolerate the UTF-8 BOM written by Windows PowerShell');
assert.ok(manager.includes("'v0.111.1'"));
assert.ok(hostClient.includes("args.push('--game-dir', this.gameDirectory)"));
assert.ok(hostClient.includes('env.DOTNET_ROOT = this.dotnetRoot'));
assert.ok(builder.includes('localization bundle profile'));
assert.ok(builder.includes('$exportedVocab = Join-Path $vocabExport "vocab.json"'));
assert.ok(builder.includes('$exportedVocabData.sts2_sha256 -ne $actualHash'));
assert.ok(builder.includes('$exportedVocabData.game_version -ne $expectedVersion'));
assert.ok(builder.includes('Copy-Item -Force $exportedVocab $vocabFile'));
assert.ok(builder.includes('$outputVocab = Join-Path (Split-Path -Parent $exe) "vocab"'));
assert.ok(builder.includes('Copy-Item -Force $exportedVocab (Join-Path $outputVocab "vocab.json")'));
assert.ok(builder.includes('Copy-Item -Force $catalog (Join-Path $outputVocab "catalog.json")'));
assert.ok(builder.indexOf('Copy-Item -Force $exportedVocab (Join-Path $outputVocab "vocab.json")') < builder.indexOf('& $exe --boot'));
assert.ok(builder.indexOf('Copy-Item -Force $catalog (Join-Path $outputVocab "catalog.json")') < builder.indexOf('& $exe --boot'));
assert.ok(builder.includes('--out $obsReport'));
assert.ok(builder.includes('$failedObsCases = @($obsResult.cases | Where-Object { -not $_.Ok })'));
assert.ok(builder.includes('failed cases: {1}'));


assert.ok(builder.includes('hostGameDir = (Join-Path $hostRoot "game")'));
assert.ok(builder.includes('dotnetRoot = (Split-Path -Parent $DotnetExe)'));
assert.ok(builder.includes('$profilePath = Join-Path (Split-Path -Parent $OutputDir) "reliquary-profile.json"'));
assert.ok(builder.includes('Set-Content -LiteralPath $profilePath'));
const profileWriteIndex = builder.indexOf('Set-Content -LiteralPath $profilePath');
const postProfileVerifyIndex = builder.indexOf('& $packagedExe --verify-dist --game-dir (Join-Path $hostRoot "game")', profileWriteIndex);
assert.ok(profileWriteIndex >= 0 && postProfileVerifyIndex > profileWriteIndex, 'the packaged host must pass dist verification after writing the adjacent Reliquary profile');
assert.ok(manager.includes("join(dirname(directory), 'reliquary-profile.json')"));
assert.ok(manager.includes("join(directory, 'reliquary-profile.json')"), 'legacy in-directory profiles remain readable during upgrade');
assert.ok(hostClient.includes("'--verbose'"));
assert.ok(hostClient.includes('this.stderrTail = (this.stderrTail + text +'));
assert.ok(hostClient.includes("const diagnostic = this.stderrTail.trim()"));
assert.ok(bootstrap.includes('Python 3.14.11'));
assert.ok(bootstrap.includes('https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip'));
assert.ok(!bootstrap.includes('3.13.17/python-3.14.11'));
assert.ok(bootstrap.includes('52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964'));
assert.ok(bootstrap.includes('dotnet-install.ps1'));

const lock = JSON.parse(await read('package-lock.json'));
assert.equal(lock.version, pkg.version, 'package-lock version must match package.json');
assert.equal(lock.packages[''].version, pkg.version, 'root lockfile package version must match package.json');

console.log('SpireNet dashboard, managed setup, game-profile, worker-launch and installer-payload checks passed.');
