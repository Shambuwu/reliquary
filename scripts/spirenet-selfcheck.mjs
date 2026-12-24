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
assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'app version must be a valid semantic version');
assert.equal(JSON.parse(await read('package-lock.json')).version, pkg.version, 'root lockfile version must match package.json');
assert.equal(JSON.parse(await read('package-lock.json')).packages[''].version, pkg.version, 'root lockfile package version must match package.json');
const extraResources = pkg.build.extraResources ?? [];
const packaged = new Map(extraResources.map((item) => [item.to, item.from]));
const requiredResources = [
  ['SpireNetSetup/scripts/build-headless-host.ps1', 'scripts/build-headless-host.ps1'],
  ['SpireNetSetup/scripts/setup-spirenet.ps1', 'scripts/setup-spirenet.ps1'],
  ['SpireNetSetup/scripts/patch-spirenet-v111-compat.ps1', 'scripts/patch-spirenet-v111-compat.ps1'],
  ['SpireNetSetup/scripts/patch-spirenet-v115-compat.ps1', 'scripts/patch-spirenet-v115-compat.ps1'],
  ['SpireNetSetup/scripts/patch-spirenet-v115-compat-v22.ps1', 'scripts/patch-spirenet-v115-compat-v22.ps1'],
  ['SpireNetSetup/scripts/sync-spireadvisor-hostsrc-v19.ps1', 'scripts/sync-spireadvisor-hostsrc-v19.ps1'],
  ['SpireNetSetup/scripts/patch-spirenet-shadow-replay.ps1', 'scripts/patch-spirenet-shadow-replay.ps1'],
  ['SpireNetSetup/scripts/patch-spirenet-shadow-replay-v22.ps1', 'scripts/patch-spirenet-shadow-replay-v22.ps1'],
  ['SpireNetSetup/headless/spirenet-patches', 'headless/spirenet-patches']
];
for (const [destination, source] of requiredResources) {
  assert.equal(packaged.get(destination), source, 'electron-builder must package ' + source + ' as ' + destination);
  await exists(source);
}

const v115Compat = await read('scripts/patch-spirenet-v115-compat.ps1');
const v115CompatV22 = await read('scripts/patch-spirenet-v115-compat-v22.ps1');
const shadowReplayV22 = await read('scripts/patch-spirenet-shadow-replay-v22.ps1');
const patchSelfcheck = await read('scripts/spirenet-patch-selfcheck.ps1');
const advisorHostSync = await read('scripts/sync-spireadvisor-hostsrc-v19.ps1');
const headlessHostBuild = await read('scripts/build-headless-host.ps1');
assert.ok(headlessHostBuild.includes('$policyVocab = Join-Path $PolicyDir "vocab"'), 'SpireAdvisor runtime vocab must be installed at PolicyDir/vocab');
assert.ok(headlessHostBuild.includes('$serverRemovalRatings.vocab_hash -ne $serverPolicyCatalog.vocab_hash'), 'policy removal-ratings hash must be checked against the policy catalog hash');
assert.ok(!headlessHostBuild.includes('$runtimeRemovalRatingsPath'), 'builder must not add sidecars to the immutable SpireNet host dist');
const installBootstrapSmoke = await read('scripts/spirenet-install-bootstrap-smoke.ps1');
const installFullSmoke = await read('scripts/spirenet-install-full-smoke.ps1');
const fixturePackager = await read('scripts/create-sts2-beta-ci-fixture.ps1');
const buildWorkflow = await read('.github/workflows/build.yml');
assert.ok(v115CompatV22.includes('395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0'));
assert.ok(v115CompatV22.includes('ExpectedBundleSha256 = "__BUNDLE_SHA256__"'));
assert.ok(v115CompatV22.includes('GetProgressRunCount(p)'));
assert.ok(v115CompatV22.includes('cb._triggeredCompletions.Contains(MegaCrit.Sts2.Core.Commands.MelodyCmd.Walk(cb.Owner, null).Resets)'));
assert.ok(v115CompatV22.includes('baton._triggeredCompletions.Add(MegaCrit.Sts2.Core.Commands.MelodyCmd.Walk(ctx.LocalPlayer, null).Resets)'));
assert.ok(v115CompatV22.includes('l.Vocab.Hash == -2099757099'));
assert.ok(v115CompatV22.includes('l.CatalogHash == -1799481386'));
assert.ok(v115CompatV22.includes('MelodyCmd.HasChoMelody(player) || MelodyCmd.HasKiMelody(player)'));
assert.ok(v115CompatV22.includes('var_name/TunePower'));
assert.ok(v115CompatV22.includes('("PlayerOdds", new[] { "EncodeCalc6r6Run" }),'));
assert.ok(v115CompatV22.includes('v0.115.0 public reward-odds audit allowance'));
assert.ok(v115CompatV22.includes('unexpectedUnknownNames.Count == 0'));
assert.ok(v115CompatV22.includes('ValueProp.IsAoe'));
assert.ok(v115CompatV22.includes('effectiveTarget != null'));
assert.ok(v115CompatV22.includes('TWIN_SHOT (14x2): expected FOE.DMG_REACHABLE=28'));
assert.ok(shadowReplayV22.includes('mode is not ("fight" or "verify_only" or "decision")'));
assert.ok(shadowReplayV22.includes('["policy_history"] = driver.PolicyHistory'));
assert.ok(shadowReplayV22.includes('ShadowReplayMapping.NextRelevantEvent'));
assert.ok(shadowReplayV22.includes('ShadowLiveStateMatcher.Compare'));
assert.ok(patchSelfcheck.includes('SpireNet v2.2'));
assert.ok(v115Compat.includes('SpireHost.Boot.GameAssemblies.Sts2Sha256'));
assert.ok(v115Compat.includes('Options.ExactGameCalls = true;'));
assert.ok(v115Compat.includes('395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0'));

