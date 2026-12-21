/**
 * Deterministic self-check for the live StS2 CombatReplayWriter reader.
 *
 * Uses fake Scry objects to verify CLR field access, replay ordering, delta
 * cursors, replacement detection, unstable-list retry, and fail-closed reads.
 *
 *   npm run scry:replay:selfcheck
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
    'export { runCurrentRunSaveReaderTests } from ' + JSON.stringify(join(repo, 'src/main/scry/currentRunSaveReader.test.ts').replace(/\\/g, '/')) + '\n',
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

  const readerSource = await readFile(join(repo, 'src/main/scry/readers.ts'), 'utf8');
  const modelSource = await readFile(join(repo, 'src/main/scry/models.ts'), 'utf8');
  const watchlistSource = await readFile(join(repo, 'src/renderer/src/overlays/sts2/WatchlistPanel.tsx'), 'utf8');

  if (readerSource.includes('room._visuals.CombatState.Enemies') ||
      modelSource.includes('get Enemies(): List<Creature>')) {
    throw new Error('Scry enemy reader still depends on the nonexistent CombatState.Enemies member.');
  }
  if (!readerSource.includes('room._visuals.CombatState._enemies') ||
      !modelSource.includes("get _enemies(): List<Creature>")) {
    throw new Error('Scry enemy reader must use the ordered CombatState._enemies backing list.');
  }
  if (!readerSource.includes('const enemyNodes = room.getEnemyNCreatures()') ||
      !readerSource.includes('candidate.Entity.baseAddress === entity.baseAddress')) {
    throw new Error('Scry enemy reader must match ordered creature models to live NCreature intent nodes.');
  }
  if (!watchlistSource.includes("reliquary.run-intelligence.collapsed.v1") ||
      !watchlistSource.includes('useState(initialCollapsed)') ||
      !watchlistSource.includes('localStorage.setItem(PANEL_COLLAPSE_STORAGE_KEY')) {
    throw new Error('Card synergy panel collapse state is not persisted across overlay remounts.');
  }

  const tests = await import(pathToFileURL(outFile).href);
  tests.runCombatReplayTests();
  await tests.runCurrentRunSaveReaderTests();
  console.log('Scry enemy-reader and card-synergy persistence checks passed; 2 replay/live-save self-check groups passed.');
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
} finally {
  await rm(outDir, { recursive: true, force: true });
}
