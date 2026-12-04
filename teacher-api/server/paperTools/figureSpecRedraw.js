/**
 * figureSpecRedraw.js —— 试卷配图「结构级精准重绘」
 * =================================================
 * 与两条旧路线的本质区别：
 *   · 裁切原图      → 手写、灰底、歪斜全部带进成品卷；
 *   · redrawGeometry→ 让视觉模型直接吐 2D 坐标，画出来是"看着像"的示意图（正方体会被画成棱柱）；
 *   · 本模块        → 视觉模型只输出**几何结构**（哪个体、哪些点、点在哪条棱的几分之几处、
 *                     哪条线是虚线），**坐标一律由 SHAPE_TEMPLATES 数学模板算出**。
 *
 * 这样「精准」是有数学保证的：正方体就是正方体，菱形就是菱形，
 * 棱上分点一定真落在棱上（t 插值），不会出现"点浮在空中"的失真。
 */
import { callDoubaoVisionAI, callDoubaoAI, isDoubaoConfigured } from '../doubaoClient.js'
import { renderTextbookFigure, SHAPE_TEMPLATES, FOLD_TRAPEZOID_S_MIN, foldTrapezoidSMin, applyShapeTemplate } from './ggbTextbookFigure.js'
import { FACES, occludedEdgeSet, edgeKey } from './geometryOcclusion.js'

const SHAPE_LIST = Object.keys(SHAPE_TEMPLATES).join('|')

