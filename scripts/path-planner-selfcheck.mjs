import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
const require = createRequire(import.meta.url)
const result = await build({
  entryPoints: ['src/main/map/pathPlanner.test.ts'],
  bundle: true, write: false, platform: 'node', format: 'cjs', target: 'node20', logLevel: 'warning'
})
const mod = {exports:{}}
runInNewContext(result.outputFiles[0].text, {module:mod,exports:mod.exports,require,console})
