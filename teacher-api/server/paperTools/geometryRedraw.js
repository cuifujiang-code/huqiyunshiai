/**
 * geometryRedraw.js —— AI 语义解析 + 确定性矢量渲染的几何图重绘引擎
 *
 * 照片里的几何图即使去手写，也难免有阴影、歪斜、噪点。
 * 本引擎让视觉模型只输出「点/线/圆弧/标签」的确定性 JSON，
 * 再由本地 SVG 渲染器画出教材风格纯黑白线图，最终输出 300dpi 透明 PNG。
 *
 * 设计铁律：
 * 1. 模型只负责语义/拓扑，坐标渲染完全由本地代码完成（无随机性、无生图幻觉）。
 * 2. 任何一步失败都向上抛错，由调用方静默回退到裁切图，绝不中断试卷导出。
 * 3. 输出透明底、纯黑线条，可直接嵌入 PDF / Word。
 */
import { callDoubaoVisionAI, isDoubaoConfigured } from '../doubaoClient.js'

export const GEOMETRY_SYSTEM_PROMPT = `你是「K12 教材级几何图矢量重绘引擎」。
输入是一道题的题干（可能含 LaTeX）和从试卷照片里裁出的图形参考图。
你的任务：只输出一个 JSON 对象，把参考图中**印刷的**几何/函数图重绘成教材风格黑白线图。
严格禁止：解释文字、Markdown 围栏、代码块、多余字段、手写笔迹、红色批改、阴影、纸张透视、题干文本。

【坐标系】0~1000 相对坐标，左上角 (0,0)，x 向右、y 向下。允许小数。所有图形元素必须落在这个范围内。
【输出 JSON 结构】字段均可选，按图中实际存在的元素输出：
{
  "points": [{"id":"A","x":120,"y":760}],
  "lines": [{"from":"A","to":"B"}],
  "polylines": [{"pts":["A","B","C","A"]}],
  "curves": [{"from":[120,760],"c1":[200,500],"c2":[400,300],"to":[600,500]}],
  "circles": [{"cx":500,"cy":500,"r":180}],
  "arcs": [{"cx":500,"cy":500,"r":180,"start":30,"end":120}],
  "dashed_lines": [{"from":"D","to":"A"}],
  "arrows": [{"from":[80,800],"to":[920,800]}],
  "labels": [{"text":"A_1","at":"A","dx":-20,"dy":-16,"size":36}],
  "note": "请核对虚实线"
}
字段 note 可选：仅在无法判断虚实线时填写「请核对虚实线」，其它情况不要输出该字段。

【拓扑规则 · 题干优先】
- 题干是权威语义来源，参考图只是版式辅助：不得照抄照片的倾斜、阴影、手写笔迹。
- 题干若给出比例/位置约束（如「B₁E = 2EB」「E 为 AB 中点」「圆心 O」「过点 A 作垂线」），必须严格按约束计算相对坐标，不能仅按参考图目测。
- 题干若给出函数解析式/交点信息，曲线的单调性、极值点与交点必须与之相符。
- 点可以用 id 引用（在 points 里定义），也可以直接写 [x,y] 坐标数组。坐标**必须**写成 [x,y]，绝不能写成 x,y 两个裸数字。
- 【立体几何虚实线强约束】必须根据空间遮挡关系自动判断实线与虚线：被其它面/棱挡住的棱（如正方体中的 BE）必须放入 dashed_lines，可见棱放 lines。若模型无法可靠判断遮挡关系，默认全部画实线，但要在图下方用灰字标注「请核对虚实线」；绝不允许瞎猜某一条棱的虚实。
- 每一个可见棱/边恰好输出一次；正方体必须输出全部 12 条棱，被遮挡的 3 条放入 dashed_lines。同一条棱绝不能同时出现在 lines 和 dashed_lines。
- 题干说「点 E 在棱 BB_1 上」这类约束时，E 的坐标必须落在该棱两个端点之间，不能悬空。
- 函数图像/波浪曲线用 curves（三次贝塞尔），曲线与坐标轴的交点坐标必须一致；坐标轴用 arrows 或 lines 表达，箭头指向正方向。
- 圆弧角度单位为度，0° 指向右、顺时针增大；需要虚线弧时可给 arc 加 "dash":true。
- labels 只写图中印刷的字母、数字、符号（如 A_1、E、F、O、x、y）；下标写成 A_1，上标写成 x^2；位置用 at 引用点 id 或直接给 x/y，dx/dy 是相对偏移。
- 图中没有的元素不要编造；完全无法解析时只输出 {"error":"无法识别图形拓扑"}。`