assert.ok(v115Compat.includes('localization-managed-tables'));
assert.ok(v115Compat.includes("selected game's locally extracted English bundle"));
assert.ok(v115Compat.includes('CreatureCmd+<Kill>d__20::MoveNext'));

const replayReaders = await read('src/main/scry/readers.ts');
const readerProcess = await read('src/main/scry/readerProcess.ts');
const [main, preload, shared, titleBar, app, page, manager, modelLibrary, hostClient, policyRuntime, builder, bootstrap, combatAdvisor, sts2Overlay, watchlistPanel, scryProvider, planner, decisionSnapshot] = await Promise.all([
  read('src/main/index.ts'),
  read('src/preload/index.ts'),
  read('src/shared/types.ts'),
  read('src/renderer/src/dashboard/TitleBar.tsx'),
  read('src/renderer/src/App.tsx'),
  read('src/renderer/src/dashboard/SpireNet.tsx'),
  read('src/main/headless/SpireNetManager.ts'),
  read('src/main/headless/SpireNetModelLibrary.ts'),
  read('src/main/headless/SpireNetHostClient.ts'),
  read('src/main/headless/SpireAdvisorRuntime.ts'),
  read('scripts/build-headless-host.ps1'),
  read('scripts/setup-spirenet.ps1'),
  read('src/renderer/src/overlays/sts2/CombatAdvisor.tsx'),
  read('src/renderer/src/overlays/sts2/Sts2Overlay.tsx'),
  read('src/renderer/src/overlays/sts2/WatchlistPanel.tsx'),
  read('src/main/scry/provider.ts'),
  read('src/main/headless/CombatSearchPlanner.ts'),
  read('headless/spirenet-patches/ShadowDecisionSnapshot.cs')
]);

assert.ok(decisionSnapshot.includes('["local_cost_state"] = CaptureLocalCostState(card.EnergyCost)'),
  'same current cost with different modifier lifetime must enter the serialized decision identity');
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
assert.ok(manager.includes("return join(this.policyDirectory, 'vocab')"), 'SpireAdvisor must receive the policy vocabulary directory outside the immutable host dist');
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
assert.ok(main.includes('privateMultiplayer ? 1 : workers')&&hostClient.includes('PRIORITY_BELOW_NORMAL')&&hostClient.includes("DOTNET_PROCESSOR_COUNT='1'"),'one low-priority co-op worker with runtime parallelism hint');
assert.ok(main.includes('settingsStore?.get().enableCombatAdvisor!==true) return')&&main.includes('if(!next.enableCombatAdvisor)stopAdvisorComputation()'),'disabled advisor must not launch engine tasks and must dispose current workers');
assert.ok(main.includes('setCoopComputeBusy(true)')&&main.includes('setCoopComputeBusy(false)')&&readerProcess.includes('!coopComputeBusy')&&readerProcess.includes('if(coopComputeBusy)snapshotBridge.pauseCapture()'),'co-op replay and fallback snapshot calculation do not overlap');
assert.ok(combatAdvisor.includes('MultiplayerOptions')&&combatAdvisor.includes('not a sequence'),'co-op visual parity without fake turn sequence');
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
assert.ok(replayReaders.includes('export function readCombatReplayFence'), 'reader must expose a replay mutation fence');
assert.ok(replayReaders.includes('export function resetCombatReplayReadCursor'), 'reader must reset the replay cursor after rejecting a torn poll');
const replayFenceBeforeIndex = readerProcess.indexOf('const replayFenceBefore = safe(() => readCombatReplayFence(context), null)');
const replayFenceAfterIndex = readerProcess.indexOf('const replayFenceAfter = safe(() => readCombatReplayFence(context), null)');
const replayFenceRejectIndex = readerProcess.indexOf('resetCombatReplayReadCursor()', replayFenceAfterIndex);
assert.ok(replayFenceBeforeIndex >= 0 && replayFenceAfterIndex > replayFenceBeforeIndex, 'raw reads must be bracketed by replay fences');
assert.ok(replayFenceRejectIndex > replayFenceAfterIndex, 'a cross-tick raw/replay poll must be rejected and its replay cursor reset');

