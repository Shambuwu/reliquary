import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
const require = createRequire(import.meta.url);
const result = await build({
  stdin: { contents: "export { runRecommendationTests, skipLayoutFixture, merchantLayoutFixture, runContextCoverageTests, runSkipGuidanceTests, runFreshReaderRecommendationTests, runWatchlistRetryTests, runAggregateRefreshTests } from './src/main/codex/recommendationScore.test.ts'", resolveDir: process.cwd(), loader: 'ts' },
  tsconfig: 'tsconfig.node.json', bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node20', logLevel: 'warning',
  plugins: [{ name: 'no-electron-or-network', setup(b) {
    b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'test' }));
    b.onResolve({ filter: /telemetry\/Telemetry$/ }, () => ({ path: 'telemetry', namespace: 'test' }));
    b.onResolve({ filter: /codex\/http$|^\.\/http$/ }, () => ({ path: 'http', namespace: 'test' }));
    b.onLoad({ filter: /.*/, namespace: 'test' }, ({path}) => ({ contents: path === 'electron'
      ? 'export const app = { getPath: () => "/unused", isPackaged: false }; export const utilityProcess = {};'
      : path === 'telemetry' ? 'export const telemetry = { capture() {}, issue() {}, guard(_scope, fn) { return fn(); } };'
      : 'export const codexHttp = { cooling() { return false; }, get() { throw Error("Unexpected network call") }, post() { throw Error("Unexpected network call") } };', loader: 'js' }));
  }}]
});
const mod = { exports: {} };
runInNewContext(result.outputFiles[0].text, { module: mod, exports: mod.exports, require, console, process, URLSearchParams, URL, setTimeout, clearTimeout });
await mod.exports.runRecommendationTests();
const sparseContextPanel = await mod.exports.runContextCoverageTests();
const skipFixtures = await mod.exports.runSkipGuidanceTests();
await mod.exports.runFreshReaderRecommendationTests();
const watchlistFixtures = await mod.exports.runWatchlistRetryTests();
await mod.exports.runAggregateRefreshTests();

// Render the production badge component with provider-shaped evidence; no DOM geometry claims.
const ui = await build({
  stdin: { contents: `import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatPanels } from './src/renderer/src/overlays/sts2/StatPanels';
import { WatchlistPanel } from './src/renderer/src/overlays/sts2/WatchlistPanel';
export const renderWatchlist = (items, extra = {}) => renderToStaticMarkup(React.createElement(WatchlistPanel, {items, pending:false, cardData:null,...extra}));
import { recommendationScore } from './src/shared/recommendationScore';
import { applyCardRecommendation } from './src/main/scry/recommendationPanel';
export const renderPanel = (panel, extra = {}) => renderToStaticMarkup(React.createElement(StatPanels, {panels:[panel],showHoverPanels:false,...extra}));
export const renderSkip = renderPanel;
const panel = { isCard: true, id: 'A', header: 'A', x: .5, y: .5, w: .2, h: .4, isHovered: false, rows: [], badge: { pickRate: 44, runWinDelta: 3 } };
applyCardRecommendation(panel, recommendationScore({ baseline: 65, pair: {base: .25, score: .5}, coach: 80 }));
export const badSizes = [0, -1, NaN, Infinity, 2].map(w => renderToStaticMarkup(React.createElement(StatPanels, {panels: [{...panel, w}], showHoverPanels: false})));
export const hidden = [NaN, Infinity, -1, 2, 0.01, 0.99].map(x => renderToStaticMarkup(React.createElement(StatPanels, {panels: [{...panel, x}], showHoverPanels: false})));
export const skipHtml = renderToStaticMarkup(React.createElement(StatPanels, {panels: [{...panel, id: 'SKIP', isCard: false}], showHoverPanels: false, skipRecommendation: {decision: 'UNAVAILABLE', skipScore: null, bestCardName: 'A', bestCardScore: 93, runWinRate: 0, communitySkipRate: 12, communitySkipOffers: 100, ratedOffers: 1, totalOffers: 2}}));
export const html = renderToStaticMarkup(React.createElement(StatPanels, {panels: [panel], showHoverPanels: false}));`, resolveDir: process.cwd(), loader: 'tsx' },
  tsconfig: 'tsconfig.web.json', bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react-dom/server', 'react/jsx-runtime', 'styled-components'], logLevel: 'warning'
});
const rendered = { exports: {} };
// Normalize styled-components v5's CommonJS default for esbuild's Node interop.
const uiRequire = (id) => id === 'styled-components'
  ? Object.assign(require(id).default, require(id)) : require(id);