const NUM_RE = /^-?\d+(?:\.\d+)?$/

function isNum(v) {
  return typeof v === 'number' && Number.isFinite(v)
}
function asNum(v) {
  if (isNum(v)) return v
  if (typeof v === 'string' && NUM_RE.test(v.trim())) return Number(v)
  return null
}
function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}
/** A_1 → A₁，x^2 → x²；SVG 原生文字已足够干净，避免模型乱写 LaTeX 命令 */
function prettyLabel(text) {
  const sub = '₀₁₂₃₄₅₆₇₈₉'
  const sup = '⁰¹²³⁴⁵⁶⁷⁸⁹'
  return String(text ?? '')
    .replace(/_\{(\d)\}/g, (_, d) => sub[+d] || d)
    .replace(/_(\d)/g, (_, d) => sub[+d] || d)
    .replace(/\^\[?\{?(\d)\}?\]?/g, (_, d) => sup[+d] || d)
    .replace(/_\{(\w)\}/g, (_, w) => w)
    .replace(/\\sqrt/g, '√').replace(/\\pi/g, 'π').replace(/\\alpha/g, 'α')
    .replace(/\\beta/g, 'β').replace(/\\theta/g, 'θ').replace(/\$/g, '')
    .trim()
}

/** 从大模型回答中稳健抽取 JSON 对象（忽略围栏/前后说明） */
export function extractGeometryJson(raw) {
  let s = String(raw || '').replace(/^\uFEFF/, '').trim()
  s = s.replace(/```(?:json|JSON)?/gi, '').trim()
  const start = s.indexOf('{')
  if (start < 0) throw new Error('重绘模型未输出 JSON')
  // 括号平衡切片，避免尾随解释干扰
  let depth = 0
  let end = -1
  let inString = false
  let escaped = false
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (inString) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = false
      continue
    }
    if (c === '"') inString = true
    else if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) { end = i + 1; break }
    }
  }
  if (end < 0) throw new Error('重绘模型 JSON 不完整')
  let block = s.slice(start, end)
  // 视觉模型常把 [x,y] 写成裸数字对 "c1":150,445，先做无损修复再解析
  block = block.replace(
    /("(?:c1|c2|from|to|at)"\s*:\s*)(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)(?=\s*[,\]\}])/g,
    (_m, head, x, y) => `${head}[${x},${y}]`,
  )
  let obj
  try {
    obj = JSON.parse(block)
  } catch {
    obj = JSON.parse(block.replace(/,\s*([}\]])/g, '$1'))
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('重绘模型输出不是对象')
  if (obj.error) throw new Error(String(obj.error).slice(0, 80))
  return obj
}

function pointMap(spec) {
  const map = new Map()
  for (const p of Array.isArray(spec.points) ? spec.points : []) {
    const x = asNum(p?.x), y = asNum(p?.y)
    const id = String(p?.id ?? '').trim()
    if (id && isNum(x) && isNum(y)) map.set(id, [x, y])
  }
  return map
}

/** 同一条边被模型重复写进 lines / dashed_lines 时，以虚线为准去重（保证隐藏棱真的是虚线） */
function dedupeEdges(spec, map) {
  const key = (a, b) => [ptKey(a), ptKey(b)].sort().join('~')
  const ptKey = (p) => `${Math.round(p[0])}:${Math.round(p[1])}`
  const dashedKeys = new Set()
  for (const it of Array.isArray(spec.dashed_lines) ? spec.dashed_lines : []) {
    const a = resolvePoint(it?.from, map), b = resolvePoint(it?.to, map)
    if (a && b) dashedKeys.add(key(a, b))
  }
  const seenDashed = new Set()
  const dashed = (Array.isArray(spec.dashed_lines) ? spec.dashed_lines : []).filter((it) => {
    const a = resolvePoint(it?.from, map), b = resolvePoint(it?.to, map)
    if (!a || !b) return false
    const k = key(a, b)
    if (seenDashed.has(k)) return false
    seenDashed.add(k)
    return true
  })
  // 模型有时把一条隐藏棱拆成 B→E + E→B1 两段，其中一段写进 lines。
  // 若一条实线的两个端点都落在某条虚线段上，删除这条实线，避免遮住虚线。
  const onSegment = (p, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1]
    const len = Math.hypot(dx, dy)
    if (len < 1) return false
    const cross = Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / len
    const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (len * len)
    return cross < len * 0.02 && t >= -0.02 && t <= 1.02
  }
  const solidSegments = []
  for (const it of dashed) {
    const a = resolvePoint(it?.from, map), b = resolvePoint(it?.to, map)
    if (a && b) solidSegments.push([a, b])
  }
  const seenSolid = new Set()
  const lines = (Array.isArray(spec.lines) ? spec.lines : []).filter((it) => {
    const a = resolvePoint(it?.from, map), b = resolvePoint(it?.to, map)
    if (!a || !b) return false
    const k = key(a, b)
    if (dashedKeys.has(k) || seenSolid.has(k)) return false
    if (solidSegments.some(([da, db]) => onSegment(a, da, db) && onSegment(b, da, db))) return false
    seenSolid.add(k)
    return true
  })
  return { lines, dashed }
}

/** 语义约束兜底：明显落在某条棱上的点（如 E 在 BB_1 上）吸附到最近线段 */
function snapInteriorPoints(spec, map) {
  const segs = []
  for (const name of ['lines', 'dashed_lines']) {
    for (const it of Array.isArray(spec[name]) ? spec[name] : []) {
      const a = resolvePoint(it?.from, map), b = resolvePoint(it?.to, map)
      if (!a || !b) continue
      segs.push([a, b])
    }
  }
  if (!segs.length) return
  const all = [...map.values()]
  const unit = Math.max(...all.map((p) => p[0]), ...all.map((p) => p[1])) - Math.min(...all.map((p) => p[0]), ...all.map((p) => p[1])) || 1000
  for (const [id, p] of map) {
    let best = null, bestDist = Infinity
    for (const [a, b] of segs) {
      const dx = b[0] - a[0], dy = b[1] - a[1]
      const len2 = dx * dx + dy * dy
      if (len2 < 1) continue
      const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2
      if (t < 0.08 || t > 0.92) continue
      const q = [a[0] + t * dx, a[1] + t * dy]
      const dist = Math.hypot(p[0] - q[0], p[1] - q[1])
      if (dist < bestDist) { bestDist = dist; best = q }
    }
    if (best && bestDist < unit * 0.09) map.set(id, best)
  }
}

function resolvePoint(v, map) {
  if (Array.isArray(v) && v.length >= 2) {
    const x = asNum(v[0]), y = asNum(v[1])
    return isNum(x) && isNum(y) ? [x, y] : null
  }
  if (v && typeof v === 'object') {
    const x = asNum(v.x), y = asNum(v.y)
    if (isNum(x) && isNum(y)) return [x, y]
  }
  if (typeof v === 'string') return map.get(v.trim()) || null
  return null
}

/** 收集所有坐标，用于自适应 viewBox（模型若按 0~500 或像素输出也不会画出界） */
function collectBounds(spec, map) {
  const xs = [], ys = []
  const add = (p) => { if (p) { xs.push(p[0]); ys.push(p[1]) } }
  for (const p of map.values()) add(p)
  for (const listName of ['lines', 'dashed_lines', 'arrows']) {
    for (const it of Array.isArray(spec[listName]) ? spec[listName] : []) {
      add(resolvePoint(it?.from, map)); add(resolvePoint(it?.to, map))
    }
  }
  for (const it of Array.isArray(spec.polylines) ? spec.polylines : []) {
    for (const p of Array.isArray(it?.pts) ? it.pts : []) add(resolvePoint(p, map))
  }
  for (const it of Array.isArray(spec.curves) ? spec.curves : []) {
    add(resolvePoint(it?.from, map)); add(resolvePoint(it?.c1, map))
    add(resolvePoint(it?.c2, map)); add(resolvePoint(it?.to, map))
  }
  for (const it of Array.isArray(spec.circles) ? spec.circles : []) {
    const cx = asNum(it?.cx), cy = asNum(it?.cy), r = Math.abs(asNum(it?.r) ?? 0)
    if (isNum(cx) && isNum(cy) && r > 0) { xs.push(cx - r, cx + r); ys.push(cy - r, cy + r) }
  }
  for (const it of Array.isArray(spec.arcs) ? spec.arcs : []) {
    const cx = asNum(it?.cx), cy = asNum(it?.cy), r = Math.abs(asNum(it?.r) ?? 0)
    if (isNum(cx) && isNum(cy) && r > 0) { xs.push(cx - r, cx + r); ys.push(cy - r, cy + r) }
  }
  for (const it of Array.isArray(spec.labels) ? spec.labels : []) {
    add(resolvePoint(it?.at, map))
    if (isNum(asNum(it?.x)) && isNum(asNum(it?.y))) add([asNum(it.x), asNum(it.y)])
  }
  if (!xs.length || !ys.length) throw new Error('重绘结果没有任何可渲染坐标')
  let minX = Math.min(...xs), maxX = Math.max(...xs)
  let minY = Math.min(...ys), maxY = Math.max(...ys)
  if (!Number.isFinite(minX) || maxX - minX < 20 || maxY - minY < 20) {
    throw new Error('重绘结果坐标退化，拒绝渲染')
  }
  const padX = Math.max(30, (maxX - minX) * 0.06)
  const padY = Math.max(30, (maxY - minY) * 0.08)
  return {
    x: minX - padX, y: minY - padY,
    w: maxX - minX + 2 * padX, h: maxY - minY + 2 * padY,
  }
}

/**
 * 确定性 SVG 渲染。坐标轴 '<svg width=... height=... viewBox=...>' 直接按目标像素光栅化，
 * 因此 PNG 清晰锐利，metadata 里再写 300dpi，供 Word/PDF 按物理尺寸排版。
 */
export function renderGeometrySvg(spec, options = {}) {
  if (!spec || typeof spec !== 'object') throw new Error('重绘规格为空')
  const map = pointMap(spec)
  snapInteriorPoints(spec, map)
  const { lines: solidLines, dashed: dashedLines } = dedupeEdges(spec, map)
  const box = collectBounds(spec, map)
  const aspect = Math.max(0.6, Math.min(3.6, Number(options.aspect) || box.w / box.h))
  const targetW = Number(options.width) || (aspect >= 1.5 ? 2400 : 1800)
  const targetH = Math.max(400, Math.min(3000, Math.round(targetW / aspect)))
  const unit = Math.max(box.w, box.h)
  const sw = (n) => Math.max(1, (Number(n) || 5.2) * unit / 1000)
  const ptStr = (p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`
  const parts = []
  const defs = `<defs><marker id="ga" markerWidth="12" markerHeight="12" refX="9" refY="5" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L10,5 L0,10 z" fill="#000"/></marker></defs>`

  const lineAttrs = (it) => `stroke="#000" stroke-width="${sw(it?.width ?? 5.2)}" stroke-linecap="round" stroke-linejoin="round" fill="none"`
  for (const it of solidLines) {
    const a = resolvePoint(it?.from, map), b = resolvePoint(it?.to, map)
    if (a && b) parts.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" ${lineAttrs(it)}/>`)
  }
  for (const it of dashedLines) {
    const a = resolvePoint(it?.from, map), b = resolvePoint(it?.to, map)
    if (a && b) parts.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" ${lineAttrs(it)} stroke-dasharray="${sw(22)} ${sw(16)}"/>`)
  }
  for (const it of Array.isArray(spec.polylines) ? spec.polylines : []) {
    const pts = (Array.isArray(it?.pts) ? it.pts : []).map((p) => resolvePoint(p, map)).filter(Boolean)
    if (pts.length >= 2) parts.push(`<polyline points="${pts.map(ptStr).join(' ')}" ${lineAttrs(it)}/>`)
  }
  for (const it of Array.isArray(spec.curves) ? spec.curves : []) {
    const a = resolvePoint(it?.from, map), c1 = resolvePoint(it?.c1, map)
    const c2 = resolvePoint(it?.c2, map), b = resolvePoint(it?.to, map)
    if (a && c1 && c2 && b) {
      parts.push(`<path d="M${a[0]},${a[1]} C${c1[0]},${c1[1]} ${c2[0]},${c2[1]} ${b[0]},${b[1]}" ${lineAttrs(it)} marker-end="${it?.arrow ? 'url(#ga)' : ''}"/>`)
    }
  }
  for (const it of Array.isArray(spec.arrows) ? spec.arrows : []) {
    const a = resolvePoint(it?.from, map), b = resolvePoint(it?.to, map)
    if (a && b) parts.push(`<line x1="${a[0]}" y1="${a[1]}" x2="${b[0]}" y2="${b[1]}" ${lineAttrs(it)} marker-end="url(#ga)"/>`)
  }
  for (const it of Array.isArray(spec.circles) ? spec.circles : []) {
    const cx = asNum(it?.cx), cy = asNum(it?.cy), r = asNum(it?.r)
    if (isNum(cx) && isNum(cy) && isNum(r) && r > 0) {
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${Math.abs(r)}" ${lineAttrs(it)}${it?.dash ? ` stroke-dasharray="${sw(22)} ${sw(16)}"` : ''}/>`)
    }
  }
  for (const it of Array.isArray(spec.arcs) ? spec.arcs : []) {
    const cx = asNum(it?.cx), cy = asNum(it?.cy), r = asNum(it?.r)
    const a0 = asNum(it?.start), a1 = asNum(it?.end)
    if (![cx, cy, r, a0, a1].every(isNum) || r <= 0) continue
    const rad = (d) => (d * Math.PI) / 180
    const x1 = cx + r * Math.cos(rad(a0)), y1 = cy + r * Math.sin(rad(a0))
    const x2 = cx + r * Math.cos(rad(a1)), y2 = cy + r * Math.sin(rad(a1))
    let sweep = a1 - a0
    while (sweep <= 0) sweep += 360
    while (sweep > 360) sweep -= 360
    parts.push(`<path d="M${x1},${y1} A${r},${r} 0 ${sweep > 180 ? 1 : 0} 1 ${x2},${y2}" ${lineAttrs(it)}${it?.dash ? ` stroke-dasharray="${sw(22)} ${sw(16)}"` : ''}/>`)
  }
  const labelItems = Array.isArray(spec.labels) ? spec.labels : []
  if (!labelItems.length) {
    // 没给 labels 时，按点的 id 自动标注，避免图上字母丢失
    for (const [id, p] of map) labelItems.push({ text: id, at: p, dx: -sw(16), dy: -sw(14) })
  }
  for (const it of labelItems) {
    const text = prettyLabel(it?.text ?? it?.label)
    if (!text) continue
    const p = resolvePoint(it?.at, map) || (isNum(asNum(it?.x)) && isNum(asNum(it?.y)) ? [asNum(it.x), asNum(it.y)] : null)
    if (!p) continue
    const size = sw(Math.max(22, Math.min(44, asNum(it?.size) || 34)))
    parts.push(`<text x="${p[0] + (asNum(it?.dx) || 0) * unit / 1000}" y="${p[1] + (asNum(it?.dy) || 0) * unit / 1000}" font-family="Times New Roman, DejaVu Serif, serif" font-size="${size}" font-style="italic" fill="#000" text-anchor="middle" dominant-baseline="middle">${esc(text)}</text>`)
  }
  if (parts.length < 3) throw new Error('重绘结果元素过少，拒绝渲染')

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${targetW}" height="${targetH}" viewBox="${box.x} ${box.y} ${box.w} ${box.h}">${defs}${parts.join('')}</svg>`,
    width: targetW,
    height: targetH,
    box,
  }
}

