/**
 * Regression guard for the live Scry enemy reader and overlay persistence.
 *
 * The native DotNetCore object contract exposes get(), not getFieldValue().
 * Exercise ScryObject + List against that contract so an unsupported native
 * method cannot pass on a source-string check alone.
 *
 *   npm run scry:reader:selfcheck
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const here = dirname(fileURLToPath(import.meta.url));
const repo = dirname(here);

const [readerSource, modelSource, scryObjectSource, godotSource, watchlistSource] = await Promise.all([
  readFile(join(repo, 'src/main/scry/readers.ts'), 'utf8'),
  readFile(join(repo, 'src/main/scry/models.ts'), 'utf8'),
  readFile(join(repo, 'src/main/scry/scryObject.ts'), 'utf8'),
  readFile(join(repo, 'src/main/scry/godot.ts'), 'utf8'),
  readFile(join(repo, 'src/renderer/src/overlays/sts2/WatchlistPanel.tsx'), 'utf8')
]);

if (readerSource.includes('room._visuals.CombatState.Enemies') ||
    modelSource.includes('get Enemies(): List<Creature>')) {
  throw new Error('Scry enemy reader still depends on the nonexistent CombatState.Enemies member.');
}
if (scryObjectSource.includes('this.obj.getFieldValue') || godotSource.includes('this.obj.getFieldValue')) {
  throw new Error('Scry reader must not call getFieldValue(), which the native binding does not expose.');
}
if (!readerSource.includes('room._visuals.CombatState._enemies') ||
    !modelSource.includes('get _enemies(): List<Creature>') ||
    !modelSource.includes("return new List(this.object('_enemies'), Creature)") ||
    modelSource.includes("this.field('_enemies')")) {
  throw new Error('CombatState._enemies must be read through the supported Scry get()/object() path.');
}
if (!readerSource.includes('const enemyNodes = room.getEnemyNCreatures()') ||
    !readerSource.includes('candidate.Entity.baseAddress === entity.baseAddress')) {
  throw new Error('Scry enemy reader must match ordered creature models to live NCreature intent nodes.');
}

if (!readerSource.includes('modelId = entity.Monster!.Id.Entry') ||
    readerSource.includes('modelId = entity.ModelId.Entry')) {
  throw new Error('Enemy identity must be read from Creature.Monster.Id.Entry, not the computed Creature.ModelId getter.');
}
if (!readerSource.includes('Creature.Monster.Id.Entry is unreadable:') ||
    !readerSource.includes('reportEnemyIdentityDiagnostic(identityKey, null)')) {
  throw new Error('Enemy identity failures must have deduplicated diagnostics and clear after recovery.');
}

const playerModelStart = modelSource.indexOf('export class Player extends ScryObject');
const playerModelEnd = modelSource.indexOf('export class MoveState', playerModelStart);
const playerModelSource = playerModelStart >= 0 && playerModelEnd > playerModelStart
  ? modelSource.slice(playerModelStart, playerModelEnd)
  : '';
if (!/get Relics\(\): List<RelicModel> \{\r?\n\s*return new List\(this\.object\('_relics'\), RelicModel\)/.test(playerModelSource) ||
    !/get PotionSlots\(\): List<PotionModel> \{\r?\n\s*return new List\(this\.object\('_potionSlots'\), PotionModel\)/.test(playerModelSource) ||
    playerModelSource.includes("this.object('Relics')") ||
    playerModelSource.includes("this.object('PotionSlots')")) {
  throw new Error('Scry Player inventory reader must use the game Player backing fields _relics and _potionSlots.');
}

const relicModelStart = modelSource.indexOf('export class RelicModel extends AbstractModel');
const relicModelEnd = modelSource.indexOf('export class PotionModel', relicModelStart);
const relicModelSource = relicModelStart >= 0 && relicModelEnd > relicModelStart
  ? modelSource.slice(relicModelStart, relicModelEnd)
  : '';
if (!/get Status\(\): number \{\r?\n\s*return this\.number\('_status'\) as number/.test(relicModelSource) ||
    relicModelSource.includes("this.number('Status')")) {
  throw new Error('Scry RelicModel.Status reader must use the private _status backing field.');
}

if (!/get IsWax\(\): boolean \{\r?\n\s*return this\.boolean\('_isWax'\) as boolean/.test(relicModelSource) ||
    !/get IsMelted\(\): boolean \{\r?\n\s*return this\.boolean\('_isMelted'\) as boolean/.test(relicModelSource) ||
    relicModelSource.includes("this.boolean('IsWax')") ||
    relicModelSource.includes("this.boolean('IsMelted')")) {
  throw new Error('Scry RelicModel wax and melted readers must use _isWax and _isMelted backing fields.');
}

const powerModelStart = modelSource.indexOf('export class CombatPowerModel extends AbstractModel')
const powerModelEnd = modelSource.indexOf('export class RelicModel', powerModelStart)
const powerModelSource = powerModelStart >= 0 && powerModelEnd > powerModelStart
  ? modelSource.slice(powerModelStart, powerModelEnd)
  : ''
if (!powerModelSource.includes("return this.number('_amount') as number") ||
    !powerModelSource.includes("return this.boolean('_skipNextDurationTick') as boolean")) {
  throw new Error('PowerModel wrapper must read its concrete backing fields.')
}
const monsterModelStart = modelSource.indexOf('export class MonsterModel extends AbstractModel')
const monsterModelEnd = modelSource.indexOf('export class Creature', monsterModelStart)
const monsterModelSource = monsterModelStart >= 0 && monsterModelEnd > monsterModelStart
  ? modelSource.slice(monsterModelStart, monsterModelEnd)
  : ''
if (!monsterModelSource.includes("this.object('NextMove')") ||
    !monsterModelSource.includes("this.object('<NextMove>k__BackingField')")) {
  throw new Error('MonsterModel.NextMove must fall back to its generated auto-property backing field.')
}

const localPlayerStart = modelSource.indexOf('export function findLocalPlayer')
const localPlayerEnd = modelSource.indexOf('export interface RunPlayers', localPlayerStart)
const localPlayerSource = localPlayerStart >= 0 && localPlayerEnd > localPlayerStart
  ? modelSource.slice(localPlayerStart, localPlayerEnd)
  : ''
if (!localPlayerSource.includes('playerCount === 1') ||
    !localPlayerSource.includes('localNetId !== null')) {
  throw new Error('Local player fallback must be restricted to a single-player run.')
}

if (!readerSource.includes("power list incomplete: slot ") ||
    !readerSource.includes("power list changed while being read") ||
    !readerSource.includes("reportCombatPowerDiagnostic(label, null)") ||
    !readerSource.includes("skipNextDurationTick: readBoolean(() => power.SkipNextDurationTick)") ||
    !readerSource.includes("const powers = readPowers(creature, 'Player')")) {
  throw new Error('Scry power reader must deduplicate repeated diagnostics and preserve strict list completeness.')
}

if (!readerSource.includes('combat inventory incomplete:') ||
    !readerSource.includes('Player.Relics list access:') ||
    !readerSource.includes('Player.PotionSlots list access:') ||
    !readerSource.includes("'].Status: '") ||
    !readerSource.includes("'].StackCount: '") ||
    !readerSource.includes("'].IsWax: '") ||
    !readerSource.includes("'].IsMelted: '") ||
    !readerSource.includes('PotionSlots[')) {
  throw new Error('Scry combat inventory reader must preserve field-level relic and potion failure diagnostics.');
}
if (!watchlistSource.includes('reliquary.run-intelligence.collapsed.v1') ||
    !watchlistSource.includes('useState(initialCollapsed)') ||
    !watchlistSource.includes('localStorage.setItem(PANEL_COLLAPSE_STORAGE_KEY')) {
  throw new Error('Card synergy panel collapse state is not persisted across overlay remounts.');
}

// Execute the actual ScryObject/List implementation with a minimal native
// wrapper matching DotNetCoreScry: get(), getClassName(), getBaseAddress().
// Deliberately omit getFieldValue(), which the native binding does not expose.
const transpiled = ts.transpileModule(scryObjectSource, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022
  }
}).outputText;
const runtimeModule = { exports: {} };
runInNewContext(transpiled, {
  module: runtimeModule,
  exports: runtimeModule.exports
});
const { ScryObject, List } = runtimeModule.exports;
const enemy = { id: 'enemy-model-1' };
const backingList = {
  get(key) {
    if (key === '_size') return 1;
    if (key === '_version') return 4;
    if (key === '_items') return { length: 1, at: (index) => index === 0 ? enemy : undefined };
    throw new Error(`No such member: ${key}`);
  },
  getClassName: () => 'System.Collections.Generic.List<Creature>',
  getBaseAddress: () => '0x2000'
};
const combatStateNative = {
  get(key) {
    if (key === '_enemies') return backingList;
    throw new Error(`No such member: ${key}`);
  },
  getClassName: () => 'MegaCrit.Sts2.Core.Combat.CombatState',
  getBaseAddress: () => '0x1000'
};
assert.equal(typeof combatStateNative.getFieldValue, 'undefined');
const combatState = new ScryObject(combatStateNative);
const enemies = new List(combatState.object('_enemies'));
assert.equal(enemies.length, 1, 'ordered enemy list size should be readable');
assert.equal(enemies.version, 4, 'ordered enemy list version should be readable');
assert.equal(enemies.at(0)?.id, 'enemy-model-1', 'ordered enemy model should be readable');
assert.equal(combatState.field('_enemies'), backingList, 'field() compatibility helper should use native get() too');

console.log('Scry enemy-reader native get() contract and card-synergy persistence checks passed.');

// Exercise actual model -> pile reader -> headless completeness projection.
const { build } = await import('esbuild');
const bundled = await build({
  stdin: { contents: "export { runCardModifierTests, runCardCostTests, runRegentCardStateTests, runIroncladRelicStateTests, runCardReplayCountTests } from './src/main/scry/cardModifiers.test.ts'; export { runDefectOrbQueueTests } from './src/main/scry/defectOrbQueue.test.ts'; export { runFoolArrowSlotsTests } from './src/main/scry/foolArrowSlots.test.ts'; export { runMapProbeTests } from './src/main/scry/mapProbe.test.ts'", resolveDir: repo, loader: 'ts' },
  bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node20', logLevel: 'warning'
});
const cardTests = { exports: {} };
runInNewContext(bundled.outputFiles[0].text, { module: cardTests, exports: cardTests.exports, require, console, process });
cardTests.exports.runCardModifierTests();
cardTests.exports.runMapProbeTests();

const costFixtures = cardTests.exports.runCardCostTests();
const regentFixtures = cardTests.exports.runRegentCardStateTests();
const ironcladRelicFixtures = cardTests.exports.runIroncladRelicStateTests();
// Bind source-grounded cost fixtures to both production host parity endpoints.
for (const file of ['ShadowLiveStateMatcher.cs', 'ShadowDecisionSnapshot.cs']) {
  const source = await readFile(join(repo, 'headless/spirenet-patches', file), 'utf8');
  assert.ok(source.includes('Math.Max(0, (int)card.EnergyCost.GetWithModifiers(CostModifiers.Local))'), file);
  assert.ok(!source.includes('GetWithModifiers(CostModifiers.None)'), file + ' must include local modifiers');
}

const { checkHostCardCosts } = await import('./host-card-cost-selfcheck.mjs');
await checkHostCardCosts(costFixtures, regentFixtures, cardTests.exports.runCardReplayCountTests());
const { checkHostIroncladRelics } = await import('./host-ironclad-relic-selfcheck.mjs');
await checkHostIroncladRelics(ironcladRelicFixtures);

const ostyBundle = await build({
  stdin: { contents: "export { runNecrobinderOstyTests } from './src/main/scry/necrobinderOsty.test.ts'", resolveDir: repo, loader: 'ts' },
  bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node20', logLevel: 'warning'
});
const ostyTests = { exports: {} };
runInNewContext(ostyBundle.outputFiles[0].text, { module: ostyTests, exports: ostyTests.exports, require, console, process });
ostyTests.exports.runNecrobinderOstyTests();
const { checkHostOsty } = await import('./host-osty-selfcheck.mjs');
await checkHostOsty();

const orbFixtures = cardTests.exports.runDefectOrbQueueTests();
const { checkHostOrbQueue } = await import('./host-orb-queue-selfcheck.mjs');
await checkHostOrbQueue(orbFixtures);

const arrowFixtures = cardTests.exports.runFoolArrowSlotsTests();
const { checkHostFoolArrows } = await import('./host-fool-arrows-selfcheck.mjs');
await checkHostFoolArrows(arrowFixtures);
