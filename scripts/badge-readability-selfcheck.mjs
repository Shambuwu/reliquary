import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { mkdir, writeFile } from 'node:fs/promises'
const require = createRequire(import.meta.url)
const result = await build({
  stdin: {contents: `import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ServerStyleSheet} from 'styled-components';
import {StatPanels} from './src/renderer/src/overlays/sts2/StatPanels';
export function render(panels) {
 const sheet = new ServerStyleSheet();
 try { const html = renderToStaticMarkup(sheet.collectStyles(React.createElement(StatPanels, {panels,showHoverPanels:false})));
 return {html,css:sheet.getStyleTags()}; } finally {sheet.seal();}
}`, resolveDir:process.cwd(), loader:'tsx'},
  tsconfig:'tsconfig.web.json',bundle:true,write:false,platform:'node',format:'cjs',jsx:'automatic',
  external:['react','react-dom/server','react/jsx-runtime','styled-components'],logLevel:'warning'
})
const mod={exports:{}}
runInNewContext(result.outputFiles[0].text,{module:mod,exports:mod.exports,
 require:id=>id==='styled-components'?Object.assign(require(id).default,require(id)):require(id),console,process})
const {render}=mod.exports
const panel=(score,delta,pick=44.4)=>({id:'FIXTURE',header:'Fixture card',isCard:true,x:.5,y:.5,w:.16,h:.5,isHovered:false,rows:[],
 badge:{score,pickRate:pick,runWinDelta:delta,actWinDelta:null,winRate:null,sample:null,pickLabel:'Pick',sampleLabel:'Offers',smithing:false,smithElo:null,smithPicks:null}})
const high=render([panel(93,2.4)]).html
assert.match(high, /historical run win-rate delta \+2\.4 percentage points/, 'assistive text uses percentage points for the community delta')
assert.match(high, /Not a prediction for this run/)
assert.match(high, /title="Act clear-rate comparison unavailable"/, 'empty Act data is explicitly unavailable')
assert.equal((high.match(/>93<\/span>/g)||[]).length,1,'Score appears once, not on shield and caption')
assert.match(high,/>SCORE<\/span>/)
assert.match(render([panel(0,0,0)]).html,/>0<\/span><span[^>]*>SCORE<\/span>/,'Zero occupies the central score position')
assert.match(render([panel(null,null)]).html,/>—<\/span><span[^>]*>SCORE<\/span>/,'Unknown is not zero')
for(const [value,expected] of [[0,'0.0 pp'],[.4,'+0.4 pp'],[-.4,'−0.4 pp'],[.01,'+&lt;0.1 pp'],[-.01,'−&lt;0.1 pp'],[100,'+100.0 pp'],[-100,'−100.0 pp'],[null,'—']]) {
 assert.ok(render([panel(70,value)]).html.includes('>'+expected+'</span>'),'Visible signed delta '+expected)
}
assert.ok(render([panel(0,0,0)]).html.includes('>0.0%</span>'))
assert.match(high, />N\/A<\/span>/)
assert.match(high, /Offers: unavailable/)
const shop=panel(70,0,0)
shop.badge={...shop.badge,pickLabel:'Buy',sampleLabel:'Shelf appearances',sample:0}
const shopHtml=render([shop]).html
assert.match(shopHtml, /Buy rate 0\.0%.*Historical run win-rate delta 0\.0 percentage points.*Shelf appearances: 0/)
assert.equal(render([{...panel(93,2.4),x:0}]).html,'','Offscreen guard still precedes badges')
const smith=panel(60,null);smith.badge={...smith.badge,smithing:true,smithPicks:null}
assert.ok(render([smith]).html.includes('unavailable Smith picks'))
// Text contrast across all strip palette endpoints, without relying on text shadows.
const luminance=hex=>{const rgb=hex.match(/\w\w/g).map(c=>parseInt(c,16)/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);return rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722}
const backgrounds=['343b43','171d25','354755','17232d','264d53','14292f','5c522d','29251b','743821','351b19']
const paletteCss=render([0,25,40,70,95].flatMap(score=>[-1,0,1].map(delta=>panel(score,delta)))).css
for(const bg of backgrounds) assert.ok(paletteCss.includes('#'+bg),'Contrast test palette matches production')
for(const fg of ['c1c9ca','9ee66b','ffb69c','f0d47a']) for(const bg of backgrounds) {
 assert.ok(paletteCss.includes('#'+fg),'Contrast text color matches production')
 const ratio=(luminance(fg)+.05)/(luminance(bg)+.05)
 assert.ok(ratio>=4.5,fg+' on '+bg+' contrast '+ratio)
}
console.log('Production StatPanels: single central score, zero/missing, signed small deltas, unknown Act/Smith metrics, bounds rejection and strip contrast passed.')
if(process.env.BADGE_PREVIEW_DIR){
 const dir=process.env.BADGE_PREVIEW_DIR;await mkdir(dir,{recursive:true})
 for(const small of [false,true]) {
  const values=[[100,12.4,100],[0,0,0],[null,null,64.2],[70,.01,44.4],[20,-.4,8.6]]
  const panels=values.map(([score,delta,pick],i)=>({...panel(score,delta,pick),id:'F'+i,x:.12+i*.19,w:small?.08:.16,h:small?.24:.5}))
  const {html,css}=render(panels)
  const cards=panels.map((p,i)=>`<div class="mock" style="left:${(p.x-p.w/2)*100}%;top:${(p.y-p.h/2)*100}%;width:${p.w*100}%;height:${p.h*100}%"><span>Fixture ${i+1}<br>Artwork placeholder</span></div>`).join('')
  await writeFile(dir+'/'+(small?'compact':'large')+'.html',`<!doctype html><html><head><meta charset="utf-8">${css}<style>*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;background:#11131c;color:#eee}body{font:14px system-ui}h1{position:absolute;top:20px;left:30px;font-size:18px}.mock{position:absolute;border:1px solid #76737a;border-radius:12px;background:linear-gradient(140deg,#3b3844,#24232b);display:grid;place-items:center;text-align:center;color:#a6a0ac}.mock span{font-size:11px}</style></head><body><h1>SIMULATED · Production StatPanels · ${small?'compact':'large'} fixtures · NOT a game test</h1>${cards}${html}</body></html>`)
 }
}
