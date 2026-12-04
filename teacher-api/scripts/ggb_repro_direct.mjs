/**
 * 直接驱动执行器（不经过 LLM）：按原卷真实布局验证 求解→投影→出图→打包→SSIM。
 *
 * 原卷布局（19 浙江卷 三棱柱）：
 *   A 后左、C 后右、B 前中；AA1/BB1/CC1 竖直；CB、BB1 被遮挡为虚线；EF（E∈AC, F∈A1B1）为虚线辅助线。
 */
import fs from 'node:fs'
import { executeGgbScript, saveArtifacts, closeExecutor } from '../server/paperTools/ggb/ggbExecutor.js'

const OUT = '/tmp/ggbrepro'
fs.mkdirSync(OUT, { recursive: true })

const commands = [
  'A=(0,1,0)',
  'AC=2',
  'C=(x(A)+AC,y(A),0)',
  'H=1.62',
  'B=(x(A)+AC/2,y(A)-1,0)',
  'A1=A+(0,0,H)',
  'B1=B+(0,0,H)',
  'C1=C+(0,0,H)',
  'E=Midpoint(A,C)',
  'F=Midpoint(A1,B1)',
]

const segments = [['A', 'B'], ['A', 'C'], ['A', 'A1'], ['C', 'C1'], ['A1', 'C1'], ['A1', 'B1'], ['B1', 'C1']]
const dashed = [['B', 'C'], ['B', 'B1']]

const out = await executeGgbScript({
  commands,
  pointNames: ['A', 'B', 'C', 'A1', 'B1', 'C1', 'E', 'F'],
  segments, dashed,
  auxiliary: [{ from: 'E', to: 'F', dashed: true }],
  labels: ['A', 'B', 'C', 'A1', 'B1', 'C1', 'E', 'F'],
  thickness: 5,
})

console.log('ok     :', out.ok, '| fails', JSON.stringify(out.fails).slice(0, 200), '| counts', JSON.stringify(out.counts))
if (out.ok) {
  const f = saveArtifacts(out, OUT, 'prism3_v2')
  console.log('saved  :', f.pngPath, '| ggb', out.ggbBuffer?.length)
}
await closeExecutor()