runInNewContext(ui.outputFiles[0].text, {module: rendered, exports: rendered.exports, require: uiRequire, console, process, window:{innerWidth:1920,innerHeight:1080,localStorage:{getItem:()=>null}}});
const assert = require('node:assert/strict');
const merchant = mod.exports.merchantLayoutFixture().panels[0]
assert.equal(merchant.x,.7,'merchant slot centre includes half the measured width')
assert.equal(merchant.y,.4,'merchant slot centre includes half the measured height')
const merchantHtml = rendered.exports.renderPanel(merchant)
const anchor = merchantHtml.match(/left:70%;top:calc\(([\d.]+)% \+ 6px\)/)
assert.ok(anchor && Math.abs(Number(anchor[1]) - 60) < 1e-9, 'metrics anchor uses the measured slot centre and bottom')
assert.equal(rendered.exports.renderPanel(mod.exports.merchantLayoutFixture(2).panels[0]),merchantHtml)
assert.equal(mod.exports.merchantLayoutFixture(1,false).panels.length,0)
const watchHtml = rendered.exports.renderWatchlist(watchlistFixtures.partial,{retrying:true});
assert.ok(watchHtml.includes('Some recommendation data unavailable'));
assert.ok(watchHtml.includes('>A<'),'baseline-only card actually renders');
assert.ok(watchHtml.includes('>B<'),'coach-only card actually renders');
assert.ok(watchHtml.includes('>C<'),'genuine zero card actually renders');
assert.ok(watchHtml.includes('Synergy data incomplete'));
assert.ok(!watchHtml.includes('No net-positive measured card/relic interactions yet.'));
assert.ok(rendered.exports.renderWatchlist([],{retrying:true}).includes('Card data incomplete'));
assert.equal(rendered.exports.renderWatchlist([]),'','settled empty result not a retry');
const invalid = {...watchlistFixtures.partial[0],id:'BAD',name:'Malformed',synergyLift:NaN}
assert.ok(!rendered.exports.renderWatchlist([invalid],{retrying:true}).includes('Malformed'));
console.log('Production WatchlistPanel renders nullable baseline/coach evidence, genuine zero, and unavailable/retrying separately.');

assert.ok(rendered.exports.html.includes('A: card rating 93 out of 100'));
assert.ok(rendered.exports.html.includes('3/3 sources: community, pairwise, coach; heuristic, uncalibrated'));
assert.ok(rendered.exports.html.includes('44.0%'));
console.log('Production StatPanels rendered score, evidence coverage and retained pickrate passed.');

for (const html of rendered.exports.hidden) assert.equal(html, '', 'invalid/offscreen cards must not render badges');
console.log('Production card bounds rejection passed.');
for (const html of rendered.exports.badSizes) assert.equal(html, '', 'invalid dimensions must not render badges');

