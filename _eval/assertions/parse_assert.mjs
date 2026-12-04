/**
 * 解析智能体 · 极致断言
 * ------------------------------------------------------------------
 * 铁律（用户定义）：
 *   1. 选择题提取的 Markdown 必须包含完整的 A/B/C/D 选项，少一个即判 0 分。
 *   2. 每道题必须生成 summary（点睛评析），且 ≤50 字。
 *
 * 评测链路（真实调用）：
 *   ocr_text → recomposeExamMarkdown（LLM 版面感知重组）→ Markdown
 *   Markdown → callText 生成 summary → 校验
 */
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PARENT = path.resolve(HERE, '..', '..')
const APP_ROOT = path.basename(PARENT) === 'teacher-api' ? PARENT : path.join(PARENT, 'teacher-api')
const { recomposeExamMarkdown } = await import(
  pathToFileURL(path.join(APP_ROOT, 'server/paperTools/examMarkdownRecomposer.js')).href
)
const { callText } = await import(
  pathToFileURL(path.join(APP_ROOT, 'server/student/aiProvider.js')).href
)

function extractJson(raw) {
  const s = String(raw || '')
  const a = s.indexOf('{'); const b = s.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  try { return JSON.parse(s.slice(a, b + 1)) } catch { return null }
}

/** 检查 Markdown 中是否出现全部指定选项字母（行首 A. / B、 等） */
function hasAllOptions(markdown, required) {
  if (!required.length) return { ok: true, found: [], missing: [] }
  const found = required.filter((k) => new RegExp(`(?:^|\\n)\\s*${k}\\s*[.．、)）]`, 'm').test(markdown))
  const missing = required.filter((k) => !found.includes(k))
  return { ok: missing.length === 0, found, missing }
}

/**
 * @param {{ocr_text:string, required_options:string[], require_summary:boolean, case_id?:string, answer?:string}} input
 */
export async function assertParse({ ocr_text, required_options = [], require_summary = true, case_id = '', answer = '' }) {
  const checks = []
  let markdown = ''
  let summary = ''
  let err = ''

  // ① 版面感知重组
  try {
    const r = await recomposeExamMarkdown(ocr_text, { title: '', subject: '数学', grade: '高中' })
    markdown = r.markdown || ''
    const opt = hasAllOptions(markdown, required_options)
    checks.push({
      key: 'options_complete',
      label: '选项完整',
      pass: opt.ok,
      detail: required_options.length
        ? `需 ${required_options.join('')}｜找到 ${opt.found.join('') || '无'}${opt.missing.length ? `｜缺 ${opt.missing.join('')}` : ''}`
        : '非选择题，跳过',
    })
  } catch (e) {
    err = e?.message || String(e)
    checks.push({ key: 'options_complete', label: '选项完整', pass: false, detail: `重组失败：${err.slice(0, 60)}` })
  }

  // ② 点睛评析 summary（≤50 字）
  if (require_summary) {
    try {
      const resp = await callText(
        '你是资深高中数学教研员。只输出一个 JSON 对象，不要 markdown、不要解释：{"summary":"一段不超过50字的中文点评，点出本题易错点或核心考点"}',
        `【题目】${String(markdown || ocr_text).slice(0, 1200)}\n【参考答案】${String(answer || '（无）').slice(0, 300)}\n请生成点睛评析。`,
        { temperature: 0.2, maxTokens: 300, cacheBypass: true, sessionId: `eval-summary-${case_id}-${Date.now()}`, label: 'eval-summary' },
      )
      const j = extractJson(resp?.content || resp) || {}
      summary = String(j.summary || '').trim()
      const lenOk = summary.length > 0 && summary.length <= 50
      checks.push({
        key: 'summary',
        label: '点睛评析≤50字',
        pass: lenOk,
        detail: summary ? `${summary.length} 字：${summary.slice(0, 40)}` : '未生成 summary',
      })
    } catch (e) {
      checks.push({ key: 'summary', label: '点睛评析≤50字', pass: false, detail: `生成失败：${(e?.message || e).slice(0, 50)}` })
    }
  }

  const passed = checks.every((c) => c.pass)
  return {
    agent: 'parse', case_id, passed,
    score: passed ? 100 : 0,
    checks,
    markdown,                    // 完整产物，供排版环节复用
    markdown_chars: markdown.length,
    markdown_preview: markdown.slice(0, 400),
    summary,
  }
}

export default { assertParse }