/* ------------------------------------------------------------------ *
 * ★ 函数图确定性重绘
 * 题干/选项里若给出解析式（如 f(x)=\frac{4\sin x}{x^2+2}），
 * 直接在后端按数学表达式采样生成 SVG，绝不让视觉模型猜坐标。
 * ------------------------------------------------------------------ */

/** LaTeX 数学表达式 → 受白名单约束的 JS 表达式 */
export function latexExprToJs(tex) {
  let s = String(tex || '').trim()
    .replace(/\\dfrac/g, '\\frac').replace(/\\tfrac/g, '\\frac')
    .replace(/\\left|\\right/g, '')
    .replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, '(($1)/($2))')
    .replace(/\\sin/g, 'Math.sin').replace(/\\cos/g, 'Math.cos').replace(/\\tan/g, 'Math.tan')
    .replace(/\\ln/g, 'Math.log').replace(/\\log/g, 'Math.log')
    .replace(/\\sqrt/g, 'Math.sqrt').replace(/\\exp/g, 'Math.exp').replace(/\\abs/g, 'Math.abs')
    .replace(/\\pi/g, 'Math.PI').replace(/\\cdot|\\times/g, '*')
    .replace(/\^\{([^{}]+)\}/g, '**($1)').replace(/\^(\d+)/g, '**$1')
    .replace(/Math\.(sin|cos|tan|log|sqrt|exp|abs)\s+([a-zA-Z]\w*)/g, 'Math.$1($2)')
    .replace(/(?<=\d)(?=Math\.)/g, '*')
    .replace(/(?<=\d)(?=[a-zA-Z])/g, '*')
    .replace(/\s+/g, '')
  // 白名单：只保留数字、变量、运算符、括号、逗号与 Math.xxx 的点
  if (!s || !/^[0-9a-zA-Z+\-*/().,_]+$/.test(s)) return ''
  if (/(?<!Math)\./.test(s.replace(/Math\./g, ''))) return ''
  return s
}

