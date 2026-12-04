/**
 * structuredPdf.js —— 干净原卷 PDF 引擎（替代「整页原图拼贴」）
 *
 * 结构化 Markdown（文本 + LaTeX + 图形占位符）
 *   → KaTeX 矢量公式 HTML → Puppeteer 打印 PDF
 *
 * 产出特点：文字可选中、公式矢量清晰、题型标题/题号缩进/几何图齐全。
 */
import katex from 'katex'
import puppeteer from 'puppeteer'
import { existsSync, readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { normalizeExamMarkdown } from './markdownCleaner.js'

const require = createRequire(import.meta.url)
const execFileAsync = promisify(execFile)

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

/** 公式渲染：解析失败时留白提示，绝不把 LaTeX 源码暴露给老师 */
function renderMath(latex, displayMode) {
  try {
    const html = katex.renderToString(latex.trim(), {
      displayMode, throwOnError: true, strict: false, trust: false, output: 'html',
    })
    if (/katex-error/.test(html)) throw new Error('katex error')
    return html
  } catch {
    return `<span class="math-missing">（公式识别失败，请核对原图）</span>`
  }
}

/** 渲染行内文本：先把公式换成占位 token，再转义 HTML，最后回填 KaTeX */
function inline(text, mathStore) {
  let s = String(text || '')
  s = s.replace(/\$([^$\n]+?)\$/g, (_m, latex) => {
    const key = `\u0000MATH${mathStore.length}\u0000`
    mathStore.push(renderMath(latex, false))
    return key
  })
  s = escapeHtml(s)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
  return s.replace(/\u0000MATH(\d+)\u0000/g, (_m, i) => mathStore[Number(i)] || '')
}

/**
 * Markdown → 试卷排版 HTML body
 * 支持：# 抬头、## 大题标题、题号悬挂缩进、选项、$$ 独立公式、[[FIG:id]] 图形、> 提示
 */
export function markdownToExamHtml(markdown, figures = []) {
  // 渲染前再清洗一次：前端可能直接回传历史结构化结果，绕过 OCR 阶段的清洗
  const cleaned = normalizeExamMarkdown(markdown)
  const removedIds = new Set(cleaned.removedFigureIds.map((id) => String(id).toLowerCase()))
  const figMap = new Map(figures
    .filter((f) => f?.id && f?.dataUrl && !removedIds.has(String(f.id).toLowerCase()))
    .map((f) => [String(f.id).toLowerCase(), f]))
  const lines = cleaned.markdown.split(/\r?\n/)
  const out = []
  const mathStore = []
  let paragraph = []
  // ★ 整题不可跨页切断：题号 → 选项 → 图形 → 解析 全部装进同一个 qblock，
  //   打印时浏览器会把超长 block 整体推到下一页（break-inside: avoid）。
  let block = null
  const openBlock = () => { if (!block) block = [] }
  const closeBlock = () => { if (block && block.length) out.push(`<div class="qblock">${block.join('\n')}</div>`); block = null }
  const emit = (html) => { (block || out).push(html) }

  const flush = () => {
    if (!paragraph.length) return
    const text = paragraph.join(' ').trim()
    paragraph = []
    if (!text) return
    if (/^>/.test(text)) {
      emit(`<p class="note">${inline(text.replace(/^>\s*/, ''), mathStore)}</p>`)
      return
    }
    const qm = text.match(/^(\d+)\s*[.．、]\s*([\s\S]*)$/)
    if (qm) {
      closeBlock()
      openBlock()
      emit(`<p class="question"><span class="qno">${qm[1]}.</span>${inline(qm[2], mathStore)}</p>`)
      return
    }
    const om = text.match(/^([A-Ha-h])\s*[.．、]\s*([\s\S]*)$/)
    if (om) {
      emit(`<p class="option"><span class="opt-key">${om[1]}.</span>${inline(om[2], mathStore)}</p>`)
      return
    }
    emit(`<p class="para">${inline(text, mathStore)}</p>`)
  }

  /** 连续选项合并成固定宽度 Grid：A/B/C/D 同一行，长选项自动降为两列 */
  const renderOptionGrid = (optionLines) => {
    const cells = optionLines.map((line) => {
      const m = line.match(/^([A-Ha-h])\s*[.．、]\s*([\s\S]*)$/)
      return `<span class="option"><span class="opt-key">${m ? m[1] : ''}.</span>${inline(m ? m[2] : line, mathStore)}</span>`
    })
    const maxLen = Math.max(0, ...optionLines.map((l) => l.replace(/^[A-Ha-h]\s*[.．、]\s*/, '').length))
    // 商业排版铁律：选项永远 2 列或 4 列，绝不一行一个（短选项均分 4 列）
    const cols = optionLines.length >= 4 && maxLen <= 30 ? 4 : 2
    emit(`<div class="options cols-${cols}">${cells.join('')}</div>`)
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const line = raw.trim()

    if (line.startsWith('$$')) {
      flush()
      const buf = [line]
      while (i + 1 < lines.length && !lines[i + 1].trim().startsWith('$$')) buf.push(lines[++i].trim())
      if (i + 1 < lines.length) buf.push(lines[++i].trim())
      const latex = buf.join('\n').replace(/^\$\$|\$\$$/g, '').trim()
      emit(`<div class="formula">${renderMath(latex, true)}</div>`)
      continue
    }
    const figMatch = line.match(/^\[\[FIG:([^\]]+)\]\]$/)
    if (figMatch) {
      flush()
      const fig = figMap.get(figMatch[1].toLowerCase())
      if (fig) {
        // 不展示 OCR 的长描述：干净原卷只保留图形本身，避免说明文字污染版面
        // AI 矢量重绘图附一行极淡灰字（极简版），提醒老师核对，防演示/印卷翻车
        const aiNote = fig.source === 'redrawn'
          ? `<figcaption class="ai-note">* AI 重绘，请核对${String(fig.note || '').includes('虚实线') ? '虚实线' : ''}</figcaption>`
          : ''
        const figureCls = fig.source === 'qr' ? ' class="qr"' : ''
        emit(`<figure${figureCls}><img src="${fig.dataUrl}" alt="${escapeHtml(fig.caption || '几何图形')}"/>${aiNote}</figure>`)
      } else {
        emit('<p class="note">（图形提取失败，已留白，请核对原图）</p>')
      }
      continue
    }
    if (/^[A-Ha-h]\s*[.．、]\s*\S/.test(line)) {
      flush()
      const options = [line]
      let j = i + 1
      // OCR 常在选项之间插空行：跳过空行继续合并，直到遇到非选项内容
      while (j < lines.length) {
        let t = lines[j].trim()
        if (!t) {
          let k = j + 1
          while (k < lines.length && !lines[k].trim()) k++
          if (k >= lines.length || !/^[A-Ha-h]\s*[.．、]\s*\S/.test(lines[k].trim())) break
          t = lines[k].trim()
          j = k
        }
        if (!/^[A-Ha-h]\s*[.．、]\s*\S/.test(t)) break
        options.push(t)
        j++
      }
      i = j - 1
      renderOptionGrid(options)
      continue
    }
    if (!line) { flush(); continue }
    if (line.startsWith('# ')) {
      flush(); closeBlock()
      if (!out.some((h) => h.includes('class="paper-title"'))) {
        out.push(`<h1 class="paper-title">${inline(line.slice(2), mathStore)}</h1>`)
      }
      continue
    }
    if (line.startsWith('## ')) {
      flush(); closeBlock()
      const heading = line.slice(3)
      const cls = /参考答案|解析|答案与解析/.test(heading) ? ' class="answer-section"' : ''
      out.push(`<h2${cls}>${inline(heading, mathStore)}</h2>`)
      continue
    }
    if (line.startsWith('### ')) { flush(); closeBlock(); out.push(`<h3>${inline(line.slice(4), mathStore)}</h3>`); continue }
    if (/^[-*]\s+/.test(line)) { flush(); emit(`<p class="para indent">• ${inline(line.replace(/^[-*]\s+/, ''), mathStore)}</p>`); continue }
    // OCR 输出常常没有空行：题号/选项本身就是段落边界，必须强制换行，
    // 否则 8 道题会挤成一段，失去原卷的题号缩进结构。
    if (/^(?:\d+\s*[.．、]|[A-Ha-h]\s*[.．、]|[（(]\s*\d+\s*[）)])/.test(line)) {
      flush()
      paragraph = [line]
      flush()
      continue
    }
    paragraph.push(line)
  }
  flush()
  closeBlock()

  // 末页提示：OCR 警告不写进正文，由调用方决定是否展示
  return out.join('\n')
}

