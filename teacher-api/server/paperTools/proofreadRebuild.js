/**
 * proofreadRebuild.js —— 重建卷校对台数据 + 重出 PDF（不依赖人工搬运）
 *
 * 数据源全部来自仓库现成产物：
 *   _eval/round3_acceptance/rebuild_v3_20261205/{DIFF_LIST.md,DIFF_LOG.json,PROOF_MARKS.json,rebuild_v3.pdf,*.png}
 *   _eval/round3_acceptance/real_20261204/{real01..04_result.json}
 *   _eval/round3_acceptance/rebuild_v3_20261205/vlm_questions|vlm_crops
 *   _eval/round3_fixtures/real/real01..04.jpg（原照片页）
 *
 * 铁律：
 *  1. 一次 OCR 原文不允许静默改；导出只按调用方逐条决策替换，并记录 applied/unresolved。
 *  2. 图片/表格占位符（[[FIG:x]]、markdown 表格、图缺失说明）在替换时必须保留。
 *  3. 数据缺失时 fail-closed 返回 available=false，不给前端假数据。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO = process.env.PROOFREAD_REPO_ROOT || path.resolve(__dirname, '../../..')
const PRIMARY_DIR = path.join(REPO, '_eval/round3_acceptance/rebuild_v3_20261205')
const NIGHTLY_DIR = path.join(REPO, '_eval/round3_acceptance/nightly/20261204')
const REAL_DIR = path.join(REPO, '_eval/round3_acceptance/real_20261204')
const FIXTURE_DIR = path.join(REPO, '_eval/round3_fixtures/real')
const PAGES_PY = path.join(__dirname, 'proofread_pages.py')

const TITLE = '2027届高三第七次三校联考数学试题卷（2026.10）'
const HEADER = '学校：________________　科目：数学　考试：2027届高三第七次三校联考　姓名：____________　班级：____________　学号：____________'
const TABLE1_MD = ('**表1（列联表）**\n\n'
  + '| 性别 | 喜欢盲拧 | 不喜欢盲拧 | 合计 |\n'
  + '|---|---|---|---|\n'
  + '| 男 | 22 | 8 | 30 |\n'
  + '| 女 | 8 | 12 | 20 |\n'
  + '| 合计 | 30 | 20 | 50 |\n\n')

let bundleCache = null

function exists(p) {
  try { return fs.statSync(p).isFile() } catch { return false }
}

function readText(p) {
  try { return fs.readFileSync(p, 'utf8') } catch { return '' }
}

function readJson(p, fallback = null) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return fallback }
}

function dataUrl(filePath) {
  if (!exists(filePath)) return ''
  return `data:image/png;base64,${fs.readFileSync(filePath).toString('base64')}`
}

function jpgDataUrl(filePath) {
  if (!exists(filePath)) return ''
  return `data:image/jpeg;base64,${fs.readFileSync(filePath).toString('base64')}`
}

function sha256(text) {
  return createHash('sha256').update(String(text || '')).digest('hex')
}

function resolveRebuildDir() {
  if (exists(path.join(PRIMARY_DIR, 'DIFF_LOG.json'))) return PRIMARY_DIR
  if (exists(path.join(NIGHTLY_DIR, 'DIFF_LOG.json'))) return NIGHTLY_DIR
  return ''
}

/**
 * 复刻 _scripts/rebuild_v3.py 的确定性重建逻辑（PDF/docx 同源的那份 markdown）。
 * 任何改动都必须同步改 Python 原型，避免校对台和交付卷不是同一份。
 */
