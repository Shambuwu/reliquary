/**
 * Source-level regression guard for the live Scry enemy reader and overlay state.
 *
 * The game-backed enemy list is validated against SpireNet v1.1's
 * CombatHandler source contract. This check is intentionally independent of
 * the legacy replay fixture tests.
 *
 *   npm run scry:reader:selfcheck
 */
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);

const [readerSource, modelSource, watchlistSource] = await Promise.all([
  readFile(join(repo, 'src/main/scry/readers.ts'), 'utf8'),
  readFile(join(repo, 'src/main/scry/models.ts'), 'utf8'),
  readFile(join(repo, 'src/renderer/src/overlays/sts2/WatchlistPanel.tsx'), 'utf8')
]);

if (readerSource.includes('room._visuals.CombatState.Enemies') ||
    modelSource.includes('get Enemies(): List<Creature>')) {
  throw new Error('Scry enemy reader still depends on the nonexistent CombatState.Enemies member.');
}
if (!readerSource.includes('room._visuals.CombatState._enemies') ||
    !modelSource.includes("get _enemies(): List<Creature>") ||
    !modelSource.includes("this.field('_enemies')")) {
  throw new Error('Scry enemy reader must use a CLR field read for the ordered CombatState._enemies backing list.');
}
if (!readerSource.includes('const enemyNodes = room.getEnemyNCreatures()') ||
    !readerSource.includes('candidate.Entity.baseAddress === entity.baseAddress')) {
  throw new Error('Scry enemy reader must match ordered creature models to live NCreature intent nodes.');
}
if (!watchlistSource.includes('reliquary.run-intelligence.collapsed.v1') ||
    !watchlistSource.includes('useState(initialCollapsed)') ||
    !watchlistSource.includes('localStorage.setItem(PANEL_COLLAPSE_STORAGE_KEY')) {
  throw new Error('Card synergy panel collapse state is not persisted across overlay remounts.');
}

console.log('Scry enemy-reader and card-synergy persistence checks passed.');
