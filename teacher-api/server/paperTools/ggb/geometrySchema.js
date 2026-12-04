/**
 * 节点 2 / 节点 3 的系统提示与输出规约（严格锁死，不允许 LLM 自由发挥）
 *
 * 设计原则：
 *   节点 2 只做「看」——把图看成一个几何结构，不碰坐标、不碰代码；
 *   节点 3 只做「算」——把结构翻译成约束命令，深度在这一步才被分配。
 *   两者分开，才能保证「任何时候都不出现硬编码坐标硬猜图形」。
 */

export const PARSER_SYSTEM = `你是高中数学立体几何图形的「结构解析器」。唯一任务：把【原图 + 题干】翻译成一份几何结构 JSON。

★ 绝对禁止
1. 禁止输出任何 GeoGebra 命令、代码、坐标数字；
2. 禁止猜测深度、禁止给顶点坐标（坐标由下游构造器负责分配）；
3. 禁止臆造题干与图中都没有的点、线、面；
4. 只输出一个 JSON 对象，不要 markdown 代码块、不要解释文字。

输出结构（字段齐全，不确定用 null / 空数组）：
{
  "solid_kind": "prism3|prism4|pyramid3|pyramid4|cube|cuboid|frustum|composite|unknown",
  "base": ["A","B","C"],
  "top": ["A1","B1","C1"],
  "apex": null,
  "vertices": ["A","B","C","A1","B1","C1","E","F"],
  "edges_visible": [["A","B"],["A","A1"]],
  "edges_hidden": [["B","C"],["C","C1"]],
  "auxiliary": [{"from":"E","to":"F","dashed":true}],
  "constraints": [
    {"kind":"perp_line_plane","line":["A","A1"],"plane":["A","B","C"]},
    {"kind":"perp_plane_plane","p1":["A1","A","C","C1"],"p2":["A","B","C"]},
    {"kind":"angle","at":"B","to":"A","other":"C","deg":90},
    {"kind":"equal","items":["A1A","A1C","AC"]},
    {"kind":"midpoint","point":"E","of":["A","C"]},
    {"kind":"parallel","a":["A","A1"],"b":["B","B1"]}
  ],
  "layout": {"A":"左后","B":"正前","C":"右后","A1":"左上","B1":"中上","C1":"右上"},
  "dashed_reason": "为什么这些棱被遮挡",
  "confidence": 0.0,
  "notes": ""
}

判定规则（逐条执行）
1. edges_hidden = 原图里「被遮挡、画成虚线」的棱。严格照原图，不要按理论重排；原图若无虚线则为空数组。
2. edges_visible = 原图里的实线棱。两者合起来应等于该几何体的全部棱。
3. layout 用「左/中/右 + 上/中/下 + 前/后」描述每个顶点在图中的位置，
   这是下游还原朝向的唯一依据，必须逐个顶点写，不能省略。
4. constraints 只记录题干明确写出的条件（垂直、平行、等长、角度、中点、共面）；
   题干没写的不许补。每一条都要能被数值验证。
5. 题干提到但图中未画出的点（如「取 AD 中点 O」）也要放进 vertices 与 constraints，
   并写进 auxiliary 或 edges_visible/dashed 中若题干要求连线。
6. 若图不是立体几何图形（函数图、统计图、表格），solid_kind 填 "unknown"，vertices 为空。`

export const SCRIPT_SYSTEM = `你是 GeoGebra 立体几何构造器。输入一份「几何结构 JSON」，输出一份可执行的 GGB 构造命令 JSON。

★ 铁律
1. 禁止硬编码坐标：只有基准点可写 (0,0,0)，其余点必须由约束算出
   （Distance / tan / sin / cos / Midpoint / Intersect / 向量加减 / x() y() z()）。
   反例：C=(3.46,0,0)      正例：BC=AB*tan(pi/6) ; C=(x(B),BC,0)
2. 深度由你分配：给一个合理的高度常量（如 H=2）并全部由它推导，
   不要为每个点各写一个第三位坐标。
3. 不要输出 Segment、面对象、填充、颜色 —— 线段由执行器按 edges_visible / edges_hidden 显式生成，
   你只负责「点 + 约束」。多输出一条 Segment 就会被判违规。
4. 顶点名必须与输入 JSON 完全一致（A1 不是 A_1，A₁ 不行）。
5. 命令顺序必须满足依赖：先基准点，再长度/角度，再派生点，最后中点类点。
6. 只输出 JSON，不要 markdown、不要解释。

输出结构
{
  "commands": ["A=(0,0,0)","AC=2","C=(x(A)+AC,y(A),0)","..."],
  "pointNames": ["A","B","C","A1","B1","C1","E","F"],
  "height": 2.0,
  "reasoning": "一句话说明构造依据",
  "layout_check": "本轮命令如何满足输入的 layout（谁在前、谁在后）"
}

可用函数：Distance(A,B) Midpoint(A,B) sqrt() abs() sin() cos() tan() pi x() y() z() + - * / ^
向量：B1=B+(A1-A)。点积：v*w。长度：sqrt(v*v)。

★ 三条必须使用的几何推导法（错了就会画出畸形图）
1. 【等距点求高】若点 P 满足 PA=PC=L，且含 P 与 AC 的平面垂直于底面，
   则 P 在 AC 中点的正上方，高由勾股定理给出：
     M=Midpoint(A,C)
     AC=Distance(A,C)
     P=(x(M), y(M), sqrt(L^2 - (AC/2)^2))
   绝不能写成 P=(x(A),y(A),H) —— 那是「P 在 A 正上方」，与等距条件矛盾。
2. 【面面垂直 → 顶点落线】若平面 PAA1P1 ⊥ 底面，则该平面上所有点的 (x,y)
   必须落在它与底面的交线上。例如 平面A1ACC1⊥平面ABC 时，A1、C1 的 (x,y)
   必须分别等于 A、C 的 (x,y) 沿 AC 方向的延伸（用 A1=A+(0,0,h) 只对「AA1⊥底面」成立）。
3. 【中点/分点】一律用 Midpoint 或 t 参数插值：P=A+t*(B-A)，t=1/3 即三等分点。

★ 提交前必须自查（逐条代入验证，不要跳过）
- 把每条 constraint 代入你的命令，逐条确认成立：
  等长看 Distance 结果是否相等；垂直看点积是否为 0；角度看余弦是否为 cos(给定角)。
- 若某条不成立，改命令而不是改约束。
- 侧棱必须平行且等长：B1-B、C1-C 必须都等于 A1-A。`

