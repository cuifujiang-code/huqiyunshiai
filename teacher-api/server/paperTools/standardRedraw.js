/**
 * standardRedraw.js —— 低清「标准重绘」通道（B1，2026-12-04）
 * =============================================================
 * 定位：原卷裁切低于 260px（手机远拍/压缩）时，**不读图**，只用题干做「标准几何体重绘」。
 *   - 这不是 1:1 复刻：交付时必须带脚注「标准重绘（非原卷复刻）」，避免老师误认；
 *   - 只编排、不新建渲染器：specRedraw（SHAPE_TEMPLATES 数学模板）→ 几何断言 → 交付；
 *   - 铁律：低清图 0 次读图（绝不把 imageBase64 传给模型，避免低清脏图把结构带偏）；
 *     模板不命中 / 几何断言不过 → 返回 ok:false，调用方留白，**绝不返回未验证示意图**。
 */
import { specRedraw } from './figureSpecRedraw.js'
import { assertFigureGeometry, failingChecks } from './figureGeometryAssert.js'
import { SHAPE_TEMPLATES, applyShapeTemplate } from './ggbTextbookFigure.js'
import { FACES, occludedEdgeSet, edgeKey } from './geometryOcclusion.js'

/** 确定性虚实线纠正：AI 的 extraSegments/extraDashed 按遮挡重算重排（不读图、不丢线）。
 *  说明：仅在模板声明了 FACES 时生效；折叠梯形的折前轮廓（AB/AD）由模板自身固定为虚线。 */
function normalizeHiddenLines(spec) {
  if (!spec || typeof spec !== 'object') return spec
  const faces = FACES[spec.shape]
  if (!faces) return spec
  const segs = Array.isArray(spec.extraSegments) ? spec.extraSegments.filter(Array.isArray) : []
  const dash = Array.isArray(spec.extraDashed) ? spec.extraDashed.filter(Array.isArray) : []
  if (!segs.length && !dash.length) return spec
  let points = null
  try {
    const applied = applyShapeTemplate({ ...spec, extraSegments: [], extraDashed: [] })
    points = applied?.points || null
  } catch { points = null }
  if (!points) return spec
  const all = [...segs, ...dash].filter((e) => points[e[0]] && points[e[1]])
  const hide = occludedEdgeSet(points, all, faces)
  const correctedSeg = []
  const correctedDash = []
  for (const e of all) (hide.has(edgeKey(e[0], e[1])) ? correctedDash : correctedSeg).push(e)
  return { ...spec, extraSegments: correctedSeg, extraDashed: correctedDash }
}


export const NOTE_STANDARD_REDRAW = '标准重绘（非原卷复刻）'

/**
 * @param {{stem?:string, caption?:string, signal?:AbortSignal, budgetMs?:number}} opts
 *   ⚠️ 故意不接收 imageBase64：低清通道不允许读图（用户硬约束）。
 * @returns {Promise<{ok:boolean, dataUrl?:string, width?:number, height?:number,
 *   spec?:object, engine?:'template', note?:string, elapsedMs?:number, reason?:string}>}
 */
export async function standardRedraw({ stem = '', caption = '', signal, budgetMs = 120000 } = {}) {
  const started = Date.now()
  const text = String(stem || '').trim()
  if (text.length < 6) return { ok: false, reason: '题干过短，无法确定标准几何体' }

  // 最多 2 次：几何断言失败时把「确定性断言结论」作为 feedback 再让模型修一次结构（仍不读图）
  let red = null
  let lastReason = ''
  let lastSpec = null
  for (let attempt = 0; attempt < 3; attempt++) {
    const feedback = attempt === 0 ? '' : `上一次结构未通过确定性几何断言：${lastReason}。请按题干修正虚实线/遮挡关系或去掉原图不存在的辅助线，只输出结构 JSON。`
    try {
      red = await Promise.race([
        specRedraw({ stem: text, caption, signal, feedback }),   // ★ 不传 imageBase64：0 次读图
        new Promise((_, rej) => setTimeout(() => rej(new Error(`标准重绘超时（${budgetMs}ms）`)), budgetMs)),
      ])
    } catch (e) {
      lastReason = `specRedraw 失败：${String(e?.message || e).slice(0, 120)}`
      continue
    }
    if (!red?.dataUrl || !red.spec) { lastReason = '模板未命中（无结构级结果）'; continue }
    red.spec = normalizeHiddenLines(red.spec)
    lastSpec = red.spec
    const shape = String(red.spec.shape || '')
    // 坐标图模板是 shape:'none' + conic 参数：它有确定性断言，不能被「标准几何体」白名单误杀。
    const isConic = !!(red.spec.conic || red.spec.conicMeta)
    if (!isConic && (!shape || !SHAPE_TEMPLATES[shape])) { lastReason = `shape 未在模板库：${shape || '(空)'}`; continue }
    let geo = null
    try { geo = assertFigureGeometry(red.spec) } catch (e) { geo = { ok: false, error: String(e?.message || e) } }
    if (!geo?.ok) {
      let detail = geo?.error || ''
      try {
        const fc = failingChecks(red.spec)
        const arr = Array.isArray(fc) ? fc : (fc?.checks || [])
        detail = arr.filter((c) => c && c.ok === false).slice(0, 3).map((c) => `${c.name || c.code}: ${c.detail || ''}`).join('; ') || detail
      } catch { /* ignore */ }
      lastReason = `几何断言失败：${String(detail || '未通过').slice(0, 160)}`
      continue
    }
    return {
      ok: true,
      dataUrl: red.dataUrl,
      width: red.width,
      height: red.height,
      spec: red.spec,
      engine: 'template',
      note: NOTE_STANDARD_REDRAW,
      elapsedMs: Date.now() - started,
    }
  }
  return { ok: false, reason: lastReason || '标准重绘未成功', spec: lastSpec || null, elapsedMs: Date.now() - started }
}

export default { standardRedraw, NOTE_STANDARD_REDRAW }
