/**
 * 讲义 PDF 排版 v2（适配扁平 Markdown 结构）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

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
const katexMod = await import('katex')
const katex = katexMod.default || katexMod
const KATEX_CSS = fs.readFileSync(path.join(root, 'node_modules/katex/dist/katex.min.css'), 'utf8')

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function md2html(text) {
  let s = esc(text)
  // 题图
  s = s.replace(/\[\[IMG:([^\]]+)\]\]/g, (_m, name) => {
    const p = path.join(MEDIA, name)
    if (!fs.existsSync(p)) return ''
    const b = fs.readFileSync(p).toString('base64')
    const ext = (path.extname(name).replace('.', '') || 'png').toLowerCase()
    return `<img class="stemfig" src="data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${b}" />`
  })
  s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_m, e) => { try { return katex.renderToString(e.trim(), { displayMode: true, throwOnError: false, strict: false }) } catch { return _m } })
  s = s.replace(/\$([^$\n]+?)\$/g, (_m, e) => { try { return katex.renderToString(e.trim(), { displayMode: false, throwOnError: false, strict: false }) } catch { return _m } })
  s = s.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  return s.split('\n').filter((l) => l.trim()).map((l) => {
    if (l.includes('<img') || l.includes('katex-display')) return l
    return `<p>${l}</p>`
  }).join('')
}

/** 把 "**第一步：xxx**" 单独提取成小标题块，其余作正文 */
function renderSolution(mdText) {
  const lines = String(mdText || '').split('\n')
  const out = []
  let buf = []
  const flush = () => {
    if (buf.length) { out.push(`<div class="sb">${md2html(buf.join('\n'))}</div>`); buf = [] }
  }
  for (const raw of lines) {
    const l = raw.trim()
    if (!l) continue
    const m = l.match(/^\*\*(第[一二三四五六七八九十]+步[^*]*|核心思路|所用定理|辅助线|建系|第一步[^*]*)\*\*\s*[:：]?\s*(.*)$/)
    if (m) {
      flush()
      out.push(`<div class="st">${esc(m[1])}</div>`)
      if (m[2]) buf.push(m[2])
      continue
    }
    const m2 = l.match(/^\*\*(.+?)\*\*\s*[:：]?\s*(.*)$/)
    if (m2 && m2[1].length < 16) {
      flush()
      out.push(`<div class="st">${esc(m2[1])}</div>`)
      if (m2[2]) buf.push(m2[2])
      continue
    }
    buf.push(l)
  }
  flush()
  return out.join('')
}

// ★ 原图优先：native_first.json 里 PASS 的原生图直接用，GGB 才兜底
let nativeFirst = []
try { nativeFirst = JSON.parse(fs.readFileSync('/tmp/jy/native_first.json', 'utf8')) } catch { nativeFirst = [] }
const nativeMap = new Map(nativeFirst.map((r) => [r.idx, r]))

const items = solved.map((s, i) => {
  const d = s.draft || {}
  const score = Number(s.review?.score) || 0
  const pass = !!s.review?.pass || score >= 78
  const nf = nativeMap.get(i + 1)
  let figB64 = null
  let figSource = null
  if (nf && nf.choice === 'native' && nf.file) {
    const np = path.join(MEDIA, nf.file)
    if (fs.existsSync(np)) { figB64 = fs.readFileSync(np).toString('base64'); figSource = 'native' }
  }
  if (!figB64 && s.figFile && fs.existsSync(s.figFile)) {
    figB64 = fs.readFileSync(s.figFile).toString('base64'); figSource = 'ggb'
  }
  return { s, d, score, pass, figB64, figSource }
})
const levelLabel = { self_check: '基础过关', example: '典例精析', advanced: '拔尖微专题' }
const ok = items.filter((x) => x.d.geometry_md).length
const passN = items.filter((x) => x.pass).length
const figN = items.filter((x) => x.figB64).length

const body = items.map((x, i) => {
  const { s, d, score, pass, figB64 } = x
  if (!d.geometry_md) {
    return `<section class="card"><div class="qhead"><span class="no">例 ${i + 1}</span>
      <span class="lv">${levelLabel[s.level] || ''}</span><span class="badge warn">待人工补全</span></div>
      <div class="stem">${md2html(s.body)}</div>
      <p class="note">本题自动解析未生成，已列入人工队列。</p></section>`
  }
  return `<section class="card">
    <div class="qhead"><span class="no">例 ${i + 1}</span><span class="lv">${levelLabel[s.level] || ''}</span>
      <span class="badge ${pass ? 'good' : 'warn'}">教研自审 ${score || '—'} 分${pass ? '' : ' · 建议复核'}</span></div>
    <div class="stem">${md2html(s.body)}</div>
    ${figB64 ? `<div class="fig"><img src="data:image/png;base64,${figB64}"/><div class="cap">图 ${i + 1}　${x.figSource === 'native' ? '原卷原图（1:1 提取，Vision 已核验）' : '按几何条件自动生成'}</div></div>` : ''}
    <h3 class="m1">【几何法】</h3>
    ${renderSolution(d.geometry_md)}
    <h3 class="m2">【坐标法】</h3>
    ${renderSolution(d.coordinate_md)}
    <div class="concl">结论：${md2html(d.conclusion || '')}</div>
    ${(s.review?.issues || []).length ? `<div class="issues"><b>教研组审查意见：</b>${(s.review.issues || []).map(esc).join('；')}</div>` : ''}
  </section>`
}).join('')