assert.ok(rendered.exports.skipHtml.includes('>UNCERTAIN<'));
assert.ok(rendered.exports.skipHtml.includes('>Ratings or deck evidence incomplete<'));
assert.ok(!rendered.exports.skipHtml.includes('>No independent Skip estimate<'));
assert.ok(!rendered.exports.skipHtml.includes('ARCHETYPE RUN WR'));
assert.ok(!rendered.exports.skipHtml.includes('SKIP EVALUATION'));
assert.ok(!rendered.exports.skipHtml.includes('SKIP RECOMMENDED'));
assert.ok(rendered.exports.skipHtml.includes('1/2 cards rated'));
assert.ok(rendered.exports.skipHtml.includes('100 offers'));
assert.ok(!rendered.exports.skipHtml.includes('0.0%'));
const skipPanel = mod.exports.skipLayoutFixture().panels[0];
const anchored = rendered.exports.renderSkip(skipPanel);
assert.ok(anchored.includes('left:70%'));
assert.ok(anchored.includes('top:calc(80% + 8px)'));
for (const bad of [{x:NaN},{w:0},{h:-1},{x:0},{y:1}]) assert.equal(rendered.exports.renderSkip({...skipPanel,...bad}), '');
assert.ok(rendered.exports.renderSkip({...skipPanel,badge:{pickRate:0,sample:100}}).includes('Community skipped 0.0%'));
assert.ok(rendered.exports.renderSkip({...skipPanel,badge:{pickRate:0,sample:100}}).includes('100 offers'));
assert.ok(rendered.exports.renderSkip({...skipPanel,badge:{pickRate:null,sample:null}}).includes('Community skip rate unavailable'));
assert.ok(rendered.exports.renderSkip(skipPanel, {skipRecommendationPending:true}).includes('Loading card ratings'));
for (const [name,headline,reason] of [
  ['low','CONSIDER SKIP','Best card 17/100 · 3/3 rated'],
  ['strong','CONSIDER A','Best card 78/100 · 3/3 rated'],
  ['mid','UNCERTAIN','Best card 77/100 · 3/3 rated'],
  ['weakBoundary','UNCERTAIN','Best card 35/100 · 3/3 rated'],
  ['belowBoundary','CONSIDER SKIP','Best card 34/100 · 3/3 rated'],
  ['zero','CONSIDER SKIP','Best card 0/100 · 3/3 rated'],
  ['partial','UNCERTAIN','Ratings or deck evidence incomplete'],
  ['noContext','UNCERTAIN','Ratings or deck evidence incomplete'],
  ['duplicates','CONSIDER SKIP','Best card 17/100 · 3/3 rated']
]) {
  const html = rendered.exports.renderSkip(skipPanel,{skipRecommendation:skipFixtures[name].recommendation});
  assert.ok(html.includes('>'+headline+'<'),name+' headline');
  assert.ok(html.includes('>'+reason+'<'),name+' reason');
  assert.ok(html.includes('>Based on card ratings<'),name+' qualifier');
  assert.ok(!html.includes('>No independent Skip estimate<'));
  assert.ok(!html.includes('>Community skipped '),'history is not primary UI text');
}
const early = rendered.exports.renderSkip(skipPanel,{skipRecommendation:skipFixtures.low.recommendation,earlyRun:true});
assert.ok(early.includes('>Ratings only · build starters matter<'));
const pendingGuidance = rendered.exports.renderSkip(skipPanel,{skipRecommendation:skipFixtures.low.recommendation,skipRecommendationPending:true});
assert.ok(pendingGuidance.includes('>UNCERTAIN<'));
assert.ok(!pendingGuidance.includes('>CONSIDER SKIP<'));

console.log('Skip reader → provider → renderer: button centre/bottom, scaling, visibility, guards and zero/missing context passed.');

await import('./badge-readability-selfcheck.mjs');

const sparseHtml = rendered.exports.renderSkip(sparseContextPanel);
assert.ok(sparseHtml.includes('A: card rating 80 out of 100'));
assert.ok(sparseHtml.includes('2/3 sources: community, pairwise'));
assert.ok(!sparseHtml.includes('community, pairwise, coach'));

// Both deck-tracker variants share the HUD collision positioning contract.
await import('./hud-panel-selfcheck.mjs');
await import('./codex-resilience-selfcheck.mjs');
