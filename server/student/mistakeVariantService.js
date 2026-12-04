/**
 * 错题变式题生成（“举一反三”）
 *
 * 输入：一条错题（student_mistake_book 行）
 * 输出：一道同知识点、同题型的变式题（不落库，供即时练习）
 *
 * 复用学生端 aiProvider.callText（内置 DeepSeek→豆包多 provider 降级与熔断），
 * 而非教师端 questionAiService —— 后者会连带引入题库依赖，学生端不需要。
 */
import { callText } from './aiProvider.js'
import { repairJSON } from '../batch/jsonRepairEngine.js'

/** 从模型输出里截取 JSON 主体 */
function extractJson(raw) {
  const s = String(raw || '')
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start < 0 || end <= start) return s
  return s.slice(start, end + 1)
}

/**
 * 三级解析兜底（变式题专用）
 * ⚠️ 不能直接信任 repairJSON：当模型输出含未转义换行时，它会走
 *    extractObjectsByRegex 分支返回「对象数组」，导致 obj.content 为 undefined。
 *    顺序：原生 JSON.parse → repairJSON(归一化对象/数组/字符串) → 正则逐字段抽取
 */
function parseVariantJson(cut) {
  // 1) 原生解析
  try {
    const o = JSON.parse(cut)
    if (o && !Array.isArray(o) && String(o.content || '').trim()) return o
  } catch { /* 继续 */ }

  // 2) repairJSON（可能是对象 / 数组 / 字符串）
  try {
    let r = repairJSON(cut)
    if (Array.isArray(r)) {
      r = r.find((x) => x && typeof x === 'object' && 'content' in x) || null
    }
    if (typeof r === 'string') r = JSON.parse(r)
    if (r && typeof r === 'object' && !Array.isArray(r) && String(r.content || '').trim()) return r
  } catch { /* 继续 */ }

  // 3) 正则兜底：逐字段抽取（容忍未转义换行 / 非法转义）
  const str = (k) => {
    const m = cut.match(new RegExp('"' + k + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"'))
    if (!m) return ''
    return m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\t/g, '\t')
  }
  const content = str('content')
  if (!content.trim()) return null
  const om = cut.match(/"options"\s*:\s*\[([\s\S]*?)\]\s*[,}]/)
  const options = om
    ? [...om[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1].replace(/\\"/g, '"').replace(/\\n/g, '\n'))
    : []
  return {
    content,
    options,
    answer: str('answer'),
    analysis: str('analysis'),
    knowledge_point: str('knowledge_point'),
  }
}

/**
 * @param {object} mistake student_mistake_book 一行
 * @returns {Promise<{questionType,stem,options,answer,analysis,knowledgePoint,provider}>}
 */
export async function generateMistakeVariant(mistake) {
  const stem = String(mistake.stem || '').trim()
  const hasStem = !!stem && stem !== '题干缺失'
  const kp = mistake.knowledge_point || '未标注'
  const subject = mistake.subject || '数学'
  const grade = mistake.grade || '高三'
  const qtype = mistake.question_type || '单选题'

  const system = '你是资深高中数学命题教师，只输出合法 JSON，不要任何解释文字。'
  const base = `知识点：${kp}\n学科：${subject}\n年级：${grade}\n题型：${qtype}`

  const user = hasStem
    ? `${base}\n\n下面是学生做错的原题：\n题干：${stem}\n正确答案：${mistake.standard_answer || '（未知）'}\n错因：${mistake.error_type_name || mistake.error_reason || '未标注'}\n\n请生成一道【同知识点、同题型】的变式题（更换数字或情境、难度相当，禁止照抄原题）。\n只输出 JSON：{"content":"题干","options":["A. ...","B. ...","C. ...","D. ..."],"answer":"B","analysis":"详细解析","knowledge_point":"${kp}"}`
    : `${base}\n\n该错题题干缺失。请针对知识点「${kp}」生成一道该知识点的典型${qtype}（难度中等）。\n只输出 JSON：{"content":"题干","options":["A. ...","B. ...","C. ...","D. ..."],"answer":"B","analysis":"详细解析","knowledge_point":"${kp}"}`

  // ⚠️ 必须 cacheBypass：
  //   1) 变式题要求「每次都是新题」，命中缓存会让同一错题反复出同一道题
  //   2) 历史上曾有空结果被写入缓存，导致后续请求永久返回空题干
  let parsed = null
  let provider = ''
  let lastErr = ''
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await callText(system, user, {
        temperature: 0.75,
        maxTokens: 2048,
        cacheBypass: true,
        sessionId: `variant-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${attempt}`,
      })
      provider = res.provider || ''
      const cut = extractJson(res.content)
      const obj = parseVariantJson(cut)
      if (obj && typeof obj === 'object' && String(obj.content || '').trim()) {
        parsed = obj
        break
      }
      lastErr = '模型返回空题干'
      console.warn(`[mistakeVariant] 第 ${attempt} 次生成内容为空，重试…`)
    } catch (e) {
      lastErr = e?.message || String(e)
      console.warn(`[mistakeVariant] 第 ${attempt} 次生成/解析失败:`, lastErr)
    }
  }
  if (!parsed) {
    console.error('[mistakeVariant] 两次均失败:', lastErr)
    throw new Error('变式题生成失败，请重试')
  }

  const options = Array.isArray(parsed.options) ? parsed.options.map((o) => String(o)) : []
  return {
    questionType: qtype,
    stem: String(parsed.content || '').trim(),
    options,
    answer: String(parsed.answer ?? '').trim(),
    analysis: String(parsed.analysis || '').trim(),
    knowledgePoint: parsed.knowledge_point || kp,
    provider,
    // 客观题（有选项）走选择判定；无选项视为填空/解答，由前端自行判定/自评
    objective: options.length >= 2,
  }
}