assert.ok(scryProvider.includes('interface RawCombatReplayTap'), 'provider must expose a replay checkpoint paired with a raw poll');
assert.ok(scryProvider.includes('const replayState = this.replayAccumulator.current'), 'raw poll must capture the accumulated replay state synchronously');
assert.ok(scryProvider.includes('save: this.currentRunSave'), 'raw poll must carry the save matched to its replay checkpoint');
assert.match(scryProvider, /this\.cb\.onRaw\?\.\([\s\S]*?ctx,\s*replayCheckpoint\s*\)/, 'raw callback must receive the poll-paired replay checkpoint');
assert.ok(main.includes('onRaw: (raw: RawSnapshot, ctx: RawTapContext, replayCheckpoint)'), 'main must consume the replay checkpoint paired with each raw poll');
assert.ok(main.includes('latestLiveCombatCheckpoint = replayCheckpoint'), 'verification must use the replay checkpoint from the same raw poll');
assert.ok(main.includes('currentHeadlessRevisionKey'));
const combatReplayStart = main.indexOf('onCombatReplay: (replay, save) => {');
const combatReplayEnd = main.indexOf('// The journal\'s real input:', combatReplayStart);
assert.ok(combatReplayStart >= 0 && combatReplayEnd > combatReplayStart, 'combat replay callback must remain present');
const combatReplayCallback = main.slice(combatReplayStart, combatReplayEnd);
assert.ok(!combatReplayCallback.includes('tryVerifyLatestCombat('), 'replay callback must not verify against the previous poll snapshot');
const rawCallbackStart = main.indexOf('onRaw: (raw: RawSnapshot, ctx: RawTapContext, replayCheckpoint) => {');
const rawCallbackEnd = main.indexOf('onRawSignal:', rawCallbackStart);
assert.ok(rawCallbackStart >= 0 && rawCallbackEnd > rawCallbackStart, 'raw poll callback must remain present');
const rawCallback = main.slice(rawCallbackStart, rawCallbackEnd);
const rawInstallIndex = rawCallback.indexOf('latestRawCombatSnapshot = replayCheckpoint?.verifiedCoopReplay');
assert.match(rawCallback, /latestRawCombatSnapshot = replayCheckpoint\?\.verifiedCoopReplay\s*\? \{\.\.\.raw,combatReplay:replayCheckpoint\.verifiedCoopReplay\} : raw/, 'only this poll’s private validated replay may replace its raw replay');
assert.ok(rawCallback.includes('recorder?.observe(raw, ctx)'), 'journal must continue receiving the unmodified raw snapshot');
const rawVerifyIndex = rawCallback.indexOf('tryVerifyLatestCombat(ctx.seq)');
assert.ok(rawInstallIndex >= 0 && rawVerifyIndex > rawInstallIndex, 'live verification must run only after the current raw poll is installed');
assert.ok(main.includes('headlessStabilityCandidatePolls < 2'), 'policy inference must wait for two stable raw polls');
assert.ok(main.includes('pendingHeadlessAttemptKey'));
assert.ok(main.includes("import { SpireAdvisorRuntime, type SpireAdvisorInference }"));
assert.ok(policyRuntime.includes('async disposeAndWait()'), 'SpireAdvisor shutdown must wait for the Windows process tree to exit');
assert.ok((await read('src/main/headless/stopProcess.ts')).includes("spawn('taskkill.exe'"), 'SpireAdvisor shutdown must terminate Python descendants as well as the PowerShell launcher');
assert.ok(main.includes('await disposeSpireAdvisorRuntimeAndWait()'), 'setup must await policy server shutdown before replacing policy files');
assert.ok(main.includes('policyRuntime.inferReplay('));
assert.ok(main.includes('buildPolicyAdvisorUpdate('));
assert.ok(main.includes('policyWinProbability: inference.pwin'));
assert.ok(!main.includes('searchCombatWithSpireNet'));
assert.ok(!main.includes("from './headless/CombatSearchPlanner'"));
assert.ok(modelLibrary.includes("const RELEASE = 'v2.2'"));
assert.ok(hostClient.includes('policy_history?: SpireAdvisorHistoryFrame[]'));
assert.ok(hostClient.includes('trailing_obs?: string'));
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
assert.ok(builder.includes('$sourceTag = "v1.1"'));
assert.ok(builder.includes('$sourceTag = "v2.2"'));
assert.ok(builder.includes('$archiveUrl = "https://github.com/YuuLuo/spirenet/archive/refs/tags/" + $sourceTag + ".zip"'));
assert.ok(builder.includes('$gameCompatPatchName = "patch-spirenet-v115-compat-v22.ps1"'));
assert.ok(builder.includes('$shadowReplayPatchName = "patch-spirenet-shadow-replay-v22.ps1"'));
assert.ok(builder.includes('$advisorCommit = "e4e55d5c72b6e3ef425ffd2249d6d971ad799e6a"'));
assert.ok(builder.includes('$advisorHostSrc = Join-Path $advisorSource.FullName "mod\\HostSrc"'));
assert.ok(builder.includes('& $syncHostSrc -HostRoot $hostRoot -AdvisorHostSrc $advisorHostSrc'));
assert.ok(builder.includes('Reuse the already downloaded, commit-pinned source used for HostSrc synchronization'));
assert.ok(advisorHostSync.includes('SOURCES.sha256'));
assert.ok(advisorHostSync.includes('immutable commit SHA'));
assert.ok(advisorHostSync.includes('manifest'));
assert.ok(advisorHostSync.includes('allowlist of exactly which shared HostSrc files'));
assert.ok(advisorHostSync.includes('SpireAdvisor HostSrc file was not copied'));
assert.ok(advisorHostSync.includes('SPIREADVISOR_HOSTSRC_SYNCED:'));
assert.ok(installBootstrapSmoke.includes('setup-spirenet.ps1'));
assert.ok(installBootstrapSmoke.includes('PROGRESS:40:Preparing the game-specific SpireNet host'));
assert.ok(installBootstrapSmoke.includes("Unsupported STS2 host profile 'v-test-bootstrap'"));
assert.ok(buildWorkflow.includes('actions/setup-dotnet@v4'));
assert.ok(buildWorkflow.includes('dotnet-version: 9.0.x'));
assert.ok(buildWorkflow.includes('actions/setup-python@v5'));
assert.ok(buildWorkflow.includes('python-version: 3.14.11'));
assert.ok(buildWorkflow.includes('SpireNet Windows setup bootstrap smoke test'));
assert.ok(bootstrap.includes("version = '9.0.100'"));
assert.ok(bootstrap.includes("rollForward = 'latestFeature'"));
assert.ok(installFullSmoke.includes('STS2_BETA_ARCHIVE_URL'));
assert.ok(installFullSmoke.includes('STS2_BETA_ARCHIVE_SHA256'));
assert.ok(installFullSmoke.includes('SpireHost.exe'));
assert.ok(installFullSmoke.includes('obs-selftest.json'));
assert.ok(installFullSmoke.includes('start_server.ps1'));
assert.ok(fixturePackager.includes('395dc11003ea6abed934d9ce13cec62c151715b30399a0d7805978a4e3bdbbf0'));
assert.ok(fixturePackager.includes('SlayTheSpire2.pck'));
assert.ok(fixturePackager.includes('Sentry.Godot.dll'));
assert.ok(buildWorkflow.includes('SpireNet full beta installation smoke test'));
assert.ok(buildWorkflow.includes('secrets.STS2_BETA_ARCHIVE_URL'));
assert.ok(buildWorkflow.includes('secrets.STS2_BETA_ARCHIVE_SHA256'));

