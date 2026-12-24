import assert from 'node:assert/strict'
import { parseStandardActMap, parseMatchedCurrentAct, optimizeRoute, objectiveVector, type CurrentActGraph, type MapRoomType, type RoomCounts, type RouteObjective } from './pathPlanner'

const c = (col: number, row: number) => ({ col, row })
const n = (col: number, row: number, type: MapRoomType, children?: ReturnType<typeof c>[]) =>
  ({ coord: c(col, row), type, ...(children ? { children } : {}) })

// Synthetic, version-contract-shaped map. Not a captured live beta save.
const map = () => ({
  width: 7, height: 4,
  start: n(3, 0, 'ancient', [c(1,1),c(5,1)]),
  start_coords: [c(1,1),c(5,1)],
  points: [
    n(1,1,'elite',[c(1,2),c(3,2)]), n(5,1,'monster',[c(3,2),c(5,2)]),
    n(1,2,'monster',[c(1,3)]),n(3,2,'treasure',[c(1,3),c(5,3)]),n(5,2,'unknown',[c(5,3)]),
    n(1,3,'rest_site',[c(3,4)]), n(5,3,'shop',[c(3,4)])
  ],
  boss: n(3,4,'boss')
})
function valid(data: unknown, visited: unknown = []): CurrentActGraph {
  const result = parseStandardActMap(data, visited)
  assert.ok(result.ok)
  return result.graph
}
function invalid(data: unknown, visited: unknown = [], reason = 'invalid-map') {
  assert.deepEqual(parseStandardActMap(data, visited), {ok:false,reason})
}
const g = valid(map())
assert.deepEqual(optimizeRoute(g,'safer')?.path, ['0:3','1:5','2:3','3:1','4:3'])
assert.deepEqual(optimizeRoute(g,'rewards')?.path, ['0:3','1:1','2:1','3:1','4:3'])
assert.equal(optimizeRoute(g,'safer')?.counts.rest_site,1)
assert.equal(optimizeRoute(g,'safer')?.counts.elite,0)
const fromElite = valid(map(),[c(3,0),c(1,1)])
const fromEliteRoute = optimizeRoute(fromElite,'rewards')!
assert.equal(fromEliteRoute.path[0],'1:1')
assert.equal(fromEliteRoute.counts.elite,0,'visited origin is not future reward')
assert.equal(fromEliteRoute.counts.ancient,0)
assert.equal(fromEliteRoute.counts.boss,1)
const double = {...map(),boss:n(3,4,'boss',[c(3,5)]),second_boss:n(3,5,'boss')}
const secondBossRoute = optimizeRoute(valid(double),'safer')!
assert.equal(secondBossRoute.path[secondBossRoute.path.length-1],'5:3')
assert.equal(secondBossRoute.counts.boss,2)
assert.equal(optimizeRoute(valid(map(),[c(3,0),c(1,1),c(1,2),c(1,3),c(3,4)]),'safer'),null)
const firstCombat = map(); firstCombat.start.type='monster'; valid(firstCombat)
const reversed = map(); reversed.points.reverse(); reversed.start.children!.reverse()
assert.deepEqual(optimizeRoute(valid(reversed),'safer'),optimizeRoute(g,'safer'))
invalid({...map(), width:0})
invalid({...map(), points:[...map().points,map().points[0]]})
invalid({...map(), points:map().points.slice(1)})
invalid({...map(), points:map().points.map((p,i)=>i===0?{...p,children:[c(1,0)]}:p)})
invalid({...map(), points:map().points.map((p,i)=>i===0?{...p,children:[c(0,2)]}:p)})
invalid({...map(), points:map().points.map((p,i)=>i===0?{...p,children:[c(1,2),c(1,2)]}:p)})
invalid({...map(), points:map().points.map((p,i)=>i===0?{...p,type:'new_unverified_type'}:p)})
invalid({...map(), points:map().points.map((p,i)=>i===0?{...p,children:[]}:p)})
invalid({...map(), points:[...map().points,n(0,2,'monster',[c(1,3)])]})
invalid({...map(), second_boss:n(3,5,'boss')}) // missing explicit boss edge
invalid({...map(), second_boss:'bad'})
invalid({...map(), start_coords:[c(5,1)]})
invalid({...map(), boss:n(3,4,'boss',[c(3,5)])})
invalid(map(),[c(1,1)],'invalid-visited-path')
invalid(map(),[c(3,0),c(1,1),c(5,2)],'invalid-visited-path')
invalid(map(),[c(3,0),c(3,0)],'invalid-visited-path')
invalid(map(),null,'invalid-visited-path')