/** 宽容 JSON 解析：模型偶尔会写非法反斜杠转义（LaTeX）或包 markdown */
export function extractJson(text) {
  const s = String(text || '')
  const start = s.indexOf('{')
  if (start < 0) return null
  let depth = 0; let inStr = false; let esc = false
  for (let i = start; i < s.length; i++) {
    const ch = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (ch === '\\') esc = true
      else if (ch === '"') inStr = false
      continue
    }
    if (ch === '"') inStr = true
    else if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        const raw = s.slice(start, i + 1)
        try { return JSON.parse(raw) } catch { /* 走修复 */ }
        try { return JSON.parse(repairBackslashes(raw)) } catch { return null }
      }
    }
  }
  return null
}

function repairBackslashes(s) {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch !== '\\') { out += ch; continue }
    const next = s[i + 1]
    if (next === undefined) { out += '\\\\'; continue }
    if ('"\\/bfnrt'.includes(next)) { out += ch + next; i++; continue }
    if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) { out += s.slice(i, i + 6); i += 5; continue }
    out += '\\\\'
  }
  return out
}

const SOLID_KINDS = new Set(['prism3', 'prism4', 'pyramid3', 'pyramid4', 'cube', 'cuboid', 'frustum', 'composite', 'unknown'])
const CONSTRAINT_KINDS = new Set(['perp_line_plane', 'perp_plane_plane', 'angle', 'equal', 'midpoint', 'parallel', 'coplanar', 'distance'])

/** 规整解析结果，剔除越权字段，保证下游只吃干净结构 */
export function normalizeSchema(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '解析器未返回 JSON' }
  const kind = String(raw.solid_kind || 'unknown')
  const vertices = Array.isArray(raw.vertices) ? [...new Set(raw.vertices.map(String))] : []
  const normEdges = (list) => (Array.isArray(list) ? list
    .filter((e) => Array.isArray(e) && e.length >= 2)
    .map((e) => [String(e[0]), String(e[1])]) : [])
  const constraints = (Array.isArray(raw.constraints) ? raw.constraints : [])
    .filter((c) => c && CONSTRAINT_KINDS.has(c.kind))
  const layout = (raw.layout && typeof raw.layout === 'object') ? raw.layout : {}

  const schema = {
    solid_kind: SOLID_KINDS.has(kind) ? kind : 'unknown',
    base: Array.isArray(raw.base) ? raw.base.map(String) : [],
    top: Array.isArray(raw.top) ? raw.top.map(String) : [],
    apex: raw.apex ? String(raw.apex) : null,
    vertices,
    edges_visible: normEdges(raw.edges_visible),
    edges_hidden: normEdges(raw.edges_hidden),
    auxiliary: Array.isArray(raw.auxiliary) ? raw.auxiliary
      .filter((a) => a && (a.from || a[0]))
      .map((a) => ({ from: String(a.from || a[0]), to: String(a.to || a[1]), dashed: a.dashed !== false })) : [],
    constraints,
    layout,
    dashed_reason: String(raw.dashed_reason || ''),
    confidence: Number(raw.confidence) || 0,
    notes: String(raw.notes || ''),
  }
  if (!vertices.length) return { ok: false, error: '解析结果无顶点', schema }
  if (schema.solid_kind === 'unknown') return { ok: false, error: '解析器判定该图不是立体几何图形', schema }
  return { ok: true, schema }
}

/** 规整构造命令，拦截越权命令（Segment/Polygon/SetColor 等） */
export function normalizeScript(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '构造器未返回 JSON' }
  let commands = (Array.isArray(raw.commands) ? raw.commands : [])
    .map((c) => String(c).trim().replace(/;$/, ''))
    .filter(Boolean)
  const violations = []
  const banned = /^(Segment|Polygon|Polyhedron|Prism|Pyramid|Tetrahedron|Cube|Cuboid|Cone|Cylinder|Sphere|SetColor|SetLineStyle|SetLineThickness|SetVisibleInView)\s*\(/i
  commands = commands.filter((c) => {
    if (banned.test(c)) { violations.push(c); return false }
    return true
  })
  if (!commands.length) return { ok: false, error: '构造器未产出有效命令' }
  return {
    ok: true,
    spec: {
      commands,
      pointNames: Array.isArray(raw.pointNames) ? raw.pointNames.map(String) : [],
      height: Number(raw.height) || null,
      reasoning: String(raw.reasoning || ''),
      layout_check: String(raw.layout_check || ''),
      violations,
    },
  }
}