assert.ok(builder.includes('Copy-Item -Recurse -Force $serverSource (Join-Path $PolicyDir "server")'));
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
assert.ok(builder.includes('& $exe --export-vocab $vocabExport --fresh'));
assert.ok(builder.includes('$policyCatalogData.vocab_hash -ne -2099757099'));
assert.ok(builder.includes('$advisorCatalogSource = Join-Path $advisorSource.FullName "vocab\\catalog.json"'));
assert.ok(builder.includes('$advisorCatalogData.vocab_hash -ne -2099757099'));
assert.ok(builder.includes('$advisorCatalogData.game_version -ne "v0.114.0"'));
assert.ok(builder.includes('Copy-Item -Force $advisorCatalogSource (Join-Path $hostRoot "vocab\\catalog.json")'));
assert.ok(builder.includes('Copy-Item -Force $vocabFile (Join-Path $outputVocab "vocab.json")'));
assert.ok(builder.includes('Copy-Item -Force (Join-Path $hostRoot "vocab\\catalog.json") (Join-Path $outputVocab "catalog.json")'));
assert.ok(builder.includes('$advisorRemovalRatingsSource = Join-Path $advisorSource.FullName "vocab\\\\removal-ratings.json"'));
assert.ok(builder.includes('Copy-Item -Force $advisorRemovalRatingsSource (Join-Path $outputVocab "removal-ratings.json")'));
assert.ok(builder.includes('$outputRemovalRatingsData.vocab_hash -ne $outputCatalogData.vocab_hash'));
assert.ok(builder.includes('checkpoint vocabulary/catalog/removal-ratings bundle is inconsistent'));
assert.ok(builder.includes('# Reuse the already downloaded, commit-pinned source used for its catalog.'));
assert.ok(builder.includes('$policyVocab = Join-Path $PolicyDir "vocab"'));
assert.ok(builder.includes('Copy-Item -Force $advisorRemovalRatingsSource (Join-Path $policyVocab "removal-ratings.json")'));
assert.ok(installFullSmoke.includes('vocab\\removal-ratings.json'));
assert.ok(builder.includes('$serverRemovalRatings.vocab_hash -ne -2099757099'));
assert.ok(builder.includes('The SpireAdvisor server removal-ratings sidecar does not match'));

