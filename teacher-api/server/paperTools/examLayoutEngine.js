/**
 * examLayoutEngine.js —— 试卷专用 HTML/CSS 版式引擎（可配置）
 * ------------------------------------------------------------------
 * 目标：彻底摆脱 Pandoc 干瘪默认样式，用一套试卷专用 CSS 渲染：
 *   1. 单选/多选选项 2×2（或 4 列）网格对齐，绝不挤成一行或一列一个；
 *   2. 解答题下方自动留出答题空白区；
 *   3. 题号加粗、题目间距舒展、整题不跨页切断；
 *   4. 支持「对话式排版」：A4/A3、单栏/双栏、主题色（绿色标题等）、字号、答题区高度。
 *   5. 图形柔性绑定：有原图直接插，缺失/失真统一输出
 *      「[⚠️ 图形缺失，请老师核对]」占位，绝不阻断整卷、绝不错位。
 *
 * 输入契约：标准 Markdown 试卷（见 examMarkdownRecomposer 产出格式）
 * 输出：完整 HTML（供前端预览 / Puppeteer 出 PDF）
 */
import { readFileSync, existsSync, mkdtempSync, writeFileSync, readFileSync as rf, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import katex from 'katex'
import puppeteer from 'puppeteer'
import { applyLemniscateTemplates } from './figureTemplatesV3.js'

const require = createRequire(import.meta.url)
const execFileAsync = promisify(execFile)

export const FIGURE_MISSING_TOKEN = '[⚠️ 图形缺失，请老师核对]'

/** 版式默认值：全部可被 layout 覆盖 */
export const DEFAULT_LAYOUT = {
  paperSize: 'A4',          // A4 | A3
  columns: 1,               // 1 | 2
  titleColor: '#1a1a1a',    // 标题色（绿色标题 = #0f7b4f）
  accentColor: '#c0392b',   // 强调色（题号/大题标题下划线）
  fontSize: '小四',          // 五号 | 小四 | 四号
  answerSpace: 'medium',    // none | small(22mm) | medium(38mm) | large(62mm) | 自定义毫米数(如 55)
  answerSpacePerQuestion: null, // { 15: 80, 16: 120 } 逐题覆盖作答区高度(mm)
  footerLabel: '数学试题',   // 页脚前缀，如「高三数学试题」
  showSeal: true,           // 密封线 + 考生信息
  pageNumbers: true,
  sealLine: true,
  // v2.3：允许题块在题内分页，按内容高度填满页面，避免半页空白
  avoidPageGaps: true,
  // v2.4：按原页版式——目标页数与强制分页题号（由前端按原卷图片页数/题号分布计算）
  targetPages: null,
  pageBreakBeforeQuestions: null,
}

const FONT_PT = { 五号: '10.5pt', 小四: '12pt', 四号: '14pt' }
const ANSWER_SPACE_MM = { none: 0, small: 22, medium: 38, large: 62 }

/**
 * 解答题作答区高度解析（2026-12-03 开放自由调节）
 * 支持三种写法，优先级从高到低：
 *   - 数字（毫米）：answerSpace: 55
 *   - 字符串数字："55mm" / "55"
 *   - 预设档位：none | small | medium | large
 * 上限 220mm（超过一页无意义），下限 0。
 */
export function resolveAnswerSpace(v, fallback = 'medium') {
  if (v === null || v === undefined || v === '') {
    return ANSWER_SPACE_MM[fallback] ?? ANSWER_SPACE_MM.medium
  }
  const raw = String(v).trim().toLowerCase()
  if (Object.prototype.hasOwnProperty.call(ANSWER_SPACE_MM, raw)) return ANSWER_SPACE_MM[raw]
  const n = Number(String(raw).replace(/mm$/, ''))
  if (Number.isFinite(n)) return Math.max(0, Math.min(220, Math.round(n)))
  return ANSWER_SPACE_MM[fallback] ?? ANSWER_SPACE_MM.medium
}

function escapeHtml(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** 行内：$...$ → KaTeX，其余转义 */
function inline(text, mathStore) {
  const parts = String(text ?? '').split(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g)
  return parts.map((p) => {
    if (p.startsWith('$$') && p.endsWith('$$') && p.length > 4) {
      const latex = p.slice(2, -2).trim()
      return renderMath(latex, true) || escapeHtml(p)
    }
    if (p.startsWith('$') && p.endsWith('$') && p.length > 2) {
      const latex = p.slice(1, -1).trim()
      return renderMath(latex, false) || escapeHtml(p)
    }
    return escapeHtml(p)
  }).join('')
}

function renderMath(latex, display) {
  try {
    return katex.renderToString(latex, { displayMode: display, throwOnError: false, trust: true, strict: 'ignore' })
  } catch {
    return ''
  }
}

/** 图形统一渲染：有图就插，缺失一律占位，绝不阻断。
 *  图注只在「矢量重绘」时补——原卷裁切图本身往往已带「第X题图」印字，
 *  再加一层就重复了（实测第16题出现两个图注）。 */
function figureHtml(fig, qno) {
  if (fig && fig.dataUrl) {
    const isRedraw = /^redrawn/.test(String(fig.source || ''))
    const cap = isRedraw && qno ? `第 ${qno} 题图`
      : (String(fig.source || '') === 'original-crop' ? (fig.caption || '原图照录') : '')
    // ★ B1：标准重绘（低清，非原卷复刻）必须带可打印脚注；原卷裁切/1:1 复刻不加
    const foot = fig.footnote ? `<div class="fig-footnote">${escapeHtml(String(fig.footnote))}</div>` : ''
    return `<figure><img src="${fig.dataUrl}" alt="${escapeHtml(fig.caption || '题图')}" loading="lazy"/>`
      + (cap ? `<figcaption>${escapeHtml(cap)}</figcaption>` : '') + foot + '</figure>'
  }
  // 学生手绘图：按规则不转，留白并打印明确图注（不静默、不带手写入卷）
  const skipMsg = fig && ((fig.source === 'figure-missing-handwritten' || fig.source === 'figure-missing-dirty') ? (fig.caption || fig.skipReason) : '')
  if (skipMsg) return `<p class="figure-missing figure-handwritten">${escapeHtml(String(skipMsg))}</p>`
  return `<p class="figure-missing">${FIGURE_MISSING_TOKEN}</p>`
}

/**
 * Markdown → 试卷 body HTML（带版式信息）
 * @param {string} markdown
 * @param {Array} figures  [{ id, dataUrl, caption }]
 * @param {object} layout  见 DEFAULT_LAYOUT
 */
export function markdownToExamBodyHtml(markdown, figures = [], layout = {}) {
  const L = { ...DEFAULT_LAYOUT, ...layout }
  const figMap = new Map(
    (figures || []).filter((f) => f && f.id).map((f) => [String(f.id).toLowerCase(), f]),
  )
  const lines = String(markdown || '').split(/\r?\n/)
  const out = []
  let qblock = null
  let currentSection = ''      // 当前大题标题（判断是否解答题）
  let curQNo = null            // 当前题号（用于逐题覆盖作答区高度）
  let inAnswerSection = false  // 是否进入参考答案区
  const mathStore = []
  // 按原页：只在这些题号前强制分页，且不在首页前留空白页。
  const breakBefore = new Set(
    Array.isArray(L.pageBreakBeforeQuestions)
      ? L.pageBreakBeforeQuestions.map((n) => Number(n)).filter((n) => Number.isFinite(n))
      : [],
  )
  let emittedQuestion = false

  const openBlock = () => { if (!qblock) qblock = [] }
  const closeBlock = () => { if (qblock && qblock.length) { out.push(`<div class="qblock">${qblock.join('\n')}</div>`) } qblock = null }
  const emit = (html) => { (qblock || out).push(html) }

  // 判断当前大题是否「解答题/证明题」——需要留答题区
  const isSolutionSection = () => /解答题|证明题|计算题|综合题|应用题|简答题/.test(currentSection)

  /**
   * 单题作答区高度：逐题覆盖（answerSpacePerQuestion）优先，其次全局 answerSpace。
   * 老师可以给第 15 题留 80mm、第 16 题留 120mm，互不影响。
   */
  const answerHeightFor = (qno) => {
    const per = L.answerSpacePerQuestion
    if (per && qno != null && per[qno] !== undefined && per[qno] !== null && per[qno] !== '') {
      return resolveAnswerSpace(per[qno], 'medium')
    }
    return resolveAnswerSpace(L.answerSpace, 'medium')
  }

  const flushParagraph = (buf) => {
    const text = buf.join(' ').trim()
    if (!text) return
    const qm = text.match(/^(\d{1,3})\s*[.．、]\s*([\s\S]*)$/)
    if (qm) {
      curQNo = qm[1]
      closeBlock()
      if (breakBefore.has(Number(qm[1])) && emittedQuestion) out.push('<div class="page-break"></div>')
      emittedQuestion = true
      openBlock()
      emit(`<p class="question"><span class="qno">${qm[1]}.</span>${inline(qm[2], mathStore)}</p>`)
      return
    }
    emit(`<p class="para">${inline(text, mathStore)}</p>`)
  }

  const renderOptions = (opts) => {
    // 选项内联图（Q1 四个截面选项等）：[[FIG:id]] → <img>，否则会被当成字面文本
    const optInline = (text) => String(text).split(/(\[\[FIG:[^\]]+\]\])/gi).map((seg) => {
      const mm = seg.match(/^\[\[FIG:([^\]]+)\]\]$/i)
      if (mm) {
        const fig = figMap.get(String(mm[1]).toLowerCase())
        if (!fig || !fig.dataUrl) return escapeHtml(seg)
        return `<img class="opt-fig" src="${fig.dataUrl}" alt="${escapeHtml(fig.caption || '题图')}" style="max-width:40mm;max-height:32mm;vertical-align:middle;object-fit:contain;"/>`
      }
      return inline(seg, mathStore)
    }).join('')
    const cells = opts.map((line) => {
      const m = line.match(/^([A-Ha-h])\s*[.．、]\s*([\s\S]*)$/)
      return `<span class="option"><span class="opt-key">${m ? m[1] : ''}.</span>${optInline(m ? m[2] : line)}</span>`
    })
    // ★ 选项排布对齐浙江标准卷（2026-12-03）：
    //   短选项（A. 3  B. 4  C. 6  D. 8）横排 4 列；
    //   中等（A. 充分不必要条件 …）2 列；长选项单列堆叠。
    //   宽度估算时把 $...$ 公式按 1 个字符计（\frac{1}{2} 渲染后很窄，按源码长度会误判成"长"）。
    const bare = opts.map((l) => String(l).replace(/^[A-Ha-h]\s*[.．、]\s*/, '').replace(/\$[^$]*\$/g, '@'))
    const avgLen = bare.reduce((s, x) => s + x.length, 0) / Math.max(1, bare.length)
    const maxLen = Math.max(...bare.map((x) => x.length))
    let cols
    if (Number(L.columns) === 2) cols = 1                       // 双栏本来就窄
    else if (avgLen <= 6 && maxLen <= 9) cols = 4               // 短选项：4 列横排
    else if (avgLen <= 18 && maxLen <= 24) cols = 2             // 中等：2 列
    else cols = 1                                               // 长选项：单列
    emit(`<div class="options cols-${cols}">${cells.join('')}</div>`)
  }

  let para = []
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const line = raw.trim()

    // 独立公式
    if (line.startsWith('$$')) {
      flushParagraph(para); para = []
      const buf = [line]
      while (i + 1 < lines.length && !lines[i + 1].trim().startsWith('$$')) buf.push(lines[++i].trim())
      if (i + 1 < lines.length) buf.push(lines[++i].trim())
      const latex = buf.join('\n').replace(/^\$\$|\$\$$/g, '').trim()
      emit(`<div class="formula">${renderMath(latex, true)}</div>`)
      continue
    }

    // 缺项「待补」红框（不静默出卷）
    const pendMatch = line.match(/^\[\[PENDING:([^\]]+)\]\]$/)
    if (pendMatch) {
      flushParagraph(para); para = []
      emit(`<div style="color:#c0392b;border:1pt dashed #c0392b;background:#fff7f7;padding:4pt 6pt;margin:5pt 0;font-size:9pt;">⚠️ 待补：${escapeHtml(pendMatch[1])}</div>`)
      continue
    }
    // 图形占位 [[FIG:id]] 或 [[FIG:题号]]
    const figMatch = line.match(/^\[\[FIG:([^\]]+)\]\]$/)
    if (figMatch) {
      flushParagraph(para); para = []
      const fig = figMap.get(figMatch[1].toLowerCase())
      emit(figureHtml(fig, curQNo))
      continue
    }

    // 选项行（连续合并成网格）
    if (/^[A-Ha-h]\s*[.．、]\s*\S/.test(line)) {
      flushParagraph(para); para = []
      const opts = [line]
      let j = i + 1
      while (j < lines.length) {
        let t = lines[j].trim()
        if (!t) {
          let k = j + 1
          while (k < lines.length && !lines[k].trim()) k++
          if (k >= lines.length || !/^[A-Ha-h]\s*[.．、]\s*\S/.test(lines[k].trim())) break
          t = lines[k].trim(); j = k
        }
        if (!/^[A-Ha-h]\s*[.．、]\s*\S/.test(t)) break
        opts.push(t); j++
      }
      i = j - 1
      renderOptions(opts)
      // 解答题若被识别为需要留白，且这是该题最后内容 → 在 block 关闭时补答题区（见下）
      continue
    }

    if (!line) { flushParagraph(para); para = []; continue }

    // 一级标题 = 试卷名
    if (line.startsWith('# ')) {
      flushParagraph(para); para = []; closeBlock()
      if (!out.some((h) => h.includes('class="paper-title"'))) {
        // 去掉模型常带的「试卷名称：」前缀，避免标题出现「试卷名称：试卷名称：…」
        const heading = line.slice(2).replace(/^\s*试卷名称\s*[：:]\s*/, '')
        out.push(`<h1 class="paper-title">${inline(heading, mathStore)}</h1>`)
      }
      continue
    }
    // 二级标题 = 大题
    if (line.startsWith('## ')) {
      flushParagraph(para); para = []
      // ★ 换大题时，上一题若是解答题必须先补答题区，否则最后一题的作答区会凭空消失
      if (qblock && isSolutionSection()) {
        const hmm = answerHeightFor(curQNo)
        if (hmm > 0) emit(`<div class="answer-space" style="height:${hmm}mm"></div>`)
      }
      closeBlock()
      const heading = line.slice(3)
      currentSection = heading
      inAnswerSection = /参考答案|答案与解析|答案|解析/.test(heading)
      const cls = inAnswerSection ? ' class="answer-section"' : ''
      out.push(`<h2${cls}>${inline(heading, mathStore)}</h2>`)
      continue
    }
    if (line.startsWith('### ')) {
      flushParagraph(para); para = []; closeBlock()
      out.push(`<h3>${inline(line.slice(4), mathStore)}</h3>`)
      continue
    }

    // 题号/小问独立成段
    if (/^(?:\d{1,3}\s*[.．、]|[（(]\s*\d+\s*[）)])/.test(line)) {
      flushParagraph(para); para = []
      // 解答题小问之间不断块；题号行开启新块
      if (/^\d{1,3}\s*[.．、]/.test(line)) {
        // 上一题若是解答题且需要留白，先补答题区（此时 curQNo 仍是上一题）
        if (qblock && isSolutionSection()) {
          const hmm = answerHeightFor(curQNo)
          if (hmm > 0) emit(`<div class="answer-space" style="height:${hmm}mm"></div>`)
        }
        closeBlock(); openBlock()
        para = [line]; flushParagraph(para); para = []
      } else {
        // 小问：追加在当前块内
        openBlock()
        emit(`<p class="subq">${inline(line, mathStore)}</p>`)
      }
      continue
    }

    para.push(line)
  }
  flushParagraph(para)
  // 最后一题若是解答题，补答题区
  if (qblock && isSolutionSection()) {
    const hmm = answerHeightFor(curQNo)
    if (hmm > 0) emit(`<div class="answer-space" style="height:${hmm}mm"></div>`)
  }
  closeBlock()

  return out.join('\n')
}

