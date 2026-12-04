/**
 * Tool_DrawGeometry 的服务端 HTTP 封装
 * ------------------------------------------------------------------
 * 自然语言描述 → DeepSeek 生成几何 DSL → 本地 geometry-dsl 服务精确渲染 PNG。
 *
 * 铁律（沿用战役二冻结结论）：
 *   1. AI 只输出拓扑约束，不编造像素坐标；坐标由 Python DSL 的 resolve_scene 用数学公式算。
 *   2. 渲染失败 / DSL 非法 → 直接报错，绝不返回占位图或伪造图片。
 *   3. 立体图用 3d_coord + 斜二测投影，不用 plane 硬画。
 */
import { callDeepSeekAI } from '../deepseekClient.js'

const DSL_SERVICE = process.env.GEOMETRY_DSL_URL || 'http://127.0.0.1:8804'

const SYSTEM = `你是「K12 教学图结构化提取器」。只输出合法 JSON 对象，不输出解释、注释、Markdown 代码块。

【硬约束】
1. 规则图形（正多边形/圆/坐标系）只输出 sides / radius / center / rotation_deg 等约束，禁止逐点编造坐标。
2. 只有题干明确给出的自由点（如 A(1,2,3)）才写进 points。
3. 印刷字母、数值、垂直/平行/相切/中点关系写进 labels / segments / marks；无法判断虚实线时 style="unknown"。
4. 立体图形（棱锥/棱柱/正方体/长方体）必须用 type="3d_coord"，origin 取底面顶点，axes 取该顶点出发的三条棱，points 用三维坐标。
5. 物理受力图、化学装置图用 type="plane"，用 points/segments/labels/annotations 表达，subject 字段照用户给的写。

【plane schema】
{"version":"1.0","type":"plane","title":"","view":{"xlim":[-3,3],"ylim":[-3,3],"axes":{"show":false,"arrow":true,"xlabel":"x","ylabel":"y","origin":"O","ticks":[]},"grid":false},"constructs":[],"points":{},"segments":[{"from":"A","to":"B","style":"solid","label":""}],"marks":[],"annotations":[]}

【3d_coord schema】
{"version":"1.0","type":"3d_coord","origin":"A","axes":["AB","AD","AP"],"show_axes":false,"points":{"A":[0,0,0],"B":[2,0,0],"D":[0,2,0],"P":[0,0,3]},"segments":[{"from":"A","to":"B","style":"solid"}],"annotations":[]}

show_axes 默认 false；教辅/试卷图不要画坐标轴箭头与 x/y/z 字样。
6. 点字母由渲染器自动标注，禁止在 annotations 里重复输出 type="label"。annotations 只写真实说明文字，且 at 必须是 [x,y] 数值坐标；不确定就不输出 annotations。`

function extractJson(raw) {
  const s = String(raw || '').replace(/```(?:json)?/gi, '').trim()
  const start = s.indexOf('{')
  if (start < 0) throw new Error('模型未输出 DSL JSON')
  let depth = 0; let end = -1; let inStr = false; let esc = false
  for (let i = start; i < s.length; i++) {
    const c = s[i]
    if (inStr) {
      if (esc) esc = false
      else if (c === '\\') esc = true
      else if (c === '"') inStr = false
      continue
    }
    if (c === '"') inStr = true
    else if (c === '{') depth++
    else if (c === '}') { depth--; if (depth === 0) { end = i + 1; break } }
  }
  if (end < 0) throw new Error('模型输出的 DSL JSON 不完整')
  return JSON.parse(s.slice(start, end))
}

/**
 * @param {{description:string, diagram_type?:string, subject?:string, ggb_xml?:string,
 *          style?:string, output_format?:string}} args
 * @returns {Promise<{png_data_url:string, dsl:object, width:number, height:number,
 *                    engine:string, validation:object}>}
 */
export async function drawGeometry(args = {}) {
  const description = String(args.description || '').trim()
  if (!description) throw new Error('缺少图形描述 description')

  const diagramType = String(args.diagram_type || 'plane')
  const subject = String(args.subject || '数学')
  const wantType = ['solid'].includes(diagramType) ? '3d_coord' : 'plane'
  const style = args.style === 'sketch' ? 'sketch' : 'textbook'

  let dsl = null; let lastErr = null
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const user = [
        `学科：${subject}；图形类型：${diagramType}；目标 DSL type：${wantType}`,
        `图形描述：${description.slice(0, 3000)}`,
        args.ggb_xml ? '参考构造（base64，仅作语义参考，不要原样输出）：' + String(args.ggb_xml).slice(0, 500) : '',
        lastErr ? `上一次输出被拒绝：${lastErr.message}。请修正后重新输出。` : '',
        '只输出 JSON。',
      ].filter(Boolean).join('\n')
      const raw = await callDeepSeekAI(SYSTEM, user, {
        label: `Agent-DrawGeometry-DSL-${attempt + 1}`,
        temperature: 0.05,
        maxTokens: 2500,
        timeoutMs: 45000,
      })
      dsl = extractJson(raw)
      if (dsl.type !== wantType) throw new Error(`DSL type 应为 ${wantType}，实际为 ${dsl.type}`)
      if (!dsl.version) dsl.version = '1.0'
      // 教辅/试卷风统一隐藏坐标轴：不依赖模型是否照做，代码层硬保证
      if (wantType === '3d_coord' && style !== 'sketch') dsl.show_axes = false
      // 点字母由渲染器自动标注；位置非数值的 annotation 会导致标签堆在图下方，代码层剔除
      if (Array.isArray(dsl.annotations)) {
        dsl.annotations = dsl.annotations.filter((a) => a && typeof a === 'object'
          && a.type !== 'label'
          && Array.isArray(a.at) && a.at.length >= 2
          && Number.isFinite(Number(a.at[0])) && Number.isFinite(Number(a.at[1])))
      }
      break
    } catch (e) {
      lastErr = e
      if (attempt === 1) throw new Error(`图形 DSL 生成失败：${e.message}`)
    }
  }

  const resp = await fetch(`${DSL_SERVICE}/render`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dsl, style, validate: true }),
    signal: AbortSignal.timeout(60000),
  })
  const text = await resp.text()
  let out
  try { out = JSON.parse(text) } catch { throw new Error(`几何渲染服务返回非 JSON：${text.slice(0, 200)}`) }
  if (!resp.ok || !out.ok) {
    throw new Error(`几何渲染失败：${out.error || out.validation?.reasons?.join('；') || 'HTTP ' + resp.status}`)
  }

  return {
    png_data_url: `data:image/png;base64,${out.png_base64}`,
    dsl,
    width: out.width,
    height: out.height,
    validation: out.validation || { ok: true },
    engine: 'geometry-dsl/matplotlib',
  }
}

export default { drawGeometry }