assert.ok(builder.includes('SpireNet v2.2 checkpoint vocabulary/catalog contract changed'));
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

assert.ok(policyRuntime.includes("'-ModelsDir', this.modelsDirectory"));
assert.ok(policyRuntime.includes("'-VocabDir', this.vocabDirectory"));
assert.ok(policyRuntime.includes("'-NoUxGuard'"));
assert.ok(policyRuntime.includes("op: 'reset'"));
assert.ok(policyRuntime.includes('prev_action: previousAction'));
assert.ok(policyRuntime.includes('reset_flags: resetFlags'));
assert.ok(combatAdvisor.includes('Predicted P(win):'));
assert.ok(shared.includes("confidence: 'policy' | 'approximate' | 'uncertain' | null"));

const lock = JSON.parse(await read('package-lock.json'));
assert.equal(lock.version, pkg.version, 'package-lock version must match package.json');
assert.equal(lock.packages[''].version, pkg.version, 'root lockfile package version must match package.json');

console.log('SpireNet dashboard, managed setup, game-profile, worker-launch and installer-payload checks passed.');

assert.ok(shadowReplayV22.includes('ShadowDecisionSnapshot.Fingerprint(decision.Actions[row], ctx)'));
assert.ok(shadowReplayV22.includes('["branch_depth"] = driver.BranchDepth'));
assert.ok(main.includes('await planTurn('));
assert.ok(main.includes('if (attemptKey === lastHeadlessAttemptKey &&'));
assert.ok(main.includes('Promise.allSettled([...workers, flush])'));
assert.ok(combatAdvisor.includes('Other plays'));
await import('./policy-turn-selfcheck.mjs');

await import('./policy-preview-selfcheck.mjs');

const { checkSeatPolicy } = await import('./host-seat-policy-selfcheck.mjs');
await checkSeatPolicy(decisionSnapshot);
const {checkMultiplayerPrefix} = await import('./host-multiplayer-prefix-selfcheck.mjs'); await checkMultiplayerPrefix();
await import('./multiplayer-advisor-selfcheck.mjs');

const { researchLosslessSnapshot } = await import('./lossless-snapshot-research.mjs')
await researchLosslessSnapshot()
const { checkWindowsSnapshotIntegration } = await import('./coop-snapshot-integration-selfcheck.mjs')
await checkWindowsSnapshotIntegration()