// Independent exhaustive oracle for small synthetic graphs. Every reported
// path must use actual edges, reach the terminal, and attain the best explicit
// objective. This verifies the DP without relying on the expected fixture path.
function exhaustive(graph: CurrentActGraph, objective: RouteObjective) {
  const origin = graph.visited[graph.visited.length-1] ?? graph.start
  const nodes = new Map(graph.nodes.map(node=>[node.key,node]))
  const scores: number[][] = []
  const walk = (path: string[]) => {
    const last = nodes.get(path[path.length-1])!
    if (last.key===graph.terminal) {
      const cnt: RoomCounts = { monster:0,elite:0,shop:0,rest_site:0,treasure:0,unknown:0,ancient:0,boss:0 }
      for(const k of path.slice(graph.visited.length?1:0)) cnt[nodes.get(k)!.type]++
      scores.push([...objectiveVector(cnt,objective)])
      return
    }
    for (const next of last.children) walk([...path,next])
  }
  walk([origin])
  return [...scores].sort((a,b)=>{
    for(let i=0;i<a.length;i++) if(a[i]!==b[i]) return b[i]!-a[i]!
    return 0
  })[0]
}
const types: MapRoomType[] = ['elite','monster','unknown','shop','rest_site','treasure']
for (let seed=0;seed<64;seed++) {
  const data = map()
  data.points = data.points.map((node,i)=>({...node,type:types[(seed*13+i*5+Math.floor(seed/(i+1)))%types.length]!}))
  const graph=valid(data)
  for (const objective of ['safer','rewards'] as const) {
    const route=optimizeRoute(graph,objective)!
    assert.deepEqual([...objectiveVector(route.counts,objective)],exhaustive(graph,objective))
    assert.equal(route.path[route.path.length-1],graph.terminal)
    for(let i=1;i<route.path.length;i++)
      assert.ok(graph.nodes.find(node=>node.key===route.path[i-1])?.children.includes(route.path[i]))
  }
}
// Actual adapter boundary: a previous act/future act, non-standard mode,
// unknown current node, stale save, or unexpected Flight-like frontier cannot
// silently produce current guidance. Only current-act content is accessed.
const save = { schema_version:22,game_mode:'standard',is_custom_game:false,start_time:123,current_act_index:1,players:[{}],modifiers:[],
  acts:[{saved_map:'ignore prior'},{saved_map:map()},{saved_map:'ignore future'}] }
const live = { runStartTime:123,actIndex:1,playerCount:1,standardRun:true,
  gameVersion:'0.115.0',relicIds:[],mapOpen:true,travelEnabled:true,isTraveling:false,currentCoord:null,legalNextCoords:[c(3,0)] }
assert.ok(parseMatchedCurrentAct(save,live).ok)
assert.ok(parseMatchedCurrentAct({...save,is_custom_game:false},live).ok)
for(const example of [{...live,runStartTime:124},{...live,actIndex:0},{...live,legalNextCoords:[c(1,1)]},{...live,mapOpen:false},{...live,travelEnabled:false},{...live,isTraveling:true}])
  assert.deepEqual(parseMatchedCurrentAct(save,example),{ok:false,reason:'identity-mismatch'})
for(const example of [{...save,is_custom_game:true},{...save,dailyTime:55},{...save,modifiers:[{id:'flight'}]},{...save,modifiers:undefined},{...save,is_custom_game:undefined},{...save,game_mode:'daily'},{...save,schema_version:23}])
  assert.deepEqual(parseMatchedCurrentAct(example,live),{ok:false,reason:'unsupported-run'})
assert.deepEqual(parseMatchedCurrentAct(save,{...live,standardRun:false}),{ok:false,reason:'unsupported-run'})
assert.deepEqual(parseMatchedCurrentAct(save,{...live,playerCount:2}),{ok:false,reason:'unsupported-run'})
assert.deepEqual(parseMatchedCurrentAct(save,{...live,relicIds:null}),{ok:false,reason:'unsupported-run'})
assert.deepEqual(parseMatchedCurrentAct(save,{...live,relicIds:['WINGED_BOOTS']}),{ok:false,reason:'unsupported-run'})
assert.deepEqual(parseMatchedCurrentAct(save,{...live,gameVersion:'0.116.0'}),{ok:false,reason:'unsupported-run'})
const enteredSave={...save,visited_map_coords:[c(3,0),c(1,1)]}
const enteredLive={...live,currentCoord:c(1,1) as ReturnType<typeof c> | null,legalNextCoords:[c(3,2),c(1,2)]}
assert.ok(parseMatchedCurrentAct(enteredSave,enteredLive).ok)
assert.deepEqual(parseMatchedCurrentAct(enteredSave,{...enteredLive,currentCoord:c(5,1)}),{ok:false,reason:'identity-mismatch'})
assert.deepEqual(parseMatchedCurrentAct(enteredSave,{...enteredLive,legalNextCoords:[c(3,2),c(1,2),c(5,2)]}),{ok:false,reason:'identity-mismatch'})
assert.deepEqual(parseMatchedCurrentAct(enteredSave,{...enteredLive,legalNextCoords:[c(1,2),c(1,2)]}),{ok:false,reason:'identity-mismatch'})
console.log('Route planner: strict topology, ordered visited path, double boss, stable ties, and 128 exhaustive objective comparisons passed.')