let katexCssCache = null
function katexCss() {
  if (!katexCssCache) {
    try {
      katexCssCache = readFileSync(require.resolve('katex/dist/katex.min.css'), 'utf8')
    } catch {
      katexCssCache = ''
    }
  }
  return katexCssCache
}

function buildHtml(bodyHtml, title, { pageNumbers = true, sealLine = true, paperSize = 'A4', fontSize = '小四' } = {}) {
  const size = String(paperSize).toUpperCase() === 'A3' ? 'A3' : 'A4'
  const bodyPt = String(fontSize) === '五号' ? '10.5pt' : '12pt'
  // 高考卷风格：第一页左侧密封线（竖排小字）+ 居中试卷标题；页脚居中页码
  const seal = sealLine && title ? `<div class="seal-area">
  <span class="seal-vertical">姓名 · 班级 · 考号</span>
  <span class="seal-rule"></span>
  <span class="seal-blanks">姓名：____________　班级：____________　考号：____________</span>
</div>` : ''
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
${katexCss()}
@page { size: ${size}; margin: 20mm 16mm 18mm 16mm; }
* { box-sizing: border-box; }
body { margin: 0; font-family: "SimSun", "Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", serif; font-size: ${bodyPt}; line-height: 1.72; color: #111; }
.seal-area { position: relative; height: 84pt; margin: 0 0 6pt; page-break-inside: avoid; }
.seal-vertical { position: absolute; left: 0; top: 0; height: 84pt; writing-mode: vertical-rl; white-space: nowrap; font-size: 7pt; color: #B5B5B5; letter-spacing: 1pt; }
.seal-rule { position: absolute; left: 17pt; top: 0; bottom: 0; border-left: .4pt dashed #D8D8D8; }
.seal-blanks { position: absolute; left: 26pt; top: 4pt; font-size: 8pt; color: #9A9A9A; }
.paper-title { text-align: center; font-family: "SimSun", "Songti SC", "Noto Serif CJK SC", serif; font-size: 17pt; font-weight: 700; margin: 0 0 16pt; letter-spacing: 1px; }
h2 { font-family: "SimSun", "Songti SC", "Noto Serif CJK SC", serif; font-size: 12pt; margin: 18pt 0 10pt; padding-bottom: 4pt; font-weight: 700; border-bottom: .5pt solid #D9D9D9; }
h3 { font-size: 11pt; margin: 12pt 0 6pt; }
p { margin: 0 0 9pt; }
/* ★ 整题不可切断：题干 + 选项 + 图形 + 续行作为同一块整体换页 */
.qblock { break-inside: avoid; page-break-inside: avoid; orphans: 3; widows: 3; display: block; }
.question { text-indent: 0; padding-left: 1.7em; position: relative; orphans: 3; widows: 3; margin-bottom: 11pt; }
.question .qno { position: absolute; left: 0; font-weight: 600; }
.options { display: grid; gap: 3pt 12pt; margin: -2pt 0 12pt 1.7em; page-break-inside: avoid; }
.options.cols-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.options.cols-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.options.cols-4 { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.option { padding-left: 1.4em; margin-bottom: 0; text-indent: 0; }
.option .opt-key { display: inline-block; width: 1.4em; margin-left: -1.4em; font-weight: 600; }
.para.indent { padding-left: 1.7em; }
.formula { text-align: center; margin: 7pt 0 10pt; page-break-inside: avoid; }
.katex { font-size: 1.04em; }
figure { margin: 9pt auto 14pt; text-align: center; page-break-inside: avoid; }
figure img { max-width: 78%; max-height: 62mm; object-fit: contain; }
figure.qr img { max-width: 34mm; max-height: 34mm; }
figcaption { font-size: 9pt; color: #666; margin-top: 3pt; }
.ai-note { font-size: 7.5pt; color: #B0B0B0; margin-top: 1pt; }
.note { color: #999; font-size: 9.5pt; font-style: italic; }
.math-missing { color: #999; background: #f4f4f4; padding: 0 4px; }
strong { font-weight: 700; }
.answer-section { border-top: .6pt solid #BBB; margin-top: 22pt; padding-top: 8pt; page-break-before: always; }
</style></head><body>${seal}${bodyHtml}</body></html>`
}

function browserExecutable() {
  const candidates = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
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

/** 服务器无 Chrome 时的确定性后备：wkhtmltopdf（KaTeX 已渲染成 HTML/CSS，无需 JS 引擎） */
function wkhtmltopdfPath() {
  for (const p of [process.env.WKHTMLTOPDF_PATH, '/usr/bin/wkhtmltopdf', '/usr/local/bin/wkhtmltopdf']) {
    if (p && existsSync(p)) return p
  }
  return ''
}

async function renderWithWkhtmltopdf(html, input) {
  const dir = mkdtempSync(join(tmpdir(), 'paper-pdf-'))
  try {
    // 让 KaTeX 字体相对路径能解析到本地 node_modules
    const cssDir = dirname(require.resolve('katex/dist/katex.min.css'))
    const baseHref = pathToFileURL(cssDir + '/').href
    const withBase = html.replace(/<head>/, `<head><base href="${baseHref}">`)
    const htmlPath = join(dir, 'paper.html')
    writeFileSync(htmlPath, withBase, 'utf8')
    const args = [
      '--enable-local-file-access', '--print-media-type', '--no-outline',
      '--disable-smart-shrinking', '--margin-top', '20mm', '--margin-bottom', '18mm',
      '--margin-left', '16mm', '--margin-right', '16mm',
    ]
    if (input.pageNumbers !== false) {
      args.push('--footer-center', '第 [page] 页，共 [topage] 页', '--footer-font-size', '8')
    }
    // 注意：Ubuntu 包里的 wkhtmltopdf 0.12.6 输出到 stdout 会得到 0 字节
    // （QPainter::begin(): Returned false），必须写临时文件再读回。
    const pdfPath = join(dir, 'paper.pdf')
    await execFileAsync(wkhtmltopdfPath(), [...args, htmlPath, pdfPath], {
      encoding: 'buffer', maxBuffer: 100 * 1024 * 1024, timeout: 120000,
    })
    return readFileSync(pdfPath)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * @param {{markdown:string, figures?:Array, title?:string, pageNumbers?:boolean}} input
 * @returns {Promise<Buffer>}
 */
export async function generateStructuredPaperPdf(input = {}) {
  const title = String(input.title || '试卷').slice(0, 80)
  const bodyHtml = markdownToExamHtml(input.markdown || '', input.figures || [])
  if (!bodyHtml.trim()) throw new Error('结构化内容为空，无法生成 PDF')
  const exe = browserExecutable()
  const html = buildHtml(bodyHtml, title, input)
  if (!exe) {
    if (!wkhtmltopdfPath()) throw new Error('未找到 PDF 渲染器（Chrome / wkhtmltopdf 均未安装）')
    return renderWithWkhtmltopdf(html, input)
  }
  const browser = await puppeteer.launch({
    headless: true,
    ...(exe ? { executablePath: exe } : {}),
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
      format: String(input.paperSize).toUpperCase() === 'A3' ? 'A3' : 'A4', printBackground: true, preferCSSPageSize: true,
      displayHeaderFooter: input.pageNumbers !== false,
      headerTemplate: '<div></div>',
      footerTemplate: `<div style="width:100%;font-family:SimSun,serif;font-size:8pt;color:#888;text-align:center;">第 <span class="pageNumber"></span> 页，共 <span class="totalPages"></span> 页</div>`,
      margin: { top: '20mm', bottom: '18mm', left: '16mm', right: '16mm' },
    })
    return Buffer.from(buffer)
  } finally {
    await browser.close()
  }
}
