/**
 * 测试用例：19 浙江卷 斜三棱柱（原图来自讲义 DOCX 的 1:1 原生图）
 * 跑通 6 节点流水线，并输出 BEFORE(AFTER 之前的失败重绘) / AFTER 对照所需素材。
 *
 * 用法：node scripts/ggb_repro_test.mjs [--img=/path.png] [--iter=5]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// CLI 直跑时必须自己加载环境变量（服务端由 pm2 注入）
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
for (const f of ['.env', '.env.local']) {
  const p = path.join(ROOT, f)
  if (!fs.existsSync(p)) continue
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*?)\s*$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
}

const { runGgbRepro, shutdownRepro } = await import('../server/paperTools/ggbReproPipeline.js')

const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`))
  return hit ? hit.split('=').slice(1).join('=') : d
}

const imgPath = arg('img', '/tmp/jy/media/media/image95.png')
const maxIter = Number(arg('iter', 5))
if (!fs.existsSync(imgPath)) {
  console.error('原图不存在：', imgPath)
  process.exit(1)
}
const imageBase64 = fs.readFileSync(imgPath).toString('base64')

const STEM = arg('stem', [
  '如图，已知三棱柱 $ABC-A_1B_1C_1$，平面 $A_1ACC_1 \\perp$ 平面 $ABC$，',
  '$\\angle ABC=90^\\circ$，$\\angle BAC=30^\\circ$，$A_1A=A_1C=AC$，',
  '$E,F$ 分别是 $AC,A_1B_1$ 的中点。',
].join(''))

console.log('=== 节点 1 输入 ===')
console.log('image:', imgPath, fs.statSync(imgPath).size, 'bytes | iter:', maxIter)

const t0 = Date.now()
const result = await runGgbRepro({
  imageBase64,
  text: STEM,
  maxIter,
  onProgress: (stage, d) => {
    const brief = Object.entries(d).filter(([k]) => k !== 'runId').map(([k, v]) => `${k}=${v}`).join(' ')
    console.log(`  [${stage}] ${brief}`)
  },
})

console.log('\n=== 结果 ===')
console.log('ok        :', result.ok, '| passed:', result.passed, '| iterations:', result.iterations, '| runId:', result.runId)
if (result.best) console.log('best      :', JSON.stringify(result.best))
console.log('note      :', result.note)
console.log('耗时      :', ((Date.now() - t0) / 1000).toFixed(1), 's')

if (result.report) {
  console.log('\n=== 逐轮报告 ===')
  for (const r of result.report) {
    if (r.stage) { console.log(`iter${r.iter} [${r.stage}] 失败：${r.error || JSON.stringify(r.errors || r.fails || '').slice(0, 120)}`); continue }
    console.log(`iter${r.iter} 几何=${r.geometry?.ok ? 'OK' : 'FAIL'} SSIM=${r.ssim?.score} Chamfer=${r.ssim?.chamfer}px verdict=${r.ssim?.verdict}`)
    for (const e of (r.geometry?.errors || []).slice(0, 3)) console.log('   几何错误：', e)
    for (const f of (r.ssim?.feedback || []).slice(0, 3)) console.log('   像素反馈：', f)
  }
}

if (result.schema) {
  console.log('\n=== 解析结构 ===')
  console.log('kind:', result.schema.solid_kind, '| base:', result.schema.base.join(''), '| top:', result.schema.top.join(''), '| apex:', result.schema.apex)
  console.log('vertices:', result.schema.vertices.join(','))
  console.log('visible :', result.schema.edges_visible.length, '| hidden:', result.schema.edges_hidden.length, JSON.stringify(result.schema.edges_hidden))
  console.log('layout  :', JSON.stringify(result.schema.layout))
}

if (result.pngUrl) {
  const dir = '/var/teacher-api/artifacts/geometry-repro/' + result.runId
  console.log('\n产物目录  :', dir)
  console.log('文件      :', fs.existsSync(dir) ? fs.readdirSync(dir).join(', ') : '(none)')
  // 最终交付副本，便于前端/报告引用
  const best = result.report.find((r) => r.iter === result.best?.iter)
  if (best?.pngPath) {
    fs.copyFileSync(best.pngPath, path.join(dir, 'FINAL.png'))
    if (best.ggbPath) fs.copyFileSync(best.ggbPath, path.join(dir, 'FINAL.ggb'))
    console.log('已复制 FINAL.png / FINAL.ggb')
  }
}

await shutdownRepro()
