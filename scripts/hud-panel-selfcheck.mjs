import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
const require = createRequire(import.meta.url);
const React = require('react');
const {renderToStaticMarkup} = require('react-dom/server');
const result = await build({
  stdin: { contents: `
    import { useHudPanel } from './src/renderer/src/overlays/sts2/PanelChrome';
    export { occupiedHudBounds, sameHudBounds, dockAroundHud } from './src/renderer/src/overlays/sts2/panelDocking';
    export function PositionFixture({ obstacle, compact = false }) {
      const panel = useHudPanel('fixture', {
        defaults: { w: 252, h: 497, dx: 1200 / window.innerWidth, dy: 16 },
        minW: 222, minH: 150
      }, compact ? [210,54] : undefined, obstacle);
      return <div data-box={JSON.stringify(panel.style)} />;
    }
  `, resolveDir: process.cwd(), loader:'tsx' },
  bundle:true, platform:'node', format:'cjs', jsx:'automatic', write:false,
  external:['react','react/jsx-runtime','styled-components'], tsconfig:'tsconfig.web.json'
});
const mod={exports:{}};
const uiRequire=id=>id==='styled-components'?Object.assign(require(id).default,require(id)):require(id);
let stored=null;
const viewport={innerWidth:1920,innerHeight:1080};
runInNewContext(result.outputFiles[0].text, {
  module:mod,exports:mod.exports,require:uiRequire,console,process,
  window:viewport,localStorage:{getItem:()=>stored}
});
const {PositionFixture,occupiedHudBounds,sameHudBounds,dockAroundHud}=mod.exports;
const rect=(left,top,right,bottom)=>({left,top,right,bottom});
function rendered(obstacle, compact=false, placement=null, size=[1920,1080]) {
  [viewport.innerWidth,viewport.innerHeight]=size;
  stored=placement?JSON.stringify(placement):null;
  const html=renderToStaticMarkup(React.createElement(PositionFixture,{obstacle,compact}));
  const value=html.match(/data-box="([^"]+)"/)?.[1];
  assert.ok(value,'production useHudPanel should render its CSS pixel box');
  const style=JSON.parse(value.replace(/&quot;/g,'"'));
  const left=style.left==='auto'?size[0]-style.right-style.width:style.left;
  const top=style.top==='auto'?size[1]-style.bottom-style.height:style.top;
  return {left,top,width:style.width,height:style.height};
}
function overlap(box, obstacle) {
  return box.left+box.width>obstacle.left && box.left<obstacle.right &&
    box.top+box.height>obstacle.top && box.top<obstacle.bottom;
}

// Reproduction: the unconnected movable tracker and default watchlist used
// to occupy the same space. The real hook (not a test-only calculation) must
// now dock using the measured rendered shell and its 12px gap.
const tracker=rect(0,162,268,582);
const previous=rendered(null);
assert.ok(overlap(previous,tracker));
const docked=rendered(tracker);
assert.ok(!overlap(docked,tracker));
assert.equal(docked.left,12);
assert.equal(docked.top,594);
assert.equal(docked.height,486,'shrink scrollable auto panel to available height');

// Free tracker parked elsewhere: no forced movement.
assert.deepEqual(rendered(rect(900,200,1300,620)),previous);
// Offscreen bounds/unknown geometry do not create a ghost obstruction.
assert.deepEqual(rendered(rect(-300,0,-10,400)),previous);
assert.deepEqual(rendered(rect(0,0,NaN,400)),previous);
// Collapsed tracker reports only the handle; old offset must not linger.
const handle=rect(0,162,40,202);
assert.equal(rendered(handle).top,214);
assert.deepEqual(rendered(null),previous);
assert.ok(!overlap(rendered(tracker,true),tracker));
// Resize/drag: no overlap, recompute in CSS px for different viewport and
// distinguish occupied shell dimensions from stored tracker area.
for (const [size,obstacle] of [
  [[1440,900],rect(100,140,450,670)],
  [[1280,720],rect(0,120,350,660)],
  [[1920,1080],rect(0,0,320,1080)]
]) {
  const box=rendered(obstacle,false,null,size);
  assert.ok(!overlap(box,obstacle),JSON.stringify({size,obstacle,box}));
  assert.ok(box.left>=0 && box.top>=0 && box.left+box.width<=size[0] && box.top+box.height<=size[1]);
}
// User-selected placement (including a manual resize) wins even if it overlaps.
for (const placement of [
  {ax:'left',ay:'top',dx:1,dy:15,w:300,h:400,free:true},
  {ax:'right',ay:'bottom',dx:0,dy:0,w:300,h:400,free:true,resized:true}
]) {
  assert.deepEqual(rendered(tracker,false,placement),rendered(null,false,placement));
}
// Deliberately leave a too-small viewport unchanged when no useful slot exists.
const tinyBox={left:0,top:0,width:252,height:150};
assert.equal(dockAroundHud(tinyBox,rect(0,0,280,200),280,200,150),tinyBox);
// Measured rectangles union both classic control rail and content; rounded
// outward without claiming synthesized bounds for a hidden or empty panel.
assert.deepEqual(JSON.parse(JSON.stringify(occupiedHudBounds([
  rect(-6.3,160.4,204.2,580.1),rect(205,160.4,268.2,250),rect(0,0,0,0)
]))),rect(-7,160,269,581));
assert.equal(occupiedHudBounds([rect(0,0,0,0)]),null);
assert.ok(sameHudBounds(tracker,{...tracker}));
assert.ok(!sameHudBounds(tracker,handle));
assert.ok(!sameHudBounds(tracker,null));
console.log('HUD docking: production positioning, overlap reproduction, measured bounds, collapse, resize, manual placement, and no-room fallback passed.');