function buildRebuiltMarkdown() {
  const pageBodies = []
  const pageNumbers = []
  for (let i = 1; i <= 4; i += 1) {
    const pid = `real0${i}`
    const result = readJson(path.join(REAL_DIR, `${pid}_result.json`), {})
    const lines = String(result.markdown || '')
      .split('\n')
      .filter((ln) => !ln.trim().startsWith('# '))
      .filter((ln) => !ln.includes('本页未呈现') && !ln.includes('页眉印刷标题未完整显示'))
    let body = lines.join('\n').trim()
    if (i === 1) {
      body = body.replace('$f(35)>f(25)$，则下列结论', '$f(35)>f(25)$，且 $f(30)>f(10)$，则下列结论')
      const anchor = body.indexOf('9. 一组样本数据')
      if (anchor >= 0) {
        const opt = body.indexOf('\n\nA.', anchor)
        if (opt > 0) body = `${body.slice(0, opt)}\n\n[[FIG:q9_fig]]${body.slice(opt)}`
      }
    }
    if (i === 2) {
      body = body.replace('[[FIG:p1_f1]]', '[[FIG:q10_fig]]')
      // Q15 表1：一次 OCR 不完整 → 结构化重建（Q15_TABLES.json 已有行列合计证据）
      body = removeTableBlock(body, '| 性别 | 拧魔方习惯')
      const k = body.indexOf('(1) 将表 1 补充完整')
      if (k >= 0) body = `${body.slice(0, k)}${TABLE1_MD}${body.slice(k)}`
    }
    if (i === 4) body = body.replace('[[FIG:p1_f1]]', '（图缺失：原卷为手绘示意图，按规则不转，请核对原图）')
    pageBodies.push(body)
    pageNumbers.push(findQuestionNumbers(body))
  }

  // 跨页重复的大题标题只保留一次（与 Python dedupe_heads 完全一致）
  const seen = new Set()
  const bodies = pageBodies.map((body) => body.split('\n').filter((ln) => {
    const m = ln.match(/^\s*##\s+(.*)$/)
    if (!m) return true
    const key = m[1].replace(/（.*?）/g, '').trim()
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).join('\n').trim())

  return {
    markdown: `# ${TITLE}\n\n${HEADER}\n\n${bodies.join('\n\n')}`,
    pageNumbers,
  }
}

function removeTableBlock(text, marker) {
  const lines = String(text || '').split('\n')
  const out = []
  let i = 0
  while (i < lines.length) {
    if (lines[i].trim().startsWith(marker)) {
      i += 1
      while (i < lines.length && (lines[i].trim().startsWith('|') || lines[i].trim() === '')) i += 1
      continue
    }
    out.push(lines[i])
    i += 1
  }
  return out.join('\n')
}

function findQuestionNumbers(markdown) {
  const nums = []
  String(markdown || '').split('\n').forEach((ln) => {
    const m = ln.match(/^\s*(\d{1,2})\s*[.．、]/)
    if (m) nums.push(Number(m[1]))
  })
  return nums
}

/** 按行首题号切块；保留标题/表格/图占位在题块内部，便于整块替换 */
function splitQuestionBlocks(markdown) {
  const lines = String(markdown || '').split('\n')
  const offsets = []
  let cursor = 0
  for (const line of lines) {
    offsets.push(cursor)
    cursor += line.length + 1
  }
  const starts = []
  lines.forEach((line, idx) => {
    const m = line.match(/^\s*(\d{1,2})\s*[.．、]/)
    if (m) starts.push({ no: Number(m[1]), index: idx, offset: offsets[idx] })
  })
  return starts.map((s, i) => {
    let end = markdown.length
    for (let j = i + 1; j < starts.length; j += 1) {
      end = starts[j].offset
      break
    }
    // 题块遇到下一个大题标题即结束，标题行本身留在块外
    for (let j = s.index + 1; j < lines.length; j += 1) {
      if (j < (starts[i + 1]?.index ?? lines.length) && lines[j].startsWith('## ')) {
        end = offsets[j]
        break
      }
    }
    return { no: s.no, start: s.offset, end, text: markdown.slice(s.offset, end).trim() }
  })
}

function pythonCandidates() {
  const configured = [process.env.PDF_PYTHON, process.env.CV_PYTHON].filter(Boolean)
  const defaults = process.platform === 'win32'
    ? ['python', 'python3', 'C:/Python314/python.exe']
    : ['python3', 'python']
  return [...new Set([...configured, ...defaults])]
}

function renderRebuiltPages(pdfPath, numbers) {
  if (!exists(pdfPath)) return []
  const args = [PAGES_PY, pdfPath, '110', numbers.join(',')]
  let lastError = ''
  for (const py of pythonCandidates()) {
    const r = spawnSync(py, args, {
      encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 180000,
    })
    if (r.error) { lastError = r.error.message; continue }
    const raw = String(r.stdout || '').trim()
    let data
    try { data = JSON.parse(raw) } catch {
      lastError = `重建页渲染返回异常：${(raw || r.stderr || '').slice(0, 200)}`
      continue
    }
    if (!data.ok) { lastError = data.error || '重建页渲染失败'; continue }
    return data.pages || []
  }
  throw new Error(lastError || '重建页渲染失败：无可用 PyMuPDF 解释器')
}

function loadBundleUncached() {
  const dir = resolveRebuildDir()
  if (!dir) {
    return {
      available: false,
      message: '未找到 rebuild_v3 / DIFF_LIST 数据源，校对台拒绝展示空壳',
      searched: [PRIMARY_DIR, NIGHTLY_DIR],
    }
  }
  const diffLog = readJson(path.join(dir, 'DIFF_LOG.json'), {}) || {}
  const diffText = readText(path.join(dir, 'DIFF_LIST.md'))
  const proofMarks = readJson(path.join(dir, 'PROOF_MARKS.json'), {})
  const checks = readJson(path.join(dir, 'V3_CHECKS.json'), {})
  const { markdown, pageNumbers } = buildRebuiltMarkdown()
  if (!markdown.includes('1. 已知集合')) {
    return { available: false, message: '重建 markdown 组装失败：首题缺失，拒绝交付', searched: [REAL_DIR] }
  }
  const blocks = splitQuestionBlocks(markdown)
  const blockByNo = new Map(blocks.map((b) => [b.no, b]))
  const questions = Array.isArray(diffLog.questions) ? diffLog.questions : []
  const items = questions.map((q) => {
    const no = Number(q.no)
    const page = Number(q.page) || 1
    const pid = `real0${page}`
    const secondText = readText(path.join(dir, 'vlm_questions', `${pid}_q${String(no).padStart(2, '0')}.md`)).trim()
    const block = blockByNo.get(no)
    const cropPath = path.join(dir, 'vlm_crops', `${pid}_q${String(no).padStart(2, '0')}.png`)
    return {
      no,
      page,
      status: String(q.status || ''),
      detail: String(q.detail || ''),
      defaultChoice: String(q.default || ''),
      pageVlmStatus: String(q.page_vlm_status || ''),
      diffs: Array.isArray(q.diffs) ? q.diffs : [],
      formulaErrors: q.formula_errors || { first: [], second: [] },
      numsOnlyFirst: Array.isArray(q.nums_only_first) ? q.nums_only_first : [],
      numsOnlySecond: Array.isArray(q.nums_only_second) ? q.nums_only_second : [],
      firstText: block?.text || '',
      secondText,
      rebuiltText: block?.text || '',
      originalCropDataUrl: dataUrl(cropPath),
      proofMark: Array.isArray(proofMarks?.marks) && proofMarks.marks.some((m) => Number(m.no) === no),
    }
  })

  const figures = [
    {
      id: 'q9_fig',
      dataUrl: dataUrl(path.join(dir, 'q9_fig_clean.png')),
      caption: '第9题图（原照片裁切，已过脏图门禁）',
    },
    {
      id: 'q10_fig',
      dataUrl: dataUrl(path.join(dir, 'q10_fig_clean.png')),
      caption: '第10题图（原照片裁切 + 清洗）',
    },
  ].filter((f) => f.dataUrl)

  const rebuiltPdf = path.join(dir, 'rebuild_v3.pdf')
  const allNumbers = [...new Set(pageNumbers.flat())].sort((a, b) => a - b)
  const rebuiltPages = renderRebuiltPages(rebuiltPdf, allNumbers)
  const pages = []
  const anchorByNo = {}
  rebuiltPages.forEach((rp) => {
    (rp.anchors || []).forEach((a) => {
      if (!anchorByNo[a.no]) anchorByNo[a.no] = { page: Number(rp.index), rect: { x0: a.x0, y0: a.y0, x1: a.x1, y1: a.y1 } }
    })
  })
  for (let i = 1; i <= Math.max(4, rebuiltPages.length); i += 1) {
    const pid = `real0${i}`
    const rp = rebuiltPages.find((p) => Number(p.index) === i) || { anchors: [], base64: '', width: 0, height: 0 }
    pages.push({
      index: i,
      originalDataUrl: jpgDataUrl(path.join(FIXTURE_DIR, `${pid}.jpg`)),
      rebuiltDataUrl: rp.base64 ? `data:image/png;base64,${rp.base64}` : '',
      width: rp.width,
      height: rp.height,
      anchors: Array.isArray(rp.anchors) ? rp.anchors : [],
      questions: pageNumbers[i - 1] || [],
    })
  }

  return {
    available: true,
    title: String(diffLog?.title || TITLE),
    sourceDir: dir,
    source: {
      docx: exists(path.join(dir, 'rebuild_v3.docx')) ? path.join(dir, 'rebuild_v3.docx') : '',
      pdf: exists(rebuiltPdf) ? rebuiltPdf : '',
      diffList: exists(path.join(dir, 'DIFF_LIST.md')) ? path.join(dir, 'DIFF_LIST.md') : '',
      diffLogSha256: sha256(readText(path.join(dir, 'DIFF_LOG.json'))),
    },
    summary: {
      total: Number(diffLog?.summary?.total) || items.length,
      pass: Number(diffLog?.summary?.pass) || 0,
      manual: Number(diffLog?.summary?.manual) || 0,
      closed: Number(diffLog?.summary?.closed) || 0,
      skipped: Number(diffLog?.summary?.skip) || 0,
    },
    diffListMarkdown: diffText,
    systemCorrections: Array.isArray(diffLog.system_corrections)
      ? diffLog.system_corrections.map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))
      : [],
    checks: checks?.figures || [],
    pages,
    anchorByNo,
    items,
    markdown,
    markdownSha256: sha256(markdown),
    figures,
  }
}

