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
import { buildConicSpec } from './conicTemplates.js'

const SHAPE_LIST = Object.keys(SHAPE_TEMPLATES).join('|')
const CONIC_KINDS = 'ellipse|hyperbola|parabola|scatter'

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
  "conic": {"kind":"ellipse","a":4,"b":3},
  "note": "一句话说明你如何理解这张图"
}

【字段说明】
- shape：几何体类型。cube=正方体(ABCD-A1B1C1D1)、pyramid4=四棱锥(P-ABCD)、pyramid3=三棱锥(P-ABC)、
  prism3=三棱柱(ABC-A1B1C1)、prism4=四棱柱、cuboid=长方体、fold-trapezoid=折叠梯形、
  square-trapezoid=梯形与正方形所在平面垂直（如「正方形ADEF与梯形ABCD所在平面互相垂直」）、
  parallelepiped=平行六面体/斜四棱柱（侧棱平行且相等、不垂直底面）。
  平面/圆锥曲线用 "none" 并填 curves。
- base：**底面形状，必须按题干如实填写**，这是图形正确与否的关键。
  · kind="rhombus" 菱形：给 side（AB 边长）与 angleDeg（∠BAD 度数）。例「底面为菱形，AB=2，∠BAD=π/3」→ {"kind":"rhombus","side":2,"angleDeg":60}
  · kind="rect" 矩形：给 w（AB）与 h（BC）。例「AB=2，BC=3」→ {"kind":"rect","w":2,"h":3}
  · kind="square" 正方形：给 side。题干只说正方体/正方形底时可省略不写。
  · kind="trapezoid" 梯形（折叠梯形专用）：给 s（AB=BC=s，AD=2s）与 area（题干给的梯形面积；未给则省略）。高 h=area/(1.5s)，要求 s≥√(area/1.5)。
  · kind="square-trapezoid" 垂直组合体：给 side（AB=AD 长度）与 cdRatio（CD/AB，通常 2）；配合 shape="square-trapezoid"。
  · kind="parallelogram" 平行四边形（平行六面体专用）：给 side 与 angleDeg（∠BAD）。
  · 底面还有高度差（棱柱）时加 "height"。
- apexAt：顶点在哪个底顶点正上方。**题干说某条侧棱垂直底面时必须填**：
  · 「PA⊥平面ABCD」→ "A"；「PD⊥底面」→ "D"；没说垂直也无特殊要求则不填（顶点默认在底面中心上方）。
- apexHeight：顶点相对底面的高度（几何体高）。题干给了具体高就填，没给可省略。
- extraPoints：附加点的**参数化定位**。edge 是它所在的棱（两个端点名），t 是从起点到终点的比例
  （中点 t=0.5，靠近起点三等分点 t=0.333，靠近终点 t=0.667）。**绝不给绝对坐标**。
- extraSegments / extraDashed：题目图上画出来的辅助线（对角线、中线、垂线、连线）。被几何体遮挡看不见的画成虚线。
- shear（平行六面体 / 斜四棱柱）：[dx, dy] 顶面相对底面的平移量，默认 [0.9, 0]。
  题干说「斜棱柱」「平行六面体」「侧棱与底面不垂直」时必须体现倾斜；
  题干说「直棱柱/正棱柱」则 shear 必须是 [0,0]。
- fold（仅 fold-trapezoid）：{"t":0.5,"angleDeg":60}
  · t：折痕端点 E 在 AD 上的位置，0=A，1=D；**E 是 AD 中点时为 0.5**。
  · angleDeg：A 绕折痕 BE 折起的角度，(0,180)。
  · 折痕是 BE（B 与 E），**不是 DC/AC**；折后点命名 A1。
- curves：平面解析几何图的**兜底**方程串，仅当 conic 无法描述时使用。
- conic：**坐标图优先走本字段**（椭圆/双曲线/抛物线/散点），由代码按参数确定性生成，禁止手写方程：
  · ellipse：{"kind":"ellipse","a":4,"b":3,"center":[0,0]}（题干 x²/16+y²/9=1 ⇒ a=4,b=3）。
  · hyperbola：{"kind":"hyperbola","a":2,"b":3,"focusAxis":"x"|"y"}；渐近线自动画。
  · parabola：{"kind":"parabola","p":2,"axis":"x"|"y","vertex":[0,0]}（y²=2px / x²=2py）。
  · scatter：{"kind":"scatter","points":[[1,2],[2,3]],"fit":true|false}；fit=true 自动画最小二乘拟合线。
  给了 conic 就不要手写 curves；焦点/顶点/渐近线由模板自动标注。