const SPEC_SYSTEM = `你是高中数学图形「结构解析器」。任务：把【题干 + 原图】翻译成一份**结构 JSON**，供下游绘图引擎精确出图。

★★ 铁律 ★★
1. 绝对禁止输出坐标数字（points 字段仅在下述"特殊情况"使用），坐标由代码按标准模板生成。
2. 只描述：是哪种几何体、有哪些附加点、这些点在哪条棱的什么位置、哪些线可见/被遮挡。
3. 不臆造题干与图中都没有的点、线、面。看不清就不写。
4. 只输出一个 JSON 对象，不要 markdown 代码块，不要解释。

【输出结构】
{
  "shape": "${SHAPE_LIST}|none",
  "base": {"kind":"rhombus|rect|square", "side":2, "angleDeg":60, "w":2, "h":1.6},
  "apexAt": "A",
  "apexHeight": 2.4,
  "extraPoints": { "E": {"edge":["P","C"], "t":0.5} },
  "extraSegments": [["A","C"]],
  "extraDashed": [["B","D"]],
  "curves": [{"name":"c1","eq":"x^2/16+y^2/9=1"}],
  "note": "一句话说明你如何理解这张图"
}

【字段说明】
- shape：几何体类型。cube=正方体(ABCD-A1B1C1D1)、pyramid4=四棱锥(P-ABCD)、pyramid3=三棱锥(P-ABC)、
  prism3=三棱柱(ABC-A1B1C1)、prism4=四棱柱、cuboid=长方体、fold-trapezoid=折叠梯形、square-trapezoid=梯形与正方形所在平面垂直（如「正方形ADEF与梯形ABCD所在平面互相垂直」）。
  平面/圆锥曲线用 "none" 并填 curves。
- base：**底面形状，必须按题干如实填写**，这是图形正确与否的关键。
  · kind="rhombus" 菱形：给 side（AB 边长）与 angleDeg（∠BAD 度数）。例「底面为菱形，AB=2，∠BAD=π/3」→ {"kind":"rhombus","side":2,"angleDeg":60}
  · kind="rect" 矩形：给 w（AB）与 h（BC）。例「AB=2，BC=3」→ {"kind":"rect","w":2,"h":3}
  · kind="square" 正方形：给 side。题干只说正方体/正方形底时可省略不写。
  · kind="trapezoid" 梯形（折叠梯形专用）：给 s（AB=BC=s，AD=2s）与 area（题干给的梯形面积；未给则省略）。高 h=area/(1.5s)，要求 s≥√(area/1.5)。
  · kind="square-trapezoid" 垂直组合体：给 side（AB=AD 长度）与 cdRatio（CD/AB，通常 2）；配合 shape="square-trapezoid"。
  · 底面还有高度差（棱柱）时加 "height"。
- apexAt：顶点在哪个底顶点正上方。**题干说某条侧棱垂直底面时必须填**：
  · 「PA⊥平面ABCD」→ "A"；「PD⊥底面」→ "D"；没说垂直也无特殊要求则不填（顶点默认在底面中心上方）。
- apexHeight：顶点相对底面的高度（几何体高）。题干给了具体高就填，没给可省略。
- extraPoints：附加点的**参数化定位**。edge 是它所在的棱（两个端点名），t 是从起点到终点的比例
  （中点 t=0.5，靠近起点三等分点 t=0.333，靠近终点 t=0.667）。**绝不给绝对坐标**。
- extraSegments / extraDashed：题目图上画出来的辅助线（对角线、中线、垂线、连线）。被几何体遮挡看不见的画成虚线。
- fold（仅 fold-trapezoid）：{"t":0.5,"angleDeg":60}
  · t：折痕端点 E 在 AD 上的位置，0=A，1=D；**E 是 AD 中点时为 0.5**。
  · angleDeg：A 绕折痕 BE 折起的角度，(0,180)。
  · 折痕是 BE（B 与 E），**不是 DC/AC**；折后点命名 A1。
- curves：平面解析几何图（椭圆/双曲线/抛物线/圆）写方程，如 "x^2/16+y^2/9=1"。

【易错点，务必自查】
1. **底面形状**：菱形≠正方形。看到「底面为菱形」必须写 base.kind=rhombus 并给 angleDeg，否则画出来就是错的。
2. **顶点位置**：题干说「PA⊥底面」而你把顶点放在底面中心上方 → 整张图错。必须填 apexAt="A"。
3. 点 E "在棱 PC 上"且没说比例 → t=0.5（中点）；"PE=2EC" → t=2/3；"2PE=EC" → t=1/3。
4. 底面对角线（AC、BD）属于辅助线，不是棱，放 extraSegments/extraDashed。
5. 图中被前面遮挡的棱/线画虚线；能看见的画实线。
6. 学生用笔手画的辅助线若与题意无关，不要收录。
7. **折叠梯形**：折痕是 BE，E 在 AD 上（默认中点 t=0.5），绝不写成 E 在 DC 上；base.kind 必须是 trapezoid，面积按题干填 area，s 必须 ≥√(area/1.5)。
8. **解析几何/坐标系图**：题干含「平面直角坐标系 / 轨迹 / 曲线 / 椭圆 / 双曲线 / 抛物线 / 圆 / 双纽线」且要求画图 → shape 必须是 "none"，
   把曲线方程写进 curves（如 "x^2/2-y^2/3=1"）；**禁止**把解析几何题套成 cube/prism4/pyramid4 等立体模板。
9. **正方形与梯形垂直**：题干出现「正方形 XXX 与梯形 XXX 所在平面互相垂直」→ shape="square-trapezoid"，base.kind="square-trapezoid"，
   给 side（AB=AD 长度）与 cdRatio（CD/AB，通常 2）；不得输出 none/其他立体模板。
10. **立体 vs 解析判据**：题干没有三维顶点/棱/面描述（只有 xOy 坐标与方程）→ 一律 "none"+curves，不能画成立体图。`