export function getProofreadBundle() {
  const dir = resolveRebuildDir()
  if (!dir) return { available: false, message: '未找到校对台数据源', searched: [PRIMARY_DIR, NIGHTLY_DIR] }
  try {
    const stamp = [
      fs.statSync(path.join(dir, 'DIFF_LOG.json')).mtimeMs,
      fs.statSync(path.join(dir, 'rebuild_v3.pdf')).mtimeMs,
      process.platform,
    ].join('|')
    if (bundleCache?.stamp === stamp) return bundleCache.bundle
    const bundle = loadBundleUncached()
    bundleCache = { stamp, bundle }
    return bundle
  } catch (e) {
    return { available: false, message: String(e?.message || e).slice(0, 300) }
  }
}

function keepMarkers(originalText, nextText) {
  const preserved = []
  originalText.split('\n').forEach((ln) => {
    const t = ln.trim()
    if (/^\[\[FIG:/.test(t) || /^\|/.test(t) || /图缺失/.test(t) || /^##\s/.test(t)) preserved.push(t)
  })
  let result = String(nextText || '').trim()
  for (const marker of preserved) {
    const probe = marker.startsWith('|') ? marker.slice(0, 16) : marker
    if (!result.includes(probe)) result += `\n\n${marker}`
  }
  return { text: result, preserved }
}

/**
 * 按逐条决策重出 PDF。未确认项保留一次 OCR 原文，并在 unresolved 里显式列出。
 */
export async function exportProofreadPdf(decisions = []) {
  const bundle = getProofreadBundle()
  if (!bundle.available) throw new Error(bundle.message || '校对台数据不可用')
  const list = Array.isArray(decisions) ? decisions : []
  const allowed = new Set(['approve', 'second', 'edit', 'manual'])
  const clean = []
  for (const d of list) {
    const no = Number(d?.no)
    const action = String(d?.action || '')
    if (!Number.isInteger(no) || no < 1 || no > 60 || !allowed.has(action)) continue
    const text = String(d?.text || '').slice(0, 8000)
    if (action === 'edit' && !text.trim()) continue
    clean.push({ no, action, text })
  }
  if (!clean.length) throw new Error('没有有效的逐条决策，拒绝重出 PDF')

  const itemByNo = new Map(bundle.items.map((i) => [i.no, i]))
  const blocks = splitQuestionBlocks(bundle.markdown)
  const blockByNo = new Map(blocks.map((b) => [b.no, b]))
  const edits = []
  const applied = []
  for (const d of clean) {
    const item = itemByNo.get(d.no)
    const block = blockByNo.get(d.no)
    if (!item || !block) continue
    if (d.action === 'approve' || d.action === 'manual') {
      applied.push({ no: d.no, action: d.action, changed: false })
      continue
    }
    const source = d.action === 'second' ? item.secondText : d.text
    if (!source?.trim()) {
      applied.push({ no: d.no, action: d.action, changed: false, reason: '二次识别文本为空，保留原值' })
      continue
    }
    const { text, preserved } = keepMarkers(item.rebuiltText, source)
    edits.push({ no: d.no, start: block.start, end: block.end, text: text.trim() })
    applied.push({ no: d.no, action: d.action, changed: true, preserved, sha256: sha256(text) })
  }
  // 倒序替换，避免前面的插入改变后面的 offset
  let markdown = bundle.markdown
  edits.sort((a, b) => b.start - a.start).forEach((e) => {
    markdown = `${markdown.slice(0, e.start)}${e.text}${markdown.slice(e.end)}`
  })
  const unresolved = bundle.items
    .filter((i) => !clean.some((d) => d.no === i.no && d.action !== 'manual'))
    .map((i) => ({ no: i.no, status: i.status }))

  const { generateExamPdf } = await import('./examLayoutEngine.js')
  const layout = {
    paperSize: 'A4', columns: 1, pageNumbers: true, footerLabel: '数学试题',
    showSeal: false, answerSpace: 'none', titleColor: '#1a1a1a', accentColor: '#1a1a1a',
    fontSize: '五号',
  }
  const buffer = await generateExamPdf({ markdown, figures: bundle.figures, title: bundle.title, layout })
  return {
    success: true,
    pdfBase64: buffer.toString('base64'),
    bytes: buffer.length,
    title: bundle.title,
    markdownSha256: sha256(markdown),
    applied,
    unresolved,
    changedCount: edits.length,
    generatedAt: new Date().toISOString(),
  }
}