【易错点，务必自查】
1. **底面形状**：菱形≠正方形。看到「底面为菱形」必须写 base.kind=rhombus 并给 angleDeg，否则画出来就是错的。
2. **顶点位置**：题干说「PA⊥底面」而你把顶点放在底面中心上方 → 整张图错。必须填 apexAt="A"。
3. 点 E "在棱 PC 上"且没说比例 → t=0.5（中点）；"PE=2EC" → t=2/3；"2PE=EC" → t=1/3。
4. 底面对角线（AC、BD）属于辅助线，不是棱，放 extraSegments/extraDashed。
5. 图中被前面遮挡的棱/线画虚线；能看见的画实线。
6. 学生用笔手画的辅助线若与题意无关，不要收录。
7. **折叠梯形**：折痕是 BE，E 在 AD 上（默认中点 t=0.5），绝不写成 E 在 DC 上；base.kind 必须是 trapezoid，面积按题干填 area，s 必须 ≥√(area/1.5)。
8. **解析几何/坐标系图**：题干含「平面直角坐标系 / 轨迹 / 曲线 / 椭圆 / 双曲线 / 抛物线 / 圆 / 双纽线」且要求画图 → shape 必须是 "none"，
   优先用 conic 结构化参数（椭圆/双曲线/抛物线/散点）；无法归类时再写 curves（如 "x^2/2-y^2/3=1"）；**禁止**把解析几何题套成 cube/prism4/pyramid4 等立体模板。
9. **正方形与梯形垂直**：题干出现「正方形 XXX 与梯形 XXX 所在平面互相垂直」→ shape="square-trapezoid"，base.kind="square-trapezoid"，
   给 side（AB=AD 长度）与 cdRatio（CD/AB，通常 2）；不得输出 none/其他立体模板。