/** 组装完整 HTML（版式 CSS 全在这里） */
export function buildAnswerSheetHtml(markdown = '') {
  const lines = String(markdown || '').split(/\r?\n/)
  let section = ''
  const questions = []
  for (const line of lines) {
    if (/^##\s+/.test(line)) { section = line.replace(/^##\s+/, '').trim(); continue }
    const m = line.match(/^\s*(\d{1,2})\s*[.．、]/)
    if (m) questions.push({ no: Number(m[1]), section })
  }
  const objective = questions.filter((q) => /单选题|多选题|选择题/.test(q.section))
  const fill = questions.filter((q) => /填空题/.test(q.section))
  const solve = questions.filter((q) => /解答题|证明题|计算题|综合题|应用题|简答题/.test(q.section))
  const other = questions.filter((q) => !objective.includes(q) && !fill.includes(q) && !solve.includes(q))
  const objCells = objective.map((q) => `<div class="ans-cell"><span class="ans-no">${q.no}.</span><span class="ans-abcd"><span>A</span><span>B</span><span>C</span><span>D</span></span></div>`).join('')
  const subRows = [...fill, ...solve, ...other].sort((a, b) => a.no - b.no).map((q) => {
    const kind = /解答题|证明题|计算题|综合题|应用题|简答题/.test(q.section) ? 'solve' : 'fill'
    return `<div class="ans-row ${kind}"><span class="ans-row-no">${q.no}.</span><span class="ans-row-label">${kind === 'solve' ? '解答区' : '作答区'}</span></div>`
  }).join('')
  return `<style>
.answer-sheet{page-break-before:always;break-before:page;font-family:"SimSun",serif;color:#111}
.answer-sheet h1{text-align:center;font-size:16pt;margin:0 0 6pt}
.answer-sheet .ans-meta{display:flex;gap:18pt;font-size:10pt;border-bottom:1pt solid #999;padding-bottom:6pt;margin-bottom:8pt}
.answer-sheet h2{font-size:11pt;margin:8pt 0 4pt;color:#c0392b;border-bottom:.8pt solid #c0392b;padding-bottom:2pt}
.ans-grid{display:grid;grid-template-columns:repeat(6,1fr);gap:3pt}
.ans-cell{border:.7pt solid #666;padding:2pt 3pt;font-size:9pt;display:flex;align-items:center;justify-content:space-between}
.ans-no{font-weight:700}
.ans-abcd{display:flex;gap:2pt}
.ans-abcd span{border:.6pt solid #444;width:12pt;height:12pt;line-height:12pt;text-align:center;font-size:8pt}
.ans-row{border:.7pt solid #666;margin:3pt 0;padding:2pt 4pt;position:relative}
.ans-row.fill{height:12mm}.ans-row.solve{height:23mm}
.ans-row-no{font-weight:700;font-size:9pt}
.ans-row-label{position:absolute;right:5pt;top:3pt;color:#888;font-size:8pt}
</style><div class="answer-sheet">
<h1>答题卡</h1>
<div class="ans-meta"><span>姓名：____________</span><span>班级：____________</span><span>考号：____________</span><span>得分：________</span></div>
<h2>一、客观题填涂区（题号 + A/B/C/D）</h2>
<div class="ans-grid">${objCells}</div>
<h2>二、主观题作答区</h2>
${subRows}
</div>`
}

export function buildExamHtml(bodyHtml, title, layout = {}, extra = {}) {
  const L = { ...DEFAULT_LAYOUT, ...layout }
  const size = String(L.paperSize).toUpperCase() === 'A3' ? 'A3' : 'A4'
  const bodyPt = FONT_PT[L.fontSize] || '12pt'
  const cols = Number(L.columns) === 2 ? 2 : 1
  const seal = L.showSeal && L.sealLine
    ? `<div class="seal-area">
  <span class="seal-vertical">姓名 · 班级 · 考号</span>
  <span class="seal-rule"></span>
  <span class="seal-blanks">姓名：____________　班级：____________　考号：____________</span>
</div>`
    : ''

  let katexCssText = ''
  try { katexCssText = readFileSync(require.resolve('katex/dist/katex.min.css'), 'utf8') } catch { /* ignore */ }

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
${katexCssText}
:root { --paper-title: ${L.titleColor}; --paper-accent: ${L.accentColor}; }
/* ★ 只声明纸张尺寸，边距交给 Puppeteer 的 margin（2026-12-03）
   两边都写 margin 时，内容区高度被算错，页脚会漂到正文中间（实测第2页）。 */
@page { size: ${size}; }
* { box-sizing: border-box; }
body { margin:0; font-family:"SimSun","Songti SC","Noto Serif CJK SC",serif; font-size:${bodyPt}; line-height:1.75; color:#1a1a1a; background:#fff; }
/* 双栏：用 CSS columns；qblock 设 break-inside:avoid 保证题目不被拦腰截断 */
.paper-body { ${cols === 2 ? 'column-count:2; column-gap:14mm; column-rule:.4pt solid #e5e5e5;' : ''} }
.paper-title { text-align:center; font-size:${cols === 2 ? '15pt' : '16pt'}; font-weight:700; color:var(--paper-title); margin:0 0 14pt; letter-spacing:1px; }
/* ★ 大题标题绝不孤行（2026-12-03）：标题后必须紧跟至少一道题。
   之前只有双栏才加 break-after:avoid，单栏"四、解答题"会被甩在页底，
   下面空一大片，是最刺眼的排版缺陷。 */
h2 { font-size:${cols === 2 ? '11pt' : '12.5pt'}; font-weight:700; color:var(--paper-accent); margin:16pt 0 9pt; padding-bottom:3pt; border-bottom:1.2pt solid var(--paper-accent); break-after:avoid; page-break-after:avoid; break-inside:avoid; }
h2 + .qblock, h2 + .options, h2 + p { break-before:avoid; page-break-before:avoid; }
h2:first-child { margin-top:0; }
h3 { font-size:11pt; margin:11pt 0 5pt; }
p { margin:0 0 8pt; }
/* 按原页：只在题号边界强制换页，不产生空白首页 */
.page-break { break-before:page; page-break-before:always; height:0; margin:0; padding:0; }
/* 整题不可跨页/跨栏切断 */
.qblock { break-inside:avoid; page-break-inside:avoid; display:block; margin-bottom:3pt; orphans:3; widows:3; }
/* ★ v2.3 分页优化：允许题目块在题内分页，避免大块题目把整页顶到下一页造成半页空白 */
${L.avoidPageGaps ? '.qblock { break-inside:auto !important; page-break-inside:auto !important; } .options, figure { break-inside:avoid; }' : ''}
.question { text-indent:0; padding-left:1.9em; position:relative; margin-bottom:7pt; font-weight:600; }
.question .qno { position:absolute; left:0; color:var(--paper-accent); font-weight:700; }
.subq { text-indent:0; padding-left:2.6em; margin:2pt 0 4pt; font-weight:400; }
.para { text-indent:0; padding-left:1.9em; font-weight:400; }
/* ★ 选项 2×2 / 4 列网格 */
.options { display:grid; gap:4pt 14pt; margin:2pt 0 10pt 1.9em; break-inside:avoid; page-break-inside:avoid; }
.options.cols-1 { grid-template-columns:1fr; }
.options.cols-2 { grid-template-columns:repeat(2,minmax(0,1fr)); }
.options.cols-3 { grid-template-columns:repeat(3,minmax(0,1fr)); }
.options.cols-4 { grid-template-columns:repeat(4,minmax(0,1fr)); }
.option { padding-left:1.5em; text-indent:0; font-weight:400; }
.option .opt-key { display:inline-block; width:1.5em; margin-left:-1.5em; font-weight:700; color:var(--paper-accent); }
.formula { text-align:center; margin:6pt 0 9pt; break-inside:avoid; }
.katex { font-size:1.05em; }
figure { margin:8pt auto 12pt; text-align:center; break-inside:avoid; page-break-inside:avoid; }
/* 竖长几何图（高>宽）需要更大高度上限，否则会被压成小图、顶点标注看不清 */
/* 配图尺寸：标准试卷几何图一般 50~80mm 宽，绝不能占半页（160mm 满宽会毁版面）。
   用 mm 固定上限，等比缩放由 object-fit 保证，绝不拉伸。 */
/* 参考卷版式：图形约 4cm 宽、黑白线稿（B/W 由渲染引擎保证） */
figure img { max-width:42mm; max-height:50mm; object-fit:contain; }
figure figcaption { margin-top:2pt; font-size:9pt; color:#555; text-align:center; }
figure { margin:5pt 0 6pt; text-align:center; break-inside:avoid; }
figure { margin:6pt auto 6pt; }
.fig-footnote{font-size:8pt;color:#888;text-align:center;margin-top:1pt;line-height:1.2}
.figure-missing { color:#B45309; background:#FEF3C7; border:.6pt dashed #D97706; border-radius:4pt; padding:3pt 8pt; margin:6pt 1.9em 10pt; font-size:9.5pt; display:inline-block; }
/* ★ 解答题答题空白区 */
.answer-space { border:.5pt dashed #cbd5e1; border-radius:3pt; background:linear-gradient(#fff,#fafafa); margin:4pt 1.9em 12pt; break-inside:avoid; }
.answer-section { margin-top:18pt; padding-top:8pt; border-top:1.2pt solid var(--paper-accent); break-before:page; }
strong { font-weight:700; }
.seal-area { position:relative; height:80pt; margin:0 0 6pt; break-inside:avoid; }
.seal-vertical { position:absolute; left:0; top:0; height:80pt; writing-mode:vertical-rl; white-space:nowrap; font-size:7pt; color:#bbb; letter-spacing:1pt; }
.seal-rule { position:absolute; left:17pt; top:0; bottom:0; border-left:.4pt dashed #d8d8d8; }
.seal-blanks { position:absolute; left:26pt; top:4pt; font-size:8pt; color:#9a9a9a; }
</style></head><body>${seal}<div class="paper-body">${bodyHtml}</div>${extra.answerSheetHtml || ''}</body></html>`
}

function browserExecutable() {
  const cands = [
    process.env.PUPPETEER_EXECUTABLE_PATH,
    // Linux（生产）兜底：环境变量缺失时仍能找到 headless shell
    '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell',
    '/usr/bin/chromium-browser',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
    // Windows（本地）兜底
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ].filter(Boolean)
  for (const p of cands) if (existsSync(p)) return p
  try { const p = puppeteer.executablePath(); if (typeof p === 'string' && existsSync(p)) return p } catch { /* ignore */ }
  return undefined
}

/**
 * 生成试卷 PDF
 * @param {{markdown:string, figures?:Array, title?:string, layout?:object}} input
 * @returns {Promise<Buffer>}
 */
export async function generateExamPdf(input = {}) {
  const title = String(input.title || '试卷').slice(0, 80)
  // 模板优先：双纽线从题干方程生成；失败保留原图（不阻断整卷）
  const templated = applyLemniscateTemplates(input.markdown || '', input.figures || [])
  const bodyHtml = markdownToExamBodyHtml(input.markdown || '', templated.figures, input.layout || {})
  if (!bodyHtml.trim()) throw new Error('试卷内容为空，无法生成 PDF')
  const answerSheetHtml = input.layout && input.layout.answerSheet ? buildAnswerSheetHtml(input.markdown || '') : ''
  const html = buildExamHtml(bodyHtml, title, input.layout || {}, { answerSheetHtml })
  const exe = browserExecutable()
  const browser = await puppeteer.launch({
    headless: true, ...(exe ? { executablePath: exe } : {}),
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
  })
  try {
    const page = await browser.newPage()
    await page.setViewport({ width: 1240, height: 1754, deviceScaleFactor: 2 })
    await page.setContent(html, { waitUntil: 'networkidle0', timeout: 60000 })
    await page.evaluate(async () => {
      const imgs = Array.from(document.images)
      await Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise((r) => { img.onload = img.onerror = r }))))
      await document.fonts?.ready
    })
    const L = { ...DEFAULT_LAYOUT, ...(input.layout || {}) }
    const buffer = await page.pdf({
      format: String(L.paperSize).toUpperCase() === 'A3' ? 'A3' : 'A4',
      printBackground: true, preferCSSPageSize: true,
      displayHeaderFooter: L.pageNumbers !== false,
      headerTemplate: '<div></div>',
      // 页脚对齐浙江标准卷：「数学试题 第 1 页（共 4 页）」居中
      footerTemplate: `<div style="width:100%;font-family:SimSun,serif;font-size:9pt;color:#333;text-align:center;">${String(L.footerLabel || '数学试题')} 第 <span class="pageNumber"></span> 页（共 <span class="totalPages"></span> 页）</div>`,
      // ★ 版式基准 = _eval/refs/reference-paper.docx（A4 单栏、左右 0.75in=19mm、上 16mm、下 25mm）
      margin: { top: '16mm', bottom: '25mm', left: '19mm', right: '19mm' },
    })
    return Buffer.from(buffer)
  } finally {
    await browser.close()
  }
}

export default { markdownToExamBodyHtml, buildExamHtml, generateExamPdf, DEFAULT_LAYOUT, FIGURE_MISSING_TOKEN }