/** 字母标签归一化：A_1 / A₁ / a1 → A1（AI 三种写法都出现过，会让拓扑计数/遮挡键错位） */
function normalizeLabels(spec) {
  if (!spec || typeof spec !== 'object') return spec
  const fix = (n) => String(n || '')
    .replace(/[₀-₉]/g, (d) => String('₀₁₂₃₄₅₆₇₈₉'.indexOf(d)))
    .replace(/^([A-Za-z])[_-]?(\d+)$/, (_, ch, num) => ch.toUpperCase() + num)
    .replace(/^([A-Za-z])$/, (_, ch) => ch.toUpperCase())
  const out = { ...spec }
  if (out.extraPoints && typeof out.extraPoints === 'object') {
    const ep = {}
    for (const [n, def] of Object.entries(out.extraPoints)) {
      const d = { ...(def || {}) }
      if (Array.isArray(d.edge)) d.edge = d.edge.map(fix)
      ep[fix(n)] = d
    }
    out.extraPoints = ep
  }
  const fixPairs = (arr) => (Array.isArray(arr) ? arr.filter(Array.isArray).map((e) => e.map(fix)) : arr)
  out.extraSegments = fixPairs(out.extraSegments)
  out.extraDashed = fixPairs(out.extraDashed)
  if (out.points && typeof out.points === 'object') {
    const pts = {}
    for (const [n, v] of Object.entries(out.points)) pts[fix(n)] = v
    out.points = pts
  }
  if (out.apexAt) out.apexAt = fix(out.apexAt)
  return out
}

/** 确定性虚实线纠正：AI 的 extraSegments/extraDashed 按几何遮挡重算重排（保留线，不丢线）。 */
function normalizeHiddenLines(spec) {
  if (!spec || typeof spec !== 'object') return spec
  const faces = FACES[spec.shape]
  if (!faces) return spec
  const segs = Array.isArray(spec.extraSegments) ? spec.extraSegments.filter(Array.isArray) : []
  const dash = Array.isArray(spec.extraDashed) ? spec.extraDashed.filter(Array.isArray) : []
  if (!segs.length && !dash.length) return spec
  const points = applyShapeTemplate({ ...spec, extraSegments: [], extraDashed: [] })?.points || null
  if (!points) return spec
  const all = [...segs, ...dash].filter((e) => points[e[0]] && points[e[1]])
  if (!all.length) return spec
  const hide = occludedEdgeSet(points, all, faces)
  const correctedSeg = []
  const correctedDash = []
  for (const e of all) (hide.has(edgeKey(e[0], e[1])) ? correctedDash : correctedSeg).push(e)
  return { ...spec, extraSegments: correctedSeg, extraDashed: correctedDash }
}