10. **立体 vs 解析判据**：题干没有三维顶点/棱/面描述（只有 xOy 坐标与方程）→ 一律 "none"+conic（或 curves），不能画成立体图。
11. **坐标图模板优先**：能归类为椭圆/双曲线/抛物线/散点图的必须填 conic 并给准确参数；散点读数按原图如实列出，不要臆造。`

/**
 * 坐标图模板展开：AI 只给参数，焦点/顶点/渐近线/拟合线由代码确定性算出。
 * 与既有 curves 通道同源，直接交给渲染器；模型手写的 curves/points 一律不采信。
 */
function applyConicTemplate(spec) {
  if (!spec || typeof spec !== 'object' || !spec.conic || typeof spec.conic !== 'object') return spec
  let built
  try {
    built = buildConicSpec(spec.conic)
  } catch (e) {
    throw Object.assign(new Error(`conic 参数非法：${e?.message || e}`), { code: 'CONIC_PARAM_INVALID' })
  }
  const { conic, curves: _curves, points: _points, captions: _captions, labelPlacement: _placement, ...rest } = spec
  return { ...rest, ...built, conic, sourceCurveFallback: false }
}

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
/**
 * 题干点名的「直线」必须真的画出来。
 * ─────────────────────────────────────────────
 * 2026-12-04 实证：题干「异面直线 BE 与 CD1 所成角」，AI 只画了 BE，
 * CD1 整条缺失，而粗粒度视觉终审只会说「这是平行六面体，符合」——查不出漏线。
 * 这不是阈值问题，是「完整性」问题：题干点了名却没画，必须打回重画。
 */
function namedLinesOf(stem) {
  const text = String(stem || '')
  const out = new Set()
  // 只认「直线/异面直线/棱/边」后面紧跟的两个大写点名（A、A1、B1 等）
  const push = (a, b) => { if (a && b && a !== b) out.add([a, b].sort().join('-')) }
  // ① 关键词直接带点名：「直线 BE」「棱 AA1」
  const re1 = /(?:异面直线|直线|棱|边)\s*([A-Z][0-9]?)\s*([A-Z][0-9]?)(?![A-Za-z0-9])/g
  for (const m of text.matchAll(re1)) push(m[1], m[2])
  // ② 并列结构：「BE 与 CD1」「AB 和 CD」——后半段往往不再重复「直线」二字
  const re2 = /([A-Z][0-9]?)\s*([A-Z][0-9]?)\s*(?:与|和|、)\s*([A-Z][0-9]?)\s*([A-Z][0-9]?)(?![A-Za-z0-9])/g
  for (const m of text.matchAll(re2)) { push(m[1], m[2]); push(m[3], m[4]) }
  return out
}

export function validateSpec(spec, stem = '') {
  const problems = []
  if (!spec || typeof spec !== 'object') return ['非对象']
  // 坐标图：参数必须能被模板确定性展开，禁止手写方程串蒙混过关
  if (spec.conic && typeof spec.conic === 'object') {
    const kind = String(spec.conic.kind || '').toLowerCase()
    if (!CONIC_KINDS.split('|').includes(kind)) {
      problems.push(`conic.kind="${spec.conic.kind}" 非法（支持 ${CONIC_KINDS}）`)
    } else {
      try { buildConicSpec(spec.conic) } catch (e) { problems.push(`conic 参数错误：${e?.message || e}`) }
    }
  }
  if (spec.shape && spec.shape !== 'none' && !SHAPE_TEMPLATES[spec.shape]) {
    problems.push(`未知几何体类型 ${spec.shape}`)
  }
  const tpl = SHAPE_TEMPLATES[spec.shape]
  if (spec.base) {
    const k = String(spec.base.kind || '').toLowerCase()
    if (!['rhombus', 'rect', 'square', 'trapezoid', 'square-trapezoid', 'parallelogram'].includes(k)) problems.push(`base.kind="${spec.base.kind}" 非法`)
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
  if (spec.shape === 'parallelepiped' || spec.shear) {
    const sh = Array.isArray(spec.shear) ? spec.shear : [spec.shear?.dx, spec.shear?.dy]
    if (spec.shape === 'parallelepiped' && !spec.shear) {
      // 缺省 shear 由模板给，合法
    } else if (!Array.isArray(sh) || sh.some((v) => !Number.isFinite(Number(v)))) {
      problems.push('shear 必须是 [dx, dy] 两个有限数')
    } else {
      const side = Number(spec.base?.side || spec.base?.w || 2)
      const mag = Math.hypot(Number(sh[0]), Number(sh[1]))
      if (mag > side * 1.6) problems.push(`shear 模长 ${mag.toFixed(2)} 过大（>1.6×底边 ${side}），会画出倾倒的多面体`)
    }
    if (spec.shape === 'parallelepiped' && spec.base && String(spec.base.kind || '').toLowerCase() === 'square') {
      problems.push('平行六面体底面不能声明 square（必须是平行四边形/菱形），否则与侧棱倾斜矛盾')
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
  // ★ 完整性：题干点名的直线必须出现在 segments / dashed / extraSegments / extraDashed 中
  // 只对「异面直线 X 与 Y」这种必须把两条线都画出来的题强制完整性；
  // 普通「直线 AB 与平面 α 所成角」不强制（教材图也常省略），避免误杀（三棱柱实测）。
  const strictLines = /异面直线/.test(String(stem || ''))
  if (strictLines && spec && typeof spec === 'object') {
    const want = namedLinesOf(stem)
    if (want.size) {
      const have = new Set()
      const collect = (list) => {
        for (const e of Array.isArray(list) ? list : []) {
          if (Array.isArray(e) && e.length === 2) have.add([String(e[0]), String(e[1])].sort().join('-'))
        }
      }
      collect(spec.segments); collect(spec.dashed)
      collect(spec.extraSegments); collect(spec.extraDashed)
      // 模板自带棱也算（含底面/侧棱）
      const tpl2 = SHAPE_TEMPLATES[spec.shape]
      if (tpl2) { collect(tpl2.segments); collect(tpl2.dashed) }
      const missing = [...want].filter((k) => !have.has(k))
      if (missing.length) {
        problems.push(`题干点名的直线未画出：${missing.map((k) => k.replace('-', '')).join('、')}（必须补进 extraSegments 或 extraDashed）`)
      }
    }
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
    // ★ 坐标图模板：AI 只给参数，方程/焦点/顶点/渐近线/拟合线全部由代码确定性生成
    try {
      spec = applyConicTemplate(spec)
    } catch (e) {
      lastErr = `${e?.message || e}（code=${e?.code || 'CONIC_EXPAND_FAILED'}）`
      retryFeedback = lastErr
      continue
    }
    // 形实一致性不在这里用关键词篡改；交给 Commander → Vision QA → Fixer 闭环。
    const problems = validateSpec(spec, stem)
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
