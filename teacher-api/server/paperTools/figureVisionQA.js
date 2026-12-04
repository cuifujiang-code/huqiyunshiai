/**
 * Vision-QA 图文一致性门禁（2026-12-04 P0 刮骨重构）
 * ==========================================================
 * 铁律变更：视觉模型**不再判断任何几何正确性**。
 * 它没有三维拓扑计算能力，让它数棱、判虚线、看比例，只会反复瞎猜、
 * 造成重试死循环和“越修越错”。
 *
 * 现在的职责边界：
 *   ✅ 视觉模型（本文件）：粗粒度语义确认（题干说四棱锥，图里是不是四棱锥）
 *                          + 画面质量（水印/logo/模糊/裁切/机械变量名）
 *   ❌ 视觉模型不碰：顶点数、棱数、虚实线、比例、坐标轴、点是否在棱上
 *   ✅ 代码断言（figureGeometryAssert.js）：上述全部几何判断，确定性计算
 */
import { callDoubaoVisionAI } from '../doubaoClient.js'

/** 确定性故障注入：评估“视觉服务宕机时是否立即挂起”用，不依赖真实欠费 */
function forcedDown() {
  return process.env.PAPER_VISION_FORCE_DOWN === '1'
}

const SEMANTIC_SYSTEM = `你是数学题图审员，只做**粗粒度对象确认**，不判断任何几何细节。

判据（只这四条）：
1. 题干说四棱锥，图里必须画的是四棱锥；说长方体/圆柱/椭圆，图里也必须是对应对象。
   对象类型不符 → REJECT。
2. 「铁块 / 容器 / 工件 / 材料」是材料或用途描述，**不能**据此改变题干明示的几何体。
   例如「正四棱锥铁块」必须画正四棱锥，画成长方体 → REJECT。
3. 图中出现题干完全没有的第二个主体（另一几何体、函数图像、广告图）→ REJECT。
4. 画面模糊到无法辨认对象类型 → REJECT。

严禁判断：点的位置、棱的虚实、图形比例、坐标轴、标注是否压线——这些由代码负责，不由你判断。

只输出 JSON，不要 markdown、不要解释：
{"verdict":"PASS"或"REJECT",
 "stem_says":"题干对象（不超过24字）",
 "figure_says":"图中对象（不超过24字）",
 "reason":"不超过30字"}`
const MATCH_SYSTEM = `你是教辅书质检员，唯一职责是判断「这张图是不是这道题的配图」。

只按五条判：
1. 图形类型一致：题干说四棱锥，图就必须是四棱锥；说双曲线就必须是双曲线。
2. 图必须是题目配图：logo、水印、广告横幅、选项文字条、单个公式片段 → REJECT。
3. 画质不合格：手写涂鸦/划线/圈注、黑色噪点/污渍/阴影、明显拍照裁剪痕迹（透视倾斜、灰黄底、边缘残缺）→ REJECT。
4. 题干说"如图"但图片与题干毫无关系 → REJECT。
5. 图片模糊到无法辨认图形类型 → REJECT。

注意：题目本身是印刷图、只是被学生用笔在上面画了几笔，也属于画质不合格（必须重绘干净图，而不是直接用原图）。

不要判断点的位置、棱的虚实、比例、坐标轴（由代码负责）。

只输出 JSON：{"verdict":"PASS"或"REJECT","reason":"不超过20字","figure_says":"图中画的是什么"}`

function extractJson(text) {
  const s = String(text || '')
  const i = s.indexOf('{')
  if (i < 0) return null
  let depth = 0, inStr = false, esc = false
  for (let k = i; k < s.length; k++) {
    const c = s[k]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) return JSON.parse(s.slice(i, k + 1)) }
  }
  return null
}

/**
 * 图文匹配（粗粒度语义，仅用于 CV 原图场景）
 * @param {{stem:string, imageBase64:string, mimeType?:string, timeoutMs?:number, signal?:AbortSignal}} opts
 */
