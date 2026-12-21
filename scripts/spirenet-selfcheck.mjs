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
assert.equal(pkg.version, '0.10.28', 'app version should be bumped for the SpireNet tab and managed setup');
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

const [main, preload, shared, titleBar, app, page, manager, hostClient, builder, bootstrap] = await Promise.all([
  read('src/main/index.ts'),
  read('src/preload/index.ts'),
  read('src/shared/types.ts'),
  read('src/renderer/src/dashboard/TitleBar.tsx'),
  read('src/renderer/src/App.tsx'),
  read('src/renderer/src/dashboard/SpireNet.tsx'),
  read('src/main/headless/SpireNetManager.ts'),
  read('src/main/headless/SpireNetHostClient.ts'),
  read('scripts/build-headless-host.ps1'),
  read('scripts/setup-spirenet.ps1')
]);

assert.match(titleBar, /id: 'spirenet', label: 'SpireNet', to: '\\/spirenet'/);
assert.match(app, /path: '\\/spirenet'/);
assert.match(app, /component: SpireNet/);
assert.match(page, /Installation and connection/);
assert.match(page, /Combat verification/);
assert.match(page, /Choose game folder/);
assert.match(page, /Install SpireNet/);
assert.match(shared, /export interface SpireNetRuntimeState/);
assert.match(shared, /SpireNetInstall: 'spectra:spirenet-install'/);
assert.match(shared, /spireNetChooseGameDirectory\\(\\): Promise<SpireNetRuntimeState>/);
assert.match(preload, /spireNetInstall\\(\\): Promise<SpireNetRuntimeState>/);
assert.match(preload, /onSpireNetStatus/);
assert.match(main, /new SpireNetManager\\(/);
assert.match(main, /await spireNetManager\\.initialize\\(\\)/);
assert.match(main, /gameDirectory,/);
assert.match(main, /dotnetRoot: spireNetManager\\.dotnetRoot/);
assert.match(manager, /https:\\/\\/github\\.com\\/YuuLuo\\/spirenet/);
assert.match(manager, /'v0\\.115\\.0'/);
assert.match(manager, /'v0\\.111\\.1'/);
assert.match(hostClient, /'--game-dir', this\\.gameDirectory/);
assert.match(hostClient, /env\\.DOTNET_ROOT = this\\.dotnetRoot/);
assert.match(builder, /localization bundle profile/);
assert.match(builder, /hostGameDir = \\(Join-Path \\$hostRoot "game"\\)/);
assert.match(builder, /dotnetRoot = \\(Split-Path -Parent \\$DotnetExe\\)/);
assert.match(bootstrap, /Python 3\\.14\\.11/);
assert.match(bootstrap, /52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964/);
assert.match(bootstrap, /dotnet-install\\.ps1/);

const lock = JSON.parse(await read('package-lock.json'));
assert.equal(lock.version, pkg.version, 'package-lock version must match package.json');
assert.equal(lock.packages[''].version, pkg.version, 'root lockfile package version must match package.json');

console.log('SpireNet dashboard, managed setup, game-profile, worker-launch and installer-payload checks passed.');