const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><style>${KATEX_CSS}</style>
<style>
@page{size:A4;margin:15mm 13mm}
body{font-family:"Noto Serif CJK SC","Songti SC",serif;color:#111;line-height:1.78;font-size:13.4px;margin:0}
.cover{padding:90px 40px 30px;text-align:center}
.cover h1{font-size:31px;letter-spacing:3px;margin:0 0 8px}
.cover .sub{font-size:15px;color:#555;margin-bottom:28px;letter-spacing:1px}
.cover .meta{display:inline-block;text-align:left;font-size:12.8px;color:#333;background:#f7f9fc;border:1px solid #e3e9f2;border-radius:9px;padding:16px 26px;line-height:2}
.cover .hint{margin-top:26px;font-size:12.5px;color:#777;line-height:1.9;text-align:left;display:inline-block;max-width:520px}
.card{padding:0 4px 6px;margin-bottom:8px}
.qhead{display:flex;align-items:center;gap:9px;margin:0 0 8px;padding-bottom:5px;border-bottom:1px solid #e9e9e9}
.no{font-weight:700;font-size:15px;color:#2b5797}
.lv{font-size:11.5px;background:#eef3fb;color:#2b5797;padding:1px 8px;border-radius:9px}
.badge{font-size:11px;padding:2px 9px;border-radius:9px;margin-left:auto}
.badge.good{background:#eaf6ec;color:#2e7d32}
.badge.warn{background:#fff4e5;color:#b26a00}
.stem{background:#fafbfd;border-left:3px solid #2b5797;padding:9px 13px;margin:7px 0;text-align:justify}
.stemfig{display:block;max-width:45%;margin:8px auto}
.fig{text-align:center;margin:9px 0}
.fig img{max-width:42%}
.cap{font-size:11px;color:#777;margin-top:2px}
h3.m1{font-size:14px;margin:13px 0 5px;padding:4px 0 4px 10px;border-left:4px solid #2b5797;background:linear-gradient(90deg,#f4f7fc,transparent)}
h3.m2{font-size:14px;margin:13px 0 5px;padding:4px 0 4px 10px;border-left:4px solid #1f7a5c;background:linear-gradient(90deg,#f1f8f5,transparent)}
.st{font-weight:700;color:#1a3d6d;font-size:13px;margin-top:7px}
.sb{margin-top:1px;text-align:justify}
.sb p{margin:3px 0}
.concl{margin-top:9px;padding:7px 12px;background:#f2f8f2;border-left:3px solid #2e7d32;font-weight:600}
.issues{margin-top:7px;padding:7px 11px;background:#fff8f6;border-left:3px solid #d9534f;font-size:11.6px;color:#8a3b36}
.note{color:#999;font-size:12px}
.katex{font-size:1.01em;vertical-align:-0.05em}
</style></head><body>
<div class="cover">
  <h1>立体几何 · 从中档到培优</h1>
  <div class="sub">双解法精讲版（几何法 + 坐标法）</div>
  <div class="meta">
    原讲义：2 讲 + 6 个微专题（基础过关 / 典例精析 / 拔尖微专题）<br/>
    精讲例题：${items.length} 道 · 解析生成 ${ok} 道 · 教研自审通过 ${passN} 道<br/>
    自动配图：${figN} 张（GGB 教材模板，含辅助线标注）<br/>
    生成时间：${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}
  </div>
  <div class="hint">
    <b>编排原则</b><br/>
    ① 层级适配：基础过关重步骤，典例精析重思路，拔尖微专题重方法迁移；<br/>
    ② 每题双轨：几何法（定理 + 辅助线 + 为什么这样作）与坐标法（建系 + 坐标 + 法向量）并列；<br/>
    ③ 配图随文：按题干几何条件自动生成，辅助线一并画出；<br/>
    ④ 质量标注：每题标注教研组自审分数，低于 78 分标"建议复核"，便于教师二次把关。
  </div>
</div>
${body}
</body></html>`

fs.writeFileSync('/tmp/jy/handout_final.html', html)
console.log('html', html.length, '| 精讲', items.length, '| 生成', ok, '| 通过', passN, '| 配图', figN)

const { default: puppeteer } = await import('puppeteer')
const browser = await puppeteer.launch({
  executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell',
  headless: 'shell',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})
const page = await browser.newPage()
await page.setCacheEnabled(false)
await page.setViewport({ width: 900, height: 1400, deviceScaleFactor: 2 })
await page.goto(`file:///tmp/jy/handout_final.html?v=${Date.now()}`, { waitUntil: 'networkidle0', timeout: 90000 })
await new Promise((r) => setTimeout(r, 2000))
const ART = path.join(root, 'artifacts/handout')
fs.mkdirSync(ART, { recursive: true })
const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
const pdfPath = path.join(ART, `立体几何中档及培优_双解法精讲_${stamp}.pdf`)
await page.pdf({ path: pdfPath, format: 'A4', printBackground: true, margin: { top: '15mm', bottom: '15mm', left: '13mm', right: '13mm' } })
await page.setViewport({ width: 900, height: 1500, deviceScaleFactor: 2 })
await page.screenshot({ path: '/tmp/jy/preview.png', fullPage: false })
console.log('PDF:', pdfPath, fs.statSync(pdfPath).size, 'bytes')
await browser.close()