export async function checkFigureMatchesQuestion({ stem, imageBase64, mimeType = 'image/png', timeoutMs = 45000, signal } = {}) {
  if (!stem || !imageBase64) return { verdict: 'REJECT', reason: '缺题干或缺图', figureSays: '' }
  if (forcedDown()) throw new Error('VISION_SERVICE_DOWN（PAPER_VISION_FORCE_DOWN=1 注入）')
  const userPrompt = `【题干】\n${String(stem).slice(0, 800)}\n\n请判断所附图片是否为该题的配图，按要求输出 JSON。`
  const raw = await Promise.race([
    callDoubaoVisionAI(MATCH_SYSTEM, userPrompt, imageBase64, mimeType, { temperature: 0.1, signal }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('vision timeout')), timeoutMs)),
  ])
  const text = typeof raw === 'string' ? raw : (raw?.text || raw?.content || JSON.stringify(raw))
  try {
    const j = extractJson(text)
    if (j && (j.verdict === 'PASS' || j.verdict === 'REJECT')) {
      return { verdict: j.verdict, reason: String(j.reason || '').slice(0, 60), figureSays: String(j.figure_says || '').slice(0, 60), raw: text }
    }
  } catch { /* fallthrough */ }
  return { verdict: 'REJECT', reason: '质检响应无法解析，按不通过处理', figureSays: '', raw: text }
}

// ---------------------------------------------------------------------------
// 画面质量终审（只查“能不能印”，不查几何）
// ---------------------------------------------------------------------------
const QUALITY_SYSTEM = `你是印前质检员，只检查画面能否直接印刷。**不要判断任何几何是否正确**——
几何类型、顶点、棱的虚实、比例、坐标轴都已由代码断言完成，不在你的职责内。

只查五项，任一命中即 REJECT：
1. 画面质量：清晰可辨、无大面积糊团、图形未被裁出画面、留白合理。
2. 手写与涂鸦：铅笔/钢笔/红蓝笔的划线、圈注、箭头、草稿辅助线、批改痕迹 → REJECT。
3. 黑色噪点与污渍：墨点、阴影、纸张纹理、摩尔纹、扫描噪点、灰黄底色 → REJECT。
4. 拍照裁剪产物：明显透视倾斜、边缘残缺、光照不均、模糊发虚 → REJECT。
5. 异物与空图：水印、logo、广告、二维码、选项文字条；几乎空白或只剩一两个孤立点 → REJECT。
   出现 DRot、rq1a、Lb3 这类程序变量名 → REJECT。

只输出一个 JSON，不要 markdown、不要解释：
{"verdict":"PASS"或"REJECT",
 "quality":{"ok":true/false,"note":"不超过24字"},
 "reason":"不超过24字"}`
function normalizeSub(v) {
  if (!v) return { ok: false, note: '' }
  return { ok: v.ok === true, note: String(v.note || '').slice(0, 60) }
}

/**
 * 画面质量终审（fail-closed）。只判断水印/模糊/裁切/机械命名，不判断几何。
 * @param {{stem:string, imageBase64:string, mimeType?:string, timeoutMs?:number, nonce?:string, signal?:AbortSignal}} opts
 */
