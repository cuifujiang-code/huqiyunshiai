/**
 * 排版智能体 · 极致断言
 * ------------------------------------------------------------------
 * 铁律（用户定义）：
 *   1. 生成的 HTML/PDF 正文中「裸奔源码」必须为 0 处：
 *      —— 未被渲染的 $...$ 公式源码、未被转成图片的 <img> 文本。
 *   2. 解答题必须留出答题空白区（.answer-space）。
 *
 * 判定：任一不满足 → 该题排版环节 FAIL（0 分）。
 */
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PARENT = path.resolve(HERE, '..', '..')
const APP_ROOT = path.basename(PARENT) === 'teacher-api' ? PARENT : path.join(PARENT, 'teacher-api')
const { markdownToExamBodyHtml, buildExamHtml } = await import(
  pathToFileURL(path.join(APP_ROOT, 'server/paperTools/examLayoutEngine.js')).href
)

/** 从 HTML 中提取「可见纯文本」：去 style/script、去标签、还原实体 */
function visibleText(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

/**
 * @param {{markdown:string, figures?:Array, layout?:object, is_solution?:boolean, case_id?:string}} input
 */
export function assertLayout({ markdown, figures = [], layout = {}, is_solution = false, case_id = '' }) {
  const bodyHtml = markdownToExamBodyHtml(markdown || '', figures, layout)
  const fullHtml = buildExamHtml(bodyHtml, '评测卷', layout)

  // 只看正文可见文本，避免把 <style> 里的 CSS 美元符误判
  const text = visibleText(bodyHtml)

  // ① 裸奔公式：正文里仍出现 $...$（KaTeX 正常渲染后不应有）
  const bareMath = text.match(/\$(?!\$)[^$\n]{1,300}\$/g) || []
  // ② 裸奔 <img> 文本：正文里出现字面 <img（说明没被渲染成标签）
  const bareImg = text.match(/<img\b[^>]*>?/gi) || []
  // ③ 其它常见裸奔：未渲染的 [[FIG:xxx]] 占位
  const bareFig = text.match(/\[\[FIG:[^\]]+\]\]/g) || []

  const bareCount = bareMath.length + bareImg.length + bareFig.length

  // ④ 解答题留白
  const hasAnswerSpace = /class="answer-space"/.test(bodyHtml)
  const answerSpaceOk = !is_solution || hasAnswerSpace

  const checks = [
    { key: 'no_bare_source', label: '无裸奔源码', pass: bareCount === 0, detail: `公式${bareMath.length} 图片${bareImg.length} 占位${bareFig.length}` },
    { key: 'answer_space', label: '解答题留白', pass: answerSpaceOk, detail: is_solution ? (hasAnswerSpace ? '有答题区' : '缺答题区') : '非解答题跳过' },
  ]
  const passed = checks.every((c) => c.pass)

  return {
    agent: 'layout', case_id, passed,
    score: passed ? 100 : 0,
    checks,
    sample: bareCount ? visibleText(bodyHtml).slice(0, 200) : '',
    html_bytes: fullHtml.length,
    body_bytes: bodyHtml.length,
  }
}

export default { assertLayout }
