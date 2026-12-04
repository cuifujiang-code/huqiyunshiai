/**
 * 执行器冒烟：显式 Segment 构造 / 投影锁定 / 视向锁定 / .ggb 打包
 * 用法：node scripts/ggb_exec_smoke.mjs
 */
import fs from 'node:fs'
import { executeGgbScript, saveArtifacts, closeExecutor, DEFAULT_VIEW } from '../server/paperTools/ggb/ggbExecutor.js'

const OUT = '/tmp/ggbexec'
fs.mkdirSync(OUT, { recursive: true })

// 正方体 ABCD-A1B1C1D1（边长 2），视向 (1.35,-2.15,1.55)：A 前左、D 前右、B 后左
const pointCommands = [
  'A=(0,0,0)', 'B=(2,0,0)', 'C=(2,2,0)', 'D=(0,2,0)',
  'A1=(0,0,2)', 'B1=(2,0,2)', 'C1=(2,2,2)', 'D1=(0,2,2)',
]
const segments = [
  ['A', 'B'], ['B', 'C'], ['C', 'D'], ['D', 'A'],
  ['A', 'A1'], ['B', 'B1'], ['C', 'C1'], ['D', 'D1'],
  ['A1', 'B1'], ['B1', 'C1'], ['C1', 'D1'], ['D1', 'A1'],
]
// 与视向 (1.35,-2.15,1.55) 对应：y 越大越靠后 → BC/CD/D1C1 等背面棱为虚线
const dashed = [['B', 'C'], ['C', 'D'], ['C', 'C1'], ['B1', 'C1'], ['C1', 'D1']]

const out = await executeGgbScript({
  pointCommands, segments, dashed, view: DEFAULT_VIEW, projection: 'O',
  labelNames: ['A', 'B', 'C', 'D', 'A1', 'B1', 'C1', 'D1'],
  width: 620, height: 620,
})

console.log('backend      :', out.backend)
console.log('fails        :', JSON.stringify(out.fails).slice(0, 300))
console.log('diag         :', JSON.stringify(out.diag).slice(0, 500))
console.log('composed     :', out.segments.length, 'solid /', out.dashed.length, 'dashed')
console.log('png bytes    :', out.pngBase64 ? Buffer.from(out.pngBase64, 'base64').length : 0)
console.log('ggb bytes    :', out.ggbBuffer ? out.ggbBuffer.length : 0)
const files = saveArtifacts(out, OUT, 'smoke_cube')
console.log('files        :', files)
// 供上层核对的 XML 片段
const xml = out.xml || ''
const m = xml.match(/<euclidianView3D[\s\S]{0,300}?>/i)
console.log('view3d tag   :', (m ? m[0] : '(none)').replace(/\s+/g, ' ').slice(0, 300))
await closeExecutor()
