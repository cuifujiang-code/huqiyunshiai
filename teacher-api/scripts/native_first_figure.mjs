/**
 * 原图优先补图器：从讲义 DOCX 抽取的 media 里挑出「真几何图」，
 * 过 Vision 质检后直接使用；只有原图不存在/不匹配时才落 GGB。
 *
 * 用法：node scripts/native_first_figure.mjs [--ids=3,7,9]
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

const MEDIA = '/tmp/jy/media/media'
const solved = JSON.parse(fs.readFileSync('/tmp/jy/solved.json', 'utf8'))
const onlyIds = process.argv.find((a) => a.startsWith('--ids='))?.slice(6)
  ?.split(',').map(Number)

/** PIL 尺寸 + 颜色判据：过滤公式图与装饰图 */
async function isRealFigure(file) {
  try {
    const { spawnSync } = await import('node:child_process')
    const py = `
from PIL import Image, ImageStat
im=Image.open(r"${file}").convert("RGB")
w,h=im.size
ar=w/max(h,1)
small=im.resize((min(w,160), max(1,int(h*min(w,160)/max(w,1)))), Image.BILINEAR)
hsv=small.convert("HSV"); px=list(small.getdata()); hp=list(hsv.getdata())
tot=small.width*small.height; col=0; white=0
for i in range(tot):
    r,g,b=px[i]
    if hp[i][1]>90 and hp[i][2]>60: col+=1
    if r>245 and g>245 and b>245: white+=1
cr=col/max(tot,1); wr=white/max(tot,1)
g=small.convert("L"); st=ImageStat.Stat(g)
print(f"{w}|{h}|{round(ar,2)}|{round(cr,3)}|{round(wr,3)}|{round(st.mean[0],1)}")
`
    const r = spawnSync('python3', ['-c', py], { encoding: 'utf8' })
    const [w, h, ar, cr, wr, lum] = r.stdout.trim().split('|').map(Number)
    if (w < 150 || h < 80) return { ok: false, why: `过小 ${w}x${h}` }
    if (ar > 5 || ar < 0.22) return { ok: false, why: `比例极端 ${ar}` }
    if (cr >= 0.012 && cr < 0.35 && wr > 0.55) return { ok: false, why: '疑似 logo/水印' }
    if (lum < 25) return { ok: false, why: '过暗' }
    return { ok: true, why: `${w}x${h}`, size: [w, h] }
  } catch (e) {
    return { ok: false, why: 'unreadable' }
  }
}

const results = []
for (let i = 0; i < solved.length; i++) {
  const idx = i + 1
  if (onlyIds && !onlyIds.includes(idx)) continue
  const s = solved[i]
  const stem = s.body.replace(/\[\[IMG:[^\]]+\]\]/g, ' ').replace(/\$/g, '').slice(0, 700)
  const imgs = [...new Set([...s.body.matchAll(/\[\[IMG:([^\]]+)\]\]/g)].map((m) => m[1]))]
  console.log(`\n[例 ${idx}] 候选原图 ${imgs.length} 张`)

  const cands = []
  for (const name of imgs) {
    const p = path.join(MEDIA, name)
    if (!fs.existsSync(p)) continue
    const chk = await isRealFigure(p)
    if (!chk.ok) { console.log(`   ✗ ${name} ${chk.why}`); continue }
    cands.push({ name, path: p, size: chk.size })
  }
  console.log(`   通过尺寸/颜色筛选：${cands.length} 张`)

  let chosen = null
  for (const c of cands) {
    const b64 = fs.readFileSync(c.path).toString('base64')
    const v = await checkFigureMatchesQuestion({ stem, imageBase64: b64 })
    console.log(`   ${c.name} → Vision ${v.verdict}：${v.reason} | 图中=${v.figureSays}`)
    if (v.verdict === 'PASS') { chosen = { ...c, review: v }; break }
  }

  results.push({
    idx, exNo: s.ex_no, level: s.level,
    choice: chosen ? 'native' : 'need_ggb',
    file: chosen?.name || null,
    size: chosen?.size || null,
    vision: chosen?.review || null,
    stem: s.body.slice(0, 60),
  })
}

fs.writeFileSync('/tmp/jy/native_first.json', JSON.stringify(results, null, 1))
console.log('\n=== 汇总 ===')
for (const r of results) {
  console.log(`例${r.idx} [${r.level}] ${r.choice} ${r.file || ''} ${r.vision ? `(${r.vision.reason})` : ''}`)
}
const n = results.filter((r) => r.choice === 'native').length
console.log(`原生图可用 ${n}/${results.length}`)
