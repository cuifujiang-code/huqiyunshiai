/**
 * 教辅书工作台 · 高保真 A4 排版 → 矢量 PDF
 *
 * 设计原则（对标《五年高考三年模拟》）：
 *  - 讲义模板：章节蓝线分割、解析浅灰底纹、行距 1.75，适合精讲教案
 *  - 试卷模板：密封线 + 考生信息、题距紧凑、无装饰，适合纯打印
 *
 * 输入是前端 Tiptap 输出的 HTML（Block 渲染结果），这里只负责套版式并打印。
 */
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import puppeteer from 'puppeteer'

const require = createRequire(import.meta.url)
let KATEX_CSS = ''
try {
  // KaTeX 样式内联进 PDF；字体走站点静态目录（见下面 rewriteKatesFonts）
  KATEX_CSS = readFileSync(require.resolve('katex/dist/katex.min.css'), 'utf8')
    .replace(/url\(fonts\//g, "url(https://huqiyunshiai.online/katex/fonts/")
} catch { KATEX_CSS = '' }

let katexMod = null
function getKatex() {
  if (katexMod) return katexMod
  try { katexMod = require('katex') } catch { katexMod = null }
  return katexMod
}

function unescapeHtml(s) {
  return String(s || '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
}

/** 把编辑器里的 data-math 节点渲染成 KaTeX HTML（PDF 与编辑器所见一致） */
export function renderMathInHtml(html) {
  const katex = getKatex()
  if (!katex) return html
  return String(html).replace(
    /<(span|div)\b([^>]*?)data-math-block="([01])"([^>]*)>([\s\S]*?)<\/\1>/g,
    (whole, tag, pre, isBlock, post, inner) => {
      const m = ` ${pre}${post} `.match(/\bdata-math="([^"]*)"/)
      const raw = m ? unescapeHtml(m[1]) : unescapeHtml(inner).trim()
      if (!raw) return ''
      try {
        const out = katex.renderToString(raw, {
          throwOnError: false, displayMode: isBlock === '1', trust: true, strict: 'ignore',
        })
        // 【基线对齐】行内公式与中文正文共用 baseline，避免 KaTeX 上下浮动半个行高
        const wrapStyle = isBlock === '1'
          ? 'display:block;text-align:center;margin:3mm 0;'
          : 'display:inline-block;vertical-align:baseline;line-height:inherit;font-size:1em;'
        return `<${tag}${pre}data-math-block="${isBlock}"${post} style="${wrapStyle}">${out}</${tag}>`
      } catch {
        return unescapeHtml(inner)
      }
    },
  )
}

function browserExecutable() {
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean)
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  try {
    const p = puppeteer.executablePath()
    if (typeof p === 'string' && existsSync(p)) return p
  } catch { /* ignore */ }
  return undefined
}

const FONT_STACK = `"Songti SC", "STSong", SimSun, "Noto Serif CJK SC", serif`
const HEI_STACK = `"Heiti SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`

/** 讲义模板：蓝线分割 + 解析灰底 */
const HANDOUT_CSS = `
:root { --blue:#1d4ed8; --blue-soft:#c7d2fe; --ink:#1a1a1a; --muted:#5b6472; }
* { box-sizing: border-box; }
body { margin:0; font-family:${FONT_STACK}; font-size:11pt; line-height:1.75; color:var(--ink); }
h1 { font-family:${HEI_STACK}; font-size:20pt; font-weight:700; text-align:center;
     margin:0 0 2mm; letter-spacing:0.5px; }
h1 + p { text-align:center; color:var(--muted); font-size:10pt; margin:0 0 6mm; }
h1::after { content:''; display:block; margin:4mm auto 0; width:100%; height:0;
     border-bottom:2.5pt solid var(--blue); }
h2 { font-family:${HEI_STACK}; font-size:14pt; font-weight:700; color:var(--blue);
     margin:8mm 0 3mm; padding-left:3mm; border-left:4pt solid var(--blue); line-height:1.4;
     page-break-after:avoid; }
h3 { font-family:${HEI_STACK}; font-size:12pt; font-weight:700; margin:5mm 0 2mm; }
p { margin:0 0 2.5mm; text-align:justify; }
strong { font-weight:700; }
ul, ol { margin:0 0 3mm; padding-left:7mm; }
li { margin:0 0 1.5mm; }
/* 解析区：浅灰底纹 + 左侧淡蓝竖线 */
blockquote { margin:3mm 0 5mm; padding:3mm 4mm; background:#f7f8fa;
  border-left:3pt solid var(--blue-soft); border-radius:0 2pt 2pt 0;
  font-size:10.5pt; color:#333a45; line-height:1.7; page-break-inside:avoid; }
blockquote p:last-child { margin-bottom:0; }
blockquote::before { content:'解析'; display:block; font-family:${HEI_STACK};
  font-size:9pt; font-weight:700; color:var(--blue); margin-bottom:1.5mm; letter-spacing:1px; }
img { max-width:80%; max-height:70mm; object-fit:contain; display:block; margin:3mm auto; }
/* 动态 3D 演示卡片：三关键帧 + 演示说明（由工作台插入） */
.dynamic-3d-card { margin:4mm 0; padding:3mm; border:1px solid #ddd6fe; border-radius:2mm;
  background:#faf9ff; page-break-inside:avoid; }
.dynamic-3d-card .d3d-head { display:flex; align-items:center; gap:2mm; margin-bottom:2mm; }
.dynamic-3d-card .d3d-badge { padding:.4mm 1.8mm; border-radius:1mm; background:#6d28d9;
  color:#fff; font-size:8.5pt; font-weight:700; }
.dynamic-3d-card .d3d-title { font-size:10.5pt; font-weight:700; color:#4c1d95; }
.dynamic-3d-card .d3d-frames { display:flex; gap:2mm; }
.dynamic-3d-card .d3d-frame { flex:1; min-width:0; border:1px solid #e9e4f5; border-radius:1mm;
  background:#fff; text-align:center; overflow:hidden; }
.dynamic-3d-card .d3d-frame img { display:block; width:100%; height:26mm; object-fit:contain; margin:0; }
.dynamic-3d-card .d3d-frame span { display:block; padding:.5mm 0; font-size:8.5pt; color:#6b7280; }
.dynamic-3d-card .d3d-foot { display:flex; align-items:center; gap:3mm; margin-top:2.5mm; }
.dynamic-3d-card .d3d-play { padding:1mm 2.6mm; border-radius:1.2mm; background:#6d28d9;
  color:#fff; font-size:9pt; font-weight:700; text-decoration:none; }
.dynamic-3d-card .d3d-hint { font-size:8.5pt; color:#6b7280; }
hr { border:0; border-top:0.8pt dashed #cfd6e4; margin:5mm 0; }
table { width:100%; border-collapse:collapse; margin:3mm 0; font-size:10.5pt; }
td, th { border:0.6pt solid #d5dae2; padding:2mm 2.5mm; text-align:left; }
th { background:#f2f5fa; font-weight:700; }
.page-break { page-break-after:always; }
/* ───────── 数海漫游色卡：原版截图实测采样 ───────── */
:root {
  --shuhai-analysis: #7c5454;
  --shuhai-comment: #406058;
  --shuhai-highlight: #fcf498;
  --shuhai-comment-bg: #f2f7f4;
  --shuhai-answer-bg: #fffdf3;
}
/* ───────── 数海漫游排版体系（答案高亮 / 点睛评析 / 辅助线 / 基线对齐） ───────── */
/* 行内 KaTeX 与中文正文基线对齐：覆盖 KaTeX 默认 display:block 与下沉 */
span[data-math-block="0"] { display:inline-block; vertical-align:baseline; line-height:inherit; }
span[data-math-block="0"] .katex { display:inline-block; vertical-align:baseline; line-height:1; font-size:1em; }
span[data-math-block="0"] .katex .base { display:inline-block; }
.katex-display { margin:2mm 0; }
/* 【答案】：柔和荧光黄高亮（像荧光笔划过），结果一眼可见 */
.ans-highlight, .answer-final, mark.answer-mark {
  background:linear-gradient(transparent 42%, var(--shuhai-highlight) 42%, var(--shuhai-highlight) 92%, transparent 92%);
  padding:0 .4mm; border-radius:1mm; color:var(--shuhai-analysis); font-weight:700; }
.answer-line { margin:2mm 0; padding:2mm 3mm; background:var(--shuhai-answer-bg);
  border-left:3pt solid var(--shuhai-highlight); border-radius:0 2pt 2pt 0; font-size:10.5pt; }
.answer-line::before { content:'答案'; display:inline-block; margin-right:2mm;
  font-family:${HEI_STACK}; font-size:9pt; font-weight:700; color:var(--shuhai-analysis);
  background:var(--shuhai-highlight); padding:.3mm 1.6mm; border-radius:1mm; }
/* 【点睛评析 / 考点总结】：主题绿色模块，排在解析最后 */
.comment-box { margin:4mm 0 2mm; padding:3mm 4mm; background:var(--shuhai-comment-bg);
  border:1.2pt solid var(--shuhai-comment); border-left:4pt solid var(--shuhai-comment); border-radius:2pt;
  font-size:10.5pt; color:var(--shuhai-comment); line-height:1.7; page-break-inside:avoid; }
.comment-box::before { content:'点睛评析 · 考点总结'; display:block; margin-bottom:1.5mm;
  font-family:${HEI_STACK}; font-size:9.5pt; font-weight:700; color:var(--shuhai-comment); letter-spacing:.5px; }
.comment-box.blue { background:#f0f7ff; border-color:#3b82f6; border-left-color:#2563eb; color:#1e3a5f; }
.comment-box.blue::before { content:'点睛评析'; color:#1d4ed8; }
/* 红色辅助线配图：题后解析步骤下方精准插入 */
.aux-figure { margin:3mm 0; padding:2mm; background:#fff; border:1px solid #fecaca;
  border-radius:2pt; text-align:center; page-break-inside:avoid; }
.aux-figure img { display:block; max-width:76%; max-height:64mm; margin:1mm auto; }
.aux-figure .aux-cap { font-size:9pt; color:#b91c1c; font-family:${HEI_STACK}; }
/* 考点小标签 */
.kp-tag { display:inline-block; margin:0 1mm 1mm 0; padding:.3mm 1.8mm; border-radius:999px;
  background:#eaf1ff; color:#1d4ed8; font-size:8.5pt; font-family:${HEI_STACK}; }
`

/** 试卷模板：密封线 + 考生信息 */
const EXAM_CSS = `
* { box-sizing:border-box; }
body { margin:0; font-family:${FONT_STACK}; font-size:11pt; line-height:1.6; color:#111; }
h1 { font-family:${HEI_STACK}; font-size:18pt; text-align:center; margin:0 0 2mm; }
h2 { font-family:${HEI_STACK}; font-size:13pt; font-weight:700; margin:5mm 0 2mm; page-break-after:avoid; }
h3 { font-family:${HEI_STACK}; font-size:11.5pt; font-weight:700; margin:4mm 0 2mm; }
p { margin:0 0 2mm; }
blockquote { margin:2mm 0; padding:2mm 3mm; background:#f7f7f7;
  border-left:2.5pt solid #bfbfbf; font-size:10.5pt; }
blockquote.show-label::before { content:'解析'; display:block; font-family:${HEI_STACK};
  font-size:9pt; font-weight:700; color:#444; margin-bottom:1mm; letter-spacing:1px; }
img { max-width:80%; max-height:60mm; object-fit:contain; display:block; margin:2mm auto; }
.dynamic-3d-card { margin:3mm 0; padding:2mm; border:1px solid #cfcfcf; border-radius:1.5mm;
  page-break-inside:avoid; }
.dynamic-3d-card .d3d-head { display:flex; align-items:center; gap:2mm; margin-bottom:1.5mm; }
.dynamic-3d-card .d3d-badge { padding:.4mm 1.6mm; border:#333; color:#fff; background:#333;
  font-size:8.5pt; font-weight:700; }
.dynamic-3d-card .d3d-title { font-size:10pt; font-weight:700; }
.dynamic-3d-card .d3d-frames { display:flex; gap:2mm; }
.dynamic-3d-card .d3d-frame { flex:1; min-width:0; border:1px solid #ddd; text-align:center; }
.dynamic-3d-card .d3d-frame img { display:block; width:100%; height:24mm; object-fit:contain; margin:0; }
.dynamic-3d-card .d3d-frame span { display:block; font-size:8.5pt; color:#555; }
.dynamic-3d-card .d3d-foot { display:flex; align-items:center; gap:2mm; margin-top:2mm;
  font-size:8.5pt; }
.dynamic-3d-card .d3d-play { padding:.8mm 2mm; border:1px solid #333; color:#333; text-decoration:none; }
table { width:100%; border-collapse:collapse; font-size:10.5pt; }
td, th { border:0.5pt solid #bbb; padding:1.5mm 2mm; }
.exam-head { margin:0 0 4mm; }
.exam-head table td { border:0; border-bottom:0.8pt solid #000; height:9mm; }
.seal-line { text-align:center; color:#333; font-size:9.5pt; font-weight:700; letter-spacing:2px; margin:2.5mm 0 6mm; }
`

function esc(s) {
  return String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
}

/** 试卷模板在正文前插入考生信息表 + 密封线 */
function examFront() {
  return `<div class="exam-head"><table><tr>
    <td style="width:25%">学校：</td><td style="width:25%">姓名：</td>
    <td style="width:25%">班级：</td><td style="width:25%">考号：</td>
  </tr></table></div>
  <div class="seal-line">—————— 密 封 线 内 不 要 答 题 ——————</div>`
}

export function buildHandoutHtml({
  bodyHtml = '', title = '讲义', template = 'handout', showAnalysisLabel = true,
} = {}) {
  const isExam = template === 'exam'
  const css = isExam ? EXAM_CSS : HANDOUT_CSS
  const head = isExam ? examFront() : ''
  let body = renderMathInHtml(bodyHtml)
  // 试卷模板默认不显示「解析」标签，可按需开启
  if (isExam && showAnalysisLabel) {
    body = body.replace(/<blockquote/g, '<blockquote class="show-label"')
  }
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>${esc(title)}</title><style>${KATEX_CSS}</style><style>${css}</style></head>
<body>${head}${body}</body></html>`
}

/**
 * @param {{html?:string, bodyHtml?:string, title?:string, template?:'handout'|'exam', pageNumbers?:boolean}} input
 * @returns {Promise<Buffer>}
 */
export async function generateHandoutPdf(input = {}) {
  const title = String(input.title || '讲义').slice(0, 80)
  const bodyHtml = String(input.html || input.bodyHtml || '').trim()
  if (!bodyHtml) throw new Error('正文为空，无法导出 PDF')
  const html = buildHandoutHtml({
    bodyHtml, title, template: input.template,
    showAnalysisLabel: input.showAnalysisLabel !== false,
  })

  const exe = browserExecutable()
  if (!exe) throw new Error('未找到 PDF 渲染器（Chrome 未安装）')

  const browser = await puppeteer.launch({
    headless: true,
    executablePath: exe,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1240, height: 1754, deviceScaleFactor: 2 })
    await page.setContent(html, { waitUntil: 'networkidle0', timeout: 60000 })
    await page.evaluate(async () => {
      const imgs = Array.from(document.images)
      await Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise((r) => {
        img.onload = img.onerror = r
      }))))
      await document.fonts?.ready
    })
    const buffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: false,
      displayHeaderFooter: input.pageNumbers !== false,
      headerTemplate: '<div></div>',
      footerTemplate: `<div style="width:100%;font-family:SimSun,serif;font-size:8pt;color:#888;text-align:center;">第 <span class="pageNumber"></span> 页 / 共 <span class="totalPages"></span> 页</div>`,
      margin: { top: '16mm', bottom: '18mm', left: '15mm', right: '15mm' },
    })
    return Buffer.from(buffer)
  } finally {
    await browser.close()
  }
}