function compileFunction(js) {
  try {
    const fn = new Function('x', 'Math', `return (${js});`)
    const probe = fn(0.37, Math)
    return typeof probe === 'number' && Number.isFinite(probe) ? fn : null
  } catch { return null }
}

/** 从题干 + 选项里挑出与图形描述最吻合的解析式（确定性评分，不靠视觉猜） */
export function pickFunctionCandidate(stem, hint = '') {
  const text = String(stem || '')
  const candidates = []
  for (const m of text.matchAll(/\$([^$]{4,200})\$/g)) {
    const inner = m[1]
    const fm = inner.match(/(?:f\s*\(\s*x\s*\)|y)\s*=\s*([\s\S]+)$/i)
    if (!fm) continue
    const js = latexExprToJs(fm[1])
    const fn = js && compileFunction(js)
    if (fn) candidates.push({ tex: fm[1].trim(), js, fn })
  }
  if (!candidates.length) return null
  if (candidates.length === 1) return candidates[0]

  const h = String(hint || '')
  const wantOdd = /中心对称|奇函数|关于原点/.test(h)
  const wantEven = /关于\s*y\s*轴|偶函数/.test(h)
  const wantManyZeros = /穿过\s*x\s*轴|x\s*轴.*交点|零点/.test(h)
  const wantWave = /波浪|起伏|振荡|波动/.test(h)
  const wantThroughOrigin = /过原点|经过原点|原点附近/.test(h)
  const score = (c) => {
    let oddErr = 0, evenErr = 0, zeros = 0, prev = null
    for (let i = -30; i <= 30; i++) {
      const x = i / 5
      const a = c.fn(x, Math), b = c.fn(-x, Math)
      if (Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) < 40 && Math.abs(b) < 40) {
        oddErr += Math.abs(a + b)
        evenErr += Math.abs(a - b)
      }
      if (Number.isFinite(a) && Math.abs(a) < 40) {
        if (prev !== null && Math.sign(prev) !== Math.sign(a)) zeros++
        prev = a
      }
    }
    let s = 0
    if (wantOdd) s -= oddErr * 3
    if (wantEven) s -= evenErr * 3
    if (wantManyZeros) s += Math.min(zeros, 8) * 12
    // 「波浪形」是三角函数的确定性特征；「过原点」排除在 x=0 处发散的有理式
    if (wantWave) s += /sin|cos|tan/.test(c.js) ? 200 : -200
    if (wantThroughOrigin) {
      const y0 = c.fn(0, Math)
      s += Number.isFinite(y0) ? -Math.min(50, Math.abs(y0)) * 10 : -500
    }
    return s
  }
  return candidates.map((c) => ({ c, s: score(c) })).sort((a, b) => b.s - a.s)[0].c
}

