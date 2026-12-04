/**
 * 战役三 · 闭环验证：阳马 P-ABCD
 * 1) GGB 教材规范重绘（PD⊥底面 → P 在 D 正上方）
 * 2) 豆包按【黄金模板】生成解析
 * 3) 组装教辅书级 HTML（KaTeX 渲染）
 * 4) Puppeteer 导出 PNG 供验收
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderTextbookFigure, closeGgb } from '../server/paperTools/ggbTextbookFigure.js'
import { callDoubaoAI } from '../server/doubaoClient.js'
import { ANALYSIS_PRESERVATION_RULE } from '../server/batch/batchQualityPrompts.js'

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

const STEM = '《九章算术》中，将底面为长方形且有一条侧棱与底面垂直的四棱锥称之为阳马，将四个面都为直角三角形的四面体称之为鳖臑。在如图所示的阳马 $P-ABCD$ 中，侧棱 $PD \\perp$ 底面 $ABCD$，且 $PD=CD=2$，点 $E$ 是 $PC$ 的中点，连接 $DE$、$BD$、$BE$。'
const SUB = ['(1) 证明：$DE \\perp$ 平面 $PBC$；', '(2) 设 $H$ 是 $AD$ 的中点，若面 $EDB$ 与面 $ABCD$ 所成二面角的大小为 $\\dfrac{\\pi}{3}$，求四棱锥 $E-HBD$ 的外接球的表面积。']

// ① 重绘
const fig = await renderTextbookFigure({
  shape: 'pyramid4',
  points: { P: [0, 2, 2.2] },            // PD⊥底面：P 在 D(0,2,0) 正上方
  extraPoints: {
    E: { edge: ['P', 'C'], t: 0.5 },     // E 是 PC 中点
    H: { edge: ['A', 'D'], t: 0.5 },     // H 是 AD 中点
  },
  extraSegments: [['D', 'E'], ['B', 'D'], ['B', 'E'], ['D', 'H'], ['B', 'H']],
  captions: { E: 'E', H: 'H' },
})
fs.writeFileSync('/tmp/ym/figure.png', fig.png)
console.log('figure', fig.png.length, JSON.stringify(fig.warnings))

// ② 黄金模板解析
const sys = `你是资深高中数学教研员，负责为题库生成可直接印刷的解析。
${ANALYSIS_PRESERVATION_RULE}

补充：本工具只输出 analysis 字段的 Markdown 正文（不要 JSON、不要代码块），
不要重复题干，不要重复答案，直接从 "## 求解过程" 开始。`
const analysisRaw = await callDoubaoAI(sys, `题目：${STEM}\n子问题：${SUB.join(' ')}`, { temperature: 0.2 })
const analysis = typeof analysisRaw === 'string' ? analysisRaw : (analysisRaw?.text || analysisRaw?.content || '')
fs.writeFileSync('/tmp/ym/analysis.md', analysis)
console.log('analysis chars', analysis.length)

// ③ 教辅书 HTML
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// 服务端预渲染公式（不依赖浏览器端 JS，导出 PDF/截图绝对可靠）
const katexMod = await import('katex')
const katex = katexMod.default || katexMod
function renderMath(text) {
  let s = String(text)
  // 先 $$...$$ 块级
  s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_m, expr) => {
    try { return katex.renderToString(expr.trim(), { displayMode: true, throwOnError: false, strict: false }) }
    catch { return _m }
  })
  // 再 $...$ 行内
  s = s.replace(/\$([^$\n]+?)\$/g, (_m, expr) => {
    try { return katex.renderToString(expr.trim(), { displayMode: false, throwOnError: false, strict: false }) }
    catch { return _m }
  })
  return s
}
// 轻量 Markdown → HTML（只支持 ## / **加粗** / 列表 / 段落）
function mdToHtml(md) {
  const lines = String(md).split('\n')
  const out = []
  let inList = false
  for (const raw of lines) {
    const line = raw.trimEnd()
    if (!line.trim()) continue
    if (/^##\s+/.test(line)) {
      if (inList) { out.push('</ul>'); inList = false }
      out.push(`<h2>${esc(line.replace(/^##\s+/, ''))}</h2>`)
    } else if (/^\*\*(.+?)\*\*\s*$/.test(line)) {
      if (inList) { out.push('</ul>'); inList = false }
      out.push(`<h3>${esc(line.replace(/\*\*/g, ''))}</h3>`)
    } else if (/^[-*]\s+/.test(line)) {
      if (!inList) { out.push('<ul>'); inList = true }
      out.push(`<li>${renderMath(esc(line.replace(/^[-*]\s+/, '')))}</li>`)
    } else {
      if (inList) { out.push('</ul>'); inList = false }
      out.push(`<p>${renderMath(esc(line))}</p>`)
    }
  }
  if (inList) out.push('</ul>')
  return out.join('\n')
}
const bodyHtml = mdToHtml(analysis)
const figB64 = fig.png.toString('base64')

// 本地化 KaTeX（前端静态目录只暴露了 fonts，js/css 在 node_modules）
const KATEX_SRC = path.join(root, 'node_modules/katex/dist')
const KATEX_DST = '/tmp/ym/katex'
if (fs.existsSync(KATEX_SRC)) {
  fs.mkdirSync(path.join(KATEX_DST, 'contrib'), { recursive: true })
  for (const f of ['katex.min.js', 'katex.min.css', 'contrib/auto-render.min.js']) {
    const s = path.join(KATEX_SRC, f)
    if (fs.existsSync(s)) fs.copyFileSync(s, path.join(KATEX_DST, f))
  }
}

// 内联 KaTeX CSS（生成自包含 HTML，任何环境打开都能正确显示公式）
let katexCss = ''
try { katexCss = fs.readFileSync(path.join(KATEX_SRC, 'katex.min.css'), 'utf8') } catch { /* ignore */ }

const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<style>${katexCss}</style>
<style>
  @page { size: A4; margin: 18mm 16mm; }
  body { font-family: "Noto Serif CJK SC","Songti SC",serif; color:#111; line-height:1.9; font-size:15px; }
  .wrap { max-width: 760px; margin: 0 auto; }
  .qhead { font-size: 15px; font-weight: 700; margin-bottom: 10px; }
  .stem { text-indent: 0; margin-bottom: 12px; }
  .sub { margin: 4px 0 4px 1.6em; }
  .figure { text-align:center; margin: 14px 0; }
  .figure img { max-width: 62%; border:0; }
  .figcap { font-size: 12.5px; color:#555; margin-top:4px; }
  .answer { margin: 14px 0; padding: 10px 14px; background:#f6f8fb; border-left:3px solid #2b5797; }
  .answer b { color:#2b5797; }
  h2 { font-size: 16px; margin: 22px 0 10px; padding-left: 9px; border-left: 4px solid #2b5797; }
  h3 { font-size: 14.5px; margin: 16px 0 6px; color:#1a3d6d; }
  p { margin: 6px 0; text-align: justify; }
  ul { margin: 6px 0 6px 1.6em; padding:0; }
  li { margin: 3px 0; }
  .verify { margin-top: 10px; padding: 8px 12px; background:#f2f8f2; border-left:3px solid #2e7d32; }
  .katex { font-size: 1.03em; }
</style></head><body><div class="wrap">
  <div class="qhead">19.（本题 17 分）</div>
  <div class="stem">${renderMath(esc(STEM))}</div>
  ${SUB.map((s) => `<div class="sub">${renderMath(esc(s))}</div>`).join('')}
  <div class="figure"><img src="data:image/png;base64,${figB64}" /><div class="figcap">图 19　阳马 P-ABCD（PD⊥底面，E 为 PC 中点，H 为 AD 中点）</div></div>
  <div class="answer"><b>答案：</b>（1）证明见解析；（2）${renderMath('$\\dfrac{25\\pi}{4}$')}</div>
  ${bodyHtml}
</div>
<script>
  document.querySelectorAll('p').forEach(el=>{ if(/^\\*\\*验证\\*\\*/.test(el.textContent||'')) el.classList.add('verify') });
  window.__ready = true;
</script></body></html>`
fs.writeFileSync('/tmp/ym/preview.html', html)
console.log('html written')

// ④ Puppeteer 截图
const { default: puppeteer } = await import('puppeteer')
const browser = await puppeteer.launch({
  executablePath: process.env.PUPPETEER_EXECUTABLE_PATH
    || '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell',
  headless: 'shell',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})
const page = await browser.newPage()
await page.setCacheEnabled(false)          // 关磁盘缓存，避免截到旧页
await page.setViewport({ width: 900, height: 1400, deviceScaleFactor: 2 })
await page.goto(`file:///tmp/ym/preview.html?v=${Date.now()}`, { waitUntil: 'networkidle0', timeout: 60000 })
await new Promise((r) => setTimeout(r, 2500))
await page.screenshot({ path: `/tmp/ym/closed_loop_${Date.now()}.png`, fullPage: true })
// 固定副本，便于下载
const latest = fs.readdirSync('/tmp/ym').filter((f) => f.startsWith('closed_loop_') && f.endsWith('.png')).sort().pop()
fs.copyFileSync(path.join('/tmp/ym', latest), '/tmp/ym/closed_loop.png')
console.log('screenshot saved', latest)
await browser.close()
await closeGgb()
