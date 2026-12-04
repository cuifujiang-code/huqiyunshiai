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
import { SHAPE_TEMPLATES } from './ggbTextbookFigure.js'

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

  let red = null
  try {
    red = await Promise.race([
      specRedraw({ stem: text, caption, signal }),   // ★ 不传 imageBase64：0 次读图
      new Promise((_, rej) => setTimeout(() => rej(new Error(`标准重绘超时（${budgetMs}ms）`)), budgetMs)),
    ])
  } catch (e) {
    return { ok: false, reason: `specRedraw 失败：${String(e?.message || e).slice(0, 160)}`, elapsedMs: Date.now() - started }
  }
  if (!red?.dataUrl || !red.spec) {
    return { ok: false, reason: '模板未命中（无结构级结果）', elapsedMs: Date.now() - started }
  }
  const shape = String(red.spec.shape || '')
  if (!shape || !SHAPE_TEMPLATES[shape]) {
    return { ok: false, reason: `shape 未在模板库：${shape || '(空)'}`, spec: red.spec, elapsedMs: Date.now() - started }
  }
  let geo = null
  try {
    geo = assertFigureGeometry(red.spec)
  } catch (e) {
    geo = { ok: false, error: String(e?.message || e) }
  }
  if (!geo?.ok) {
    let detail = geo?.error || ''
    try {
      const fc = failingChecks(red.spec)
      const arr = Array.isArray(fc) ? fc : (fc?.checks || [])
      detail = arr.filter((c) => c && c.ok === false).slice(0, 3).map((c) => `${c.name || c.code}: ${c.detail || ''}`).join('; ') || detail
    } catch { /* ignore */ }
    return { ok: false, reason: `几何断言失败：${String(detail || '未通过').slice(0, 160)}`, spec: red.spec, elapsedMs: Date.now() - started }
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

export default { standardRedraw, NOTE_STANDARD_REDRAW }