function extractJson(text) {
  const s = String(text || '').replace(/```[a-zA-Z]*/g, '').trim()
  const a = s.indexOf('{')
  if (a < 0) return null
  let depth = 0
  for (let i = a; i < s.length; i++) {
    if (s[i] === '{') depth++
    else if (s[i] === '}') {
      depth--
      if (depth === 0) {
        try { return JSON.parse(s.slice(a, i + 1)) } catch { return null }
      }
    }
  }
  return null
}

/**
 * ★ 不再按关键词硬改 shape（2026-12-04 零妥协改造）。
 * 形实一致性改由 MasterCommander 的 Vision QA 终审：
 * 【题干 + 刚生成的图】同时送多模态模型，不符即打回 Fixer 重写结构参数。
 * 这里只做结构自洽体检，绝不用"看到四棱锥就强改"的作坊逻辑冒充质检。
 */
export function validateSpec(spec) {
  const problems = []
  if (!spec || typeof spec !== 'object') return ['非对象']
  if (spec.shape && spec.shape !== 'none' && !SHAPE_TEMPLATES[spec.shape]) {
    problems.push(`未知几何体类型 ${spec.shape}`)
  }
  const tpl = SHAPE_TEMPLATES[spec.shape]
  if (spec.base) {
    const k = String(spec.base.kind || '').toLowerCase()
    if (!['rhombus', 'rect', 'square', 'trapezoid', 'square-trapezoid'].includes(k)) problems.push(`base.kind="${spec.base.kind}" 非法`)
    if (k === 'rhombus' && !(Number(spec.base.side) > 0)) problems.push('菱形底缺少 side')
    if (k === 'rhombus') {
      const a = Number(spec.base.angleDeg)
      if (!(a > 0 && a < 180)) problems.push('菱形底 angleDeg 应为 (0,180) 之间')
    }
    if (k === 'rect' && !(Number(spec.base.w) > 0)) problems.push('矩形底缺少 w')
    if (k === 'square-trapezoid') {
      if (!(Number(spec.base.side) > 0)) problems.push('垂直组合体缺少 side（AB=AD）')
      const ratio = Number(spec.base.cdRatio)
      if (!(ratio > 1 && ratio < 4)) problems.push('cdRatio 应在 (1,4)（CD>AB）')
    }
    if (k === 'trapezoid') {
      const ss = Number(spec.base.s)
      if (!(ss > 0)) problems.push('梯形底缺少 s')
      // ★ 面积参数化（2026-12-04）：下界由 area 决定（h≤s ⇒ s≥√(area/1.5)），不写死 3√3
      const area = Number(spec.base.area ?? spec.area ?? 0)
      if (Number(spec.base.area) < 0) problems.push('梯形面积 area 非法')
      const smin = foldTrapezoidSMin(area > 0 ? area : 3 * Math.sqrt(3))
      if (ss > 0 && ss < smin - 1e-9) {
        problems.push(`梯形 s=${ss} 小于下界 √(area/1.5)≈${smin.toFixed(4)}（area=${area > 0 ? area : '默认3√3'}）`)
      }
    }
  }
  if (spec.shape === 'fold-trapezoid') {
    if (!spec.base || String(spec.base.kind || '').toLowerCase() !== 'trapezoid') {
      problems.push('fold-trapezoid 必须声明 base.kind="trapezoid" 并给 s')
    }
    const ft = Number(spec.fold?.t ?? 0.5)
    const fa = Number(spec.fold?.angleDeg ?? 60)
    if (!(ft > 0 && ft < 1)) problems.push(`fold.t=${ft} 应在 (0,1) 开区间（E 在 AD 内部）`)
    if (!(fa > 0 && fa < 180)) problems.push(`fold.angleDeg=${fa} 应在 (0,180)`)
  }
  if (spec.apexAt && tpl && !tpl.points[String(spec.apexAt)]) {
    problems.push(`apexAt="${spec.apexAt}" 不是该几何体的底顶点`)
  }
  if (spec.apexAt && !spec.base && tpl) {
    // 顶点锚在角上却没说明底面形状时，提醒但不阻断（默认正方形底仍是合法图形）
  }
  const known = new Set([...(tpl ? Object.keys(tpl.points) : []), ...Object.keys(spec.points || {}),
    ...Object.keys(spec.extraPoints || {})])
  for (const [name, def] of Object.entries(spec.extraPoints || {})) {
    if (Array.isArray(def?.at)) continue
    if (!Array.isArray(def?.edge) || def.edge.length !== 2) { problems.push(`${name} 缺少 edge`); continue }
    for (const v of def.edge) if (!known.has(v)) problems.push(`${name} 挂在未声明的顶点 ${v} 上`)
    const t = Number(def.t)
    if (Number.isFinite(t) && (t < 0 || t > 1)) problems.push(`${name} 的 t=${t} 越界（应在 0~1）`)
  }
  return problems
}

/**
 * 结构级重绘主入口。
 * @returns {Promise<{dataUrl:string,width:number,height:number,spec:object,warnings:string[]}>}
 */
export async function specRedraw({ stem = '', caption = '', imageBase64 = '', mimeType = 'image/jpeg', maxTries = 2, feedback = '', nonce = '', overrides = null, signal } = {}) {
  if (!isDoubaoConfigured()) throw new Error('视觉模型未配置')
  // ★ 允许「只给题干、没有原图」：组卷/无图题的后台自动配图就是这条路径，
  //   模型只靠文字描述推拓扑（本来就不该依赖原图猜坐标）。
  const hasImage = Boolean(imageBase64)

  let retryFeedback = String(feedback || '')
  let lastErr = ''
  for (let attempt = 1; attempt <= maxTries; attempt++) {
    if (signal?.aborted) throw Object.assign(new Error('任务已被中止（结构解析阶段）'), { code: 'ABORTED' })
    const user = [
      `【题干（权威输入）】\n${String(stem || '').slice(-900)}`,
      caption ? `【图形简述】${String(caption).slice(0, 120)}` : '',
      hasImage ? '' : '【注意】本题没有原图，请完全依据题干文字推断图形结构；题干信息不足以确定图形时，note 里说明并给出最合理的标准画法。',
      '【形实铁律】题干说的是什么几何体就必须画什么几何体。"铁块/容器/工件/材质"是材料或用途描述，不得据此改换几何体；例如「正四棱锥铁块」必须画正四棱锥，不能画长方体。',
      retryFeedback ? `\n【视觉终审 / 结构体检未通过，必须针对性修正，严禁重复上一版错误】\n${String(retryFeedback).slice(0, 1400)}` : '',
      `\n【本次生成批次】${nonce || `${Date.now()}_${attempt}`}（严禁复用历史缓存结果）`,
      '\n请输出结构 JSON。',
    ].filter(Boolean).join('\n')

    let spec = null
    try {
      const raw = hasImage
        ? await callDoubaoVisionAI(SPEC_SYSTEM, user, imageBase64, mimeType, {
            label: `FigureSpec-${attempt}`, timeoutMs: 90000, maxTokens: 1800, temperature: 0.05, signal,
          })
        : await callDoubaoAI(SPEC_SYSTEM, user, {
            temperature: 0.05, maxTokens: 1800,
            cacheBypass: true, sessionId: `figure-spec-${nonce || Date.now()}-${attempt}`,
            label: `FigureSpec-${attempt}`, signal,
          })
      spec = extractJson(raw)
    } catch (e) {
      lastErr = `解析调用失败：${e?.message || e}`
      retryFeedback = lastErr
      continue
    }
    if (!spec) { lastErr = '结构 JSON 解析失败'; retryFeedback = lastErr; continue }
    spec = normalizeLabels(spec)

    // Fixer 可按 QA 断言确定性覆写几何参数（比例 / 顶点高度），覆写后再做结构体检
    if (overrides && typeof overrides === 'object') spec = { ...spec, ...overrides }
    // 形实一致性不在这里用关键词篡改；交给 Commander → Vision QA → Fixer 闭环。
    const problems = validateSpec(spec)
    if (problems.length) {
      lastErr = problems.join('；')
      retryFeedback = `${lastErr}。请修正后重新输出，extraPoints 必须用 edge+t 参数化。`
      continue
    }
    // ★ 确定性虚实线纠正（遮挡关系由 geometryOcclusion 射线-面求交决定，AI 只提供线）
    spec = normalizeHiddenLines(spec)

    if (signal?.aborted) throw Object.assign(new Error('任务已被中止（渲染前）'), { code: 'ABORTED' })
    try {
      const { png, view, warnings } = await renderTextbookFigure({ ...spec, shape: spec.shape === 'none' ? undefined : spec.shape })
      if (!png?.length) throw new Error('渲染返回空图')
      let width = 900
      let height = 820
      try {
        const sharp = (await import('sharp')).default
        const meta = await sharp(png).metadata()
        width = meta.width || width
        height = meta.height || height
      } catch { /* 尺寸读不到不影响出图 */ }
      return {
        dataUrl: `data:image/png;base64,${png.toString('base64')}`,
        width, height, spec, warnings: warnings || [],
      }
    } catch (e) {
      lastErr = `渲染失败：${e?.message || e}`
      retryFeedback = lastErr
    }
  }
  throw new Error(lastErr || '结构级重绘未成功')
}

export default { specRedraw }