export async function checkFigureQuality({ stem, imageBase64, mimeType = 'image/png', timeoutMs = 60000, nonce = '', signal } = {}) {
  if (!imageBase64) return { verdict: 'REJECT', reason: '缺图', sub: {}, structureSays: '' }
  if (forcedDown()) throw new Error('VISION_SERVICE_DOWN（PAPER_VISION_FORCE_DOWN=1 注入）')
  const userPrompt = `【题干（仅供识别对象，不要求你判断几何）】\n${String(stem || '').slice(0, 600)}\n【复核批次】${nonce || Date.now()}\n\n请审查画面质量并按要求输出 JSON。几何正确性已由代码校验，不要评价。`
  const raw = await Promise.race([
    callDoubaoVisionAI(QUALITY_SYSTEM, userPrompt, imageBase64, mimeType, { temperature: 0.1, signal }),
    new Promise((_, rej) => setTimeout(() => rej(new Error('vision timeout')), timeoutMs)),
  ])
  const text = typeof raw === 'string' ? raw : (raw?.text || raw?.content || JSON.stringify(raw))
  try {
    const j = extractJson(text)
    if (j && (j.verdict === 'PASS' || j.verdict === 'REJECT')) {
      const quality = normalizeSub(j.quality)
      const verdict = j.verdict === 'PASS' && quality.ok ? 'PASS' : 'REJECT'
      return {
        verdict,
        reason: String(j.reason || (quality.ok ? '通过' : `画面质量不达标：${quality.note}`)).slice(0, 60),
        sub: { quality },
        hardFail: verdict === 'PASS' ? [] : ['quality'],
        structureSays: quality.note,
        raw: text,
      }
    }
  } catch { /* fallthrough */ }
  return { verdict: 'REJECT', reason: '质检响应无法解析，按不通过处理', sub: {}, hardFail: ['parse'], structureSays: '', raw: text }
}

/** @deprecated 旧名兼容：内部已改为画面质量终审（不再判几何） */
export async function checkGgbExpertFigure(opts = {}) {
  return checkFigureQuality(opts)
}

/** @deprecated 旧名兼容 */
export async function checkGgbStructureSanity(opts = {}) {
  const r = await checkFigureQuality(opts)
  return { verdict: r.verdict, reason: r.reason, structureSays: r.structureSays, sub: r.sub, raw: r.raw }
}

/**
 * ★ 形实一致性粗粒度终审（2026-12-04 收敛）
 * 只回答「题干说的对象类型，与图中画的是不是同一类」，不做任何几何细节判断。
 */
export async function checkStemFigureSemantics({ stem, imageBase64, mimeType = 'image/png', timeoutMs = 45000, nonce = '', signal } = {}) {
  const textStem = String(stem || '').trim()
  if (!textStem || !imageBase64) {
    return { verdict: 'REJECT', reason: '缺题干或缺生成图（无法做形实一致性终审）', stemSays: '', figureSays: '' }
  }
  if (forcedDown()) {
    return { verdict: 'REJECT', reason: 'VISION_SERVICE_DOWN（PAPER_VISION_FORCE_DOWN=1 注入）', stemSays: '', figureSays: '' }
  }
  const userPrompt = [
    `【题干（唯一权威）】\n${textStem.slice(0, 1000)}`,
    `【复核批次】${nonce || Date.now()}（本批次不得复用历史缓存结果）`,
    '',
    '请判断：题干说的研究对象，与图中画出的对象，是不是同一类？只做粗粒度类型确认，不要判断点的位置/棱的虚实/比例/坐标轴。按要求输出 JSON。',
  ].join('\n')
  let raw = ''
  try {
    const resp = await Promise.race([
      callDoubaoVisionAI(SEMANTIC_SYSTEM, userPrompt, imageBase64, mimeType, {
        temperature: 0.05, maxTokens: 500, label: 'Figure-SemanticQA', signal,
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('vision timeout')), timeoutMs)),
    ])
    raw = typeof resp === 'string' ? resp : (resp?.text || resp?.content || JSON.stringify(resp))
    const j = extractJson(raw)
    if (j && (j.verdict === 'PASS' || j.verdict === 'REJECT')) {
      return {
        verdict: j.verdict,
        reason: String(j.reason || '').slice(0, 80),
        stemSays: String(j.stem_says || '').slice(0, 60),
        figureSays: String(j.figure_says || '').slice(0, 60),
        raw,
      }
    }
  } catch (e) {
    return { verdict: 'REJECT', reason: `视觉终审不可用：${String(e?.message || e).slice(0, 60)}`, stemSays: '', figureSays: '', raw }
  }
  return { verdict: 'REJECT', reason: '视觉终审响应无法解析，按不通过处理', stemSays: '', figureSays: '', raw }
}

export default {
  checkFigureMatchesQuestion,
  checkGgbStructureSanity,
  checkGgbExpertFigure,
  checkFigureQuality,
  checkStemFigureSemantics,
}
