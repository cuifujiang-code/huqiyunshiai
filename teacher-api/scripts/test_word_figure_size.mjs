/**
 * 闭环验证：老师指定图片宽度 → Word 的 wp:extent 是否精确按比例换算
 * 同一张 1:1 原生图，分别以 200px / 400px 导出，比较 EMU 值。
 * px → EMU: 96dpi 下 1px = 914400/96 = 9525 EMU
 */
import fs from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'
import { buildStructuredDocx } from '../server/paperTools/imageToWord.js'

const FIG_DIR = '/var/teacher-api/storage/exam-papers/figures'
const files = fs.readdirSync(FIG_DIR).filter((f) => f.startsWith('native_') && f.endsWith('.png'))
if (!files.length) throw new Error('没有回填的原生图')
const pick = files[0]
const buf = fs.readFileSync(path.join(FIG_DIR, pick))
const dataUrl = `data:image/png;base64,${buf.toString('base64')}`
console.log('figure:', pick, buf.length, 'bytes')

const MD = `# 2026 高三数学 · 组卷测试

## 一、解答题

1.（本题 17 分）如图，在四棱锥 $P-ABCD$ 中，底面 $ABCD$ 为矩形，$PA \\perp$ 底面 $ABCD$，且 $PA=AB=2$，点 $E$ 是 $PC$ 的中点。

[[FIG:f1]]

（1）证明：$DE \\parallel$ 平面 $PAB$；

（2）求平面 $PBC$ 与平面 $ABCD$ 夹角的余弦值。
`

async function run(width, tag) {
  const { buffer, warnings } = await buildStructuredDocx(
    {
      markdown: MD,
      figures: [{ id: 'f1', dataUrl, width, caption: '题图' }],
    },
    { title: `组卷测试-${tag}` },
  )
  const out = `/tmp/word_${tag}.docx`
  fs.writeFileSync(out, buffer)
  const zip = await JSZip.loadAsync(buffer)
  const xml = await zip.file('word/document.xml').async('string')
  const m = /<wp:extent cx="(\d+)" cy="(\d+)"\/>/.exec(xml)
  const cx = m ? Number(m[1]) : 0
  const cy = m ? Number(m[2]) : 0
  console.log(`[${tag}] width=${width}px → extent cx=${cx} cy=${cy} | 实际=${(cx / 9525).toFixed(1)}px | warnings=${JSON.stringify(warnings)}`)
  return { tag, width, cx, cy, out }
}

const a = await run(200, 'w200')
const b = await run(400, 'w400')
console.log('\n=== 比例校验 ===')
console.log(`200px → ${a.cx} EMU，400px → ${b.cx} EMU，比值 = ${(b.cx / a.cx).toFixed(3)}（期望 2.000）`)
console.log(`理论值：200px = ${200 * 9525} EMU，400px = ${400 * 9525} EMU`)
fs.writeFileSync('/tmp/word_check.json', JSON.stringify({ a, b }, null, 1))
