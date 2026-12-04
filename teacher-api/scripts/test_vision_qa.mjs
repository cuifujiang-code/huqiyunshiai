/**
 * Vision-QA 实测：拿「四棱锥题干 + 双曲线图」验证能否被拦截
 * 对照组：四棱锥题干 + 四棱锥图（应 PASS）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkFigureMatchesQuestion } from '../server/paperTools/figureVisionQA.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
for (const f of ['.env', '.env.local']) {
  const p = path.join(root, f)
  if (!fs.existsSync(p)) continue
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*?)\s*$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
}

const STEM_PYRAMID = '如图，在四棱锥 $P-ABCD$ 中，底面 $ABCD$ 为矩形，$PA \\perp$ 底面 $ABCD$，且 $PA=AB=2$，点 $E$ 是 $PC$ 的中点。（1）证明：$DE \\parallel$ 平面 $PAB$；（2）求平面 $PBC$ 与平面 $ABCD$ 夹角的余弦值。'

// 双曲线图（就是报告里那张，来自回填结果的第一张）
const hyperbola = '/tmp/bfig/native_082a35c9_q014_1.png'
// 四棱锥图（1:1 原生提取，阳马/四棱锥样本）
const pyramidCandidates = [
  '/tmp/docx_figs/q016_1.png',
  '/tmp/bfig/q016_1.png',
  '/tmp/docx_figs/q010_1.png',
]
const pyramid = pyramidCandidates.find((p) => fs.existsSync(p))

async function test(tag, stem, imgPath) {
  if (!imgPath || !fs.existsSync(imgPath)) {
    console.log(`[${tag}] 图片不存在，跳过：${imgPath}`)
    return null
  }
  const b64 = fs.readFileSync(imgPath).toString('base64')
  const t0 = Date.now()
  const r = await checkFigureMatchesQuestion({ stem, imageBase64: b64, mimeType: 'image/png' })
  console.log(`[${tag}] verdict=${r.verdict} | reason=${r.reason} | 图中实际=${r.figureSays} | ${Date.now() - t0}ms`)
  return { tag, imgPath, ...r }
}

const results = []
results.push(await test('负例-双曲线图配四棱锥题', STEM_PYRAMID, hyperbola))
results.push(await test('正例-四棱锥图配四棱锥题', STEM_PYRAMID, pyramid))

console.log('\n=== 结论 ===')
for (const r of results) {
  if (!r) continue
  console.log(`${r.tag}：${r.verdict}（${r.reason}）`)
}
fs.writeFileSync('/tmp/vision_qa_result.json', JSON.stringify(results, null, 1))