/** 解析式 → 标准函数图 SVG（坐标轴、刻度、连续曲线，按表达式采样） */
export function buildFunctionPlotSvg(candidate, aspect = 1.55) {
  const fn = compileFunction(candidate.js)
  if (!fn) throw new Error('函数解析式无法求值，已回退裁切图')
  const trig = /sin|cos|tan/.test(candidate.js)
  const xmin = trig ? -6.4 : -5, xmax = trig ? 6.4 : 5
  const samples = []
  for (let i = 0; i <= 1000; i++) {
    const x = xmin + ((xmax - xmin) * i) / 1000
    const y = fn(x, Math)
    if (Number.isFinite(y) && Math.abs(y) <= 60) samples.push([x, y])
  }
  if (samples.length < 20) throw new Error('函数采样点不足')
  let ymin = Math.min(...samples.map((p) => p[1])), ymax = Math.max(...samples.map((p) => p[1]))
  if (!Number.isFinite(ymin) || !Number.isFinite(ymax)) throw new Error('函数值域异常')
  const span = Math.max(2, ymax - ymin)
  ymin -= span * 0.12; ymax += span * 0.12

  const W = 1800
  const H = Math.max(700, Math.min(1800, Math.round(W / Math.max(0.7, Math.min(2.4, Number(aspect) || 1.55)))))
  const left = 110, right = W - 90, top = 70, bottom = H - 90
  const mx = (x) => left + ((x - xmin) / (xmax - xmin)) * (right - left)
  const my = (y) => top + ((ymax - y) / (ymax - ymin)) * (bottom - top)
  const defs = `<defs><marker id="fa" markerWidth="12" markerHeight="12" refX="9" refY="5" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L10,5 L0,10 z" fill="#000"/></marker></defs>`
  const parts = []
  // 坐标轴
  parts.push(`<line x1="${left}" y1="${my(0)}" x2="${right}" y2="${my(0)}" stroke="#000" stroke-width="5" marker-end="url(#fa)"/>`)
  parts.push(`<line x1="${mx(0)}" y1="${bottom}" x2="${mx(0)}" y2="${top}" stroke="#000" stroke-width="5" marker-end="url(#fa)"/>`)
  // 曲线：遇到跳变（渐近线）分段，避免错误连线
  let seg = []
  const flushSeg = () => {
    if (seg.length >= 2) parts.push(`<polyline points="${seg.join(' ')}" fill="none" stroke="#000" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`)
    seg = []
  }
  let lastY = null
  for (const [x, y] of samples) {
    if (y < ymin || y > ymax || (lastY !== null && Math.abs(y - lastY) > (bottom - top) / 3)) flushSeg()
    if (y >= ymin && y <= ymax) seg.push(`${mx(x).toFixed(2)},${my(y).toFixed(2)}`)
    lastY = y
  }
  flushSeg()
  // 刻度与原点和轴标签
  const ticks = trig ? [-2 * Math.PI, -Math.PI, Math.PI, 2 * Math.PI] : [-4, -2, 2, 4]
  for (const t of ticks) {
    if (t <= xmin || t >= xmax) continue
    const x = mx(t)
    parts.push(`<line x1="${x}" y1="${my(0) - 10}" x2="${x}" y2="${my(0) + 10}" stroke="#000" stroke-width="4"/>`)
    const label = trig ? (Math.abs(Math.abs(t) - 2 * Math.PI) < 0.01 ? (t > 0 ? '2π' : '−2π') : (t > 0 ? 'π' : '−π')) : String(t)
    parts.push(`<text x="${x}" y="${my(0) + 34}" font-family="Times New Roman, serif" font-size="42" fill="#000" text-anchor="middle">${label}</text>`)
  }
  parts.push(`<text x="${right - 10}" y="${my(0) + 46}" font-family="Times New Roman, serif" font-size="46" font-style="italic" fill="#000">x</text>`)
  parts.push(`<text x="${mx(0) + 22}" y="${top + 16}" font-family="Times New Roman, serif" font-size="46" font-style="italic" fill="#000">y</text>`)
  parts.push(`<text x="${mx(0) - 22}" y="${my(0) + 42}" font-family="Times New Roman, serif" font-size="38" fill="#000">O</text>`)
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${defs}${parts.join('')}</svg>`,
    width: W, height: H,
    spec: { source: 'deterministic-function', formula: candidate.tex, expression: candidate.js, samples: samples.length },
  }
}

/** SVG → 300dpi 透明 PNG */
export async function renderGeometryPng(svg, width, height) {
  const sharp = (await import('sharp')).default
  return sharp(Buffer.from(svg), { density: 72 })
    .resize({ width, height, kernel: 'lanczos3' })
    .png({ compressionLevel: 9 })
    .withMetadata({ density: 300 })
    .toBuffer()
}

/**
 * 对单道题的单个图形调用视觉模型生成矢量规格并渲染 PNG。
 * @returns {Promise<{dataUrl:string, svg:string, spec:object, width:number, height:number}>}
 */
export async function redrawGeometry({ stem = '', caption = '', imageBase64 = '', mimeType = 'image/png', aspect = 1.6, label = 'Geometry-Redraw', timeoutMs = 75000 } = {}) {
  if (!imageBase64) throw new Error('缺少图形参考图')

  // ★ 函数图：题干/选项里有解析式时，后端确定性计算采样，绝不调用视觉模型猜坐标
  if (/函数(?:图象|图像)|图象|图像|曲线/.test(`${stem} ${caption}`)) {
    const candidate = pickFunctionCandidate(stem, caption)
    if (candidate) {
      const plot = buildFunctionPlotSvg(candidate, aspect)
      const png = await renderGeometryPng(plot.svg, plot.width, plot.height)
      console.log('[geometryRedraw] 函数图确定性生成', { expression: plot.spec.expression, samples: plot.spec.samples })
      return {
        dataUrl: `data:image/png;base64,${png.toString('base64')}`,
        svg: plot.svg, spec: plot.spec, width: plot.width, height: plot.height, note: '',
      }
    }
  }

  if (!isDoubaoConfigured()) throw new Error('视觉模型未配置，无法重绘几何图')
  const user = `【题干（权威输入，优先遵循其几何关系与比例约束）】\n${String(stem || '').slice(-700)}\n\n【参考图（仅辅助确认版式与印刷元素，忽略阴影/歪斜/手写）】\n图形简述：${String(caption || '').slice(0, 80)}\n请按题干语义确定拓扑与坐标，只输出符合规范的 JSON。`
  const raw = await callDoubaoVisionAI(
    GEOMETRY_SYSTEM_PROMPT,
    user,
    imageBase64,
    mimeType,
    { label, timeoutMs, maxTokens: 3000, temperature: 0.05 },
  )
  const spec = extractGeometryJson(raw)
  const rendered = renderGeometrySvg(spec, { aspect })
  const png = await renderGeometryPng(rendered.svg, rendered.width, rendered.height)
  return {
    dataUrl: `data:image/png;base64,${png.toString('base64')}`,
    svg: rendered.svg,
    spec,
    width: rendered.width,
    height: rendered.height,
    note: String(spec.note || '').includes('虚实线') ? '请核对虚实线' : '',
  }
}
