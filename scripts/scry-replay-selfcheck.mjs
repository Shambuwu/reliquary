/**
 * Deterministic self-check for the live StS2 CombatReplayWriter reader.
 *
 * Uses fake Scry objects to verify CLR field access, replay ordering, delta
 * cursors, replacement detection, unstable-list retry, and fail-closed reads.
 *
 *   npm run scry:replay:selfcheck
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);
const outDir = await mkdtemp(join(tmpdir(), 'scry-replay-selfcheck-'));
const entry = join(outDir, 'entry.ts');
const outFile = join(outDir, 'scry-replay-selfcheck.mjs');

try {
  let build;
  try {
    ({ build } = await import('esbuild'));
  } catch {
    console.error('esbuild not found. Run npm install first; Vite supplies this dependency.');
    process.exitCode = 2;
    process.exit();
  }

  const test = join(repo, 'src/main/scry/replay.test.ts').replace(/\\/g, '/');
  await writeFile(
    entry,
    'export { runCombatReplayTests } from ' + JSON.stringify(test) + '\n' +
    'export { runCurrentRunSaveReaderTests } from ' + JSON.stringify(join(repo, 'src/main/scry/currentRunSaveReader.test.ts').replace(/\\/g, '/')) + '\n' +
    'export { runNativeCheckpointTests } from ' + JSON.stringify(join(repo, 'src/main/scry/nativeCheckpoint.test.ts').replace(/\\/g, '/')) + '\n',
    'utf8'
  );
  await build({
    entryPoints: [entry],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    logLevel: 'warning'
  });

  const tests = await import(pathToFileURL(outFile).href);
  tests.runCombatReplayTests();
  await tests.runCurrentRunSaveReaderTests();
  tests.runNativeCheckpointTests();
  console.log('3 Scry combat replay, live-save and native checkpoint self-check groups passed.');
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
} finally {
  await rm(outDir, { recursive: true, force: true });
}
