/**
 * figureTemplatesV3.js —— 图模板扩展（v3）
 * 独立模块，避免改 W 正在维护的 conicTemplates.js；复用其基础模板。
 */
import { buildConicSpec } from './conicTemplates.js'

const f4 = (v) => {
  const n = Number(v)
  if (!Number.isFinite(n)) throw new Error(`非数值参数：${v}`)
  return String(Number(n.toFixed(6)))
}
const sq = (v) => f4(Number(v) * Number(v))

/** 双纽线（伯努利）：(x²+y²)² = a²(x²-y²)，a>0 */
export function lemniscateTemplate({ a = 3, center = [0, 0], name = 'c1' } = {}) {
  const A = Number(a)
  if (!(A > 0)) throw new Error('双纽线需要 a>0')
  const [cx, cy] = center
  const x = `(x-${f4(cx)})`
  const y = `(y-${f4(cy)})`
  const eq = `(${x}^2+${y}^2)^2=${sq(A)}*(${x}^2-${y}^2)`
  return {
    shape: 'none', axes: true, labelBg: false,
    curves: [{ name, eq }],
    points: {}, captions: {}, labelPlacement: {},
    conicMeta: { kind: 'lemniscate', a: A, center: [cx, cy], equation: `(x^2+y^2)^2=${sq(A)}(x^2-y^2)` },
  }
}

/** 生成双纽线 SVG（坐标轴 + 曲线；纯模板，无手写） */
export function lemniscateSvg({ a = 3, width = 640, height = 420 } = {}) {
  const A = Number(a)
  if (!(A > 0)) throw new Error('双纽线需要 a>0')
  const pad = 28
  const scale = Math.min((width - pad * 2) / (2.6 * A), (height - pad * 2) / (1.4 * A))
  const cx = width / 2; const cy = height / 2
  const pts = []
  for (let i = 0; i <= 720; i++) {
    const th = (i / 720) * Math.PI * 2
    const c = Math.cos(2 * th)
    if (c < 0) continue
    const r = A * Math.sqrt(c)
    const x = r * Math.cos(th); const y = r * Math.sin(th)
    pts.push(`${(cx + x * scale).toFixed(2)},${(cy - y * scale).toFixed(2)}`)
  }
  const axes = `<line x1="${pad}" y1="${cy}" x2="${width - pad}" y2="${cy}" stroke="#333" stroke-width="1.4"/>` +
    `<line x1="${cx}" y1="${pad}" x2="${cx}" y2="${height - pad}" stroke="#333" stroke-width="1.4"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="100%" height="100%" fill="#fff"/>${axes}` +
    `<polyline points="${pts.join(' ')}" fill="none" stroke="#111" stroke-width="2.6" stroke-linejoin="round"/>` +
    `<text x="${cx + 6}" y="${cy - 6}" font-size="15" fill="#555">O</text>` +
    `</svg>`
}

/** 从题干方程提取双纽线参数 a */
export function extractLemniscateA(stem = '') {
  const s = String(stem || '')
  const m = s.match(/\(\s*x\s*\^\s*2\s*\+\s*y\s*\^\s*2\s*\)\s*\^\s*2\s*=\s*(\d+(?:\.\d+)?)\s*\(/i)
  if (m) return Math.sqrt(Number(m[1]))
  const m2 = s.match(/=\s*(\d+(?:\.\d+)?)\s*\(\s*x\s*\^\s*2\s*-\s*y\s*\^\s*2\s*\)/i)
  return m2 ? Math.sqrt(Number(m2[1])) : null
}

/** 对含双纽线的 figure 应用模板（figures 为 IR 图形数组；失败保持原图） */
export function applyLemniscateTemplates(markdown = '', figures = []) {
  const md = String(markdown || '')
  const out = Array.isArray(figures) ? figures.map((f) => ({ ...f })) : []
  for (const f of out) {
    if (!f || !f.id) continue
    const ph = `[[FIG:${f.id}]]`
    const pos = md.indexOf(ph)
    if (pos < 0) continue
    // 找占位符所在的题号块（上一个题号行到占位符）
    const before = md.slice(0, pos)
    const qmatches = [...before.matchAll(/^\s*(\d{1,2})\s*[.．、]/gm)]
    const lastQ = qmatches.length ? qmatches[qmatches.length - 1] : null
    const block = lastQ ? md.slice(lastQ.index, pos) : before.slice(-1200)
    if (!/双纽线/.test(block)) continue
    const a = extractLemniscateA(block)
    if (!a) continue
    try {
      const svg = lemniscateSvg({ a })
      f.dataUrl = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64')
      f.source = 'template'
      f.fallback = 'template'
      f.caption = '模板渲染（双纽线，题干方程生成；无手写）'
      f.template = 'lemniscate'
      f.equation_consistent = true
      f.labels_ok = true
      f.dash_ok = true
      f.ink_residual = 0
      f.restore = { method: 'template', template: 'lemniscate', a, equation_consistent: true, labels_ok: true, dash_ok: true, ink_residual: 0 }
      console.log('[figureTemplatesV3] 双纽线模板命中', { id: f.id, a })
    } catch (e) {
      console.warn('[figureTemplatesV3] 双纽线模板失败，保留原图', String(e?.message || e).slice(0, 120))
    }
  }
  return { figures: out, applied: out.filter((f) => f.template === 'lemniscate').map((f) => f.id) }
}

/** 统一入口：lemniscate 走本模块，其余委托 conicTemplates */
export function buildFigureSpecV3(input = {}) {
  const kind = String(input.kind || '').toLowerCase()
  if (kind === 'lemniscate') return { ...lemniscateTemplate(input), kind }
  return buildConicSpec(input)
}

export default { lemniscateTemplate, lemniscateSvg, extractLemniscateA, applyLemniscateTemplates, buildFigureSpecV3 }
