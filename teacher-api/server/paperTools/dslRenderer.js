/**
 * dslRenderer.js —— 几何 DSL 渲染桥接（Node ⇄ Python 8804）
 *
 * 铁律：
 * 1. 大模型只输出 [[DSL: {...}]] 拓扑 JSON，绝不输出图片；渲染 100% 由本地 Matplotlib 代码完成。
 * 2. 渲染前 Python 侧做几何断言（坐标重合/退化边/越界/异常）；失败立刻废弃该图。
 * 3. 降级：渲染失败 → 用该题原图裁切图 → 仍无图则留白警告。绝不展示错误图。
 * 4. 输出两个模式：html（前端直接显示 <img>）、markdown（Word/PDF 用 [[FIG:dsl_N]] 占位符）。
 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { callDoubaoAI, isDoubaoConfigured } from '../doubaoClient.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SERVICE_PORT = Number(process.env.GEOMETRY_DSL_PORT || 8804)
const SERVICE_URL = `http://127.0.0.1:${SERVICE_PORT}`
const PY_SCRIPT = path.resolve(__dirname, '../../../geometry_dsl/geometry_service.py')

export const DSL_BLOCK_RE = /\[\[DSL:\s*(\{[\s\S]*?\})\s*\]\]/g

/** Node 侧 Prompt（与 geometry_dsl/dsl.py 保持一致），供原图质量差时让文本模型补 DSL */
export const GEOMETRY_DSL_SYSTEM_PROMPT_JS = `你是「K12 数学几何拓扑提取器」。你只输出结构化 JSON DSL，绝不输出图片、SVG 或绘图代码。
硬约束：
1. 正多边形/圆/坐标系只输出约束参数（sides/radius/center/rotation_deg/axes/origin），顶点由后端代码用三角函数精确计算，禁止逐点编造坐标。
2. 解析式明确的规则函数图用 type="function" 的表达式表达，后端按表达式采样，禁止手写像素点。
3. 只输出一个合法 JSON 对象（双引号、无注释、无尾逗号），字段严格按下列 schema：
{
  "version":"1.0",
  "type":"plane" | "3d_coord",
  "title":"可选",
  "view":{"xlim":[-3,3],"ylim":[-3,3],"axes":{"show":true,"arrow":true,"xlabel":"x","ylabel":"y","origin":"O","ticks":[-2,-1,1,2]},"grid":false},
  "constructs":[{"id":"hex","kind":"regular_polygon","sides":6,"center":[0,0],"radius":2,"rotation_deg":0,"labels":["A","B","C","D","E","F"],"closed":true},{"kind":"circumcircle","of":"hex"}],
  "points":{"M":[1,1]},
  "segments":[{"from":"A","to":"D","style":"solid","label":"AD"}],
  "marks":[{"kind":"angle","center":"O","p1":"A","p2":"B","label":"60°"}],
  "annotations":[{"text":"说明","at":[0,-2.6],"ha":"center"}]
}
3d_coord 场景：{"version":"1.0","type":"3d_coord","origin":"C","axes":["CB","CD","CP"],"points":{"A":[1,2,3]},"segments":[...]}
4. 题干是权威语义来源：比例、垂直、平行、中点、虚实线关系必须严格按题干计算，禁止目测。
5. 图中没有的元素不要编造；完全无法解析时只输出 {"error":"无法识别图形拓扑"}。`

/** 从 AI 文本中稳健抽取 DSL JSON（忽略围栏/前后说明/嵌套花括号） */
export function extractDslJson(raw) {
  const s = String(raw || '').replace(/^\uFEFF/, '').trim()
  const start = s.indexOf('{')
  if (start < 0) throw new Error('几何模型未输出 JSON')
  let depth = 0, end = -1, inStr = false, esc = false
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
  if (end < 0) throw new Error('几何模型 JSON 不完整')
  const obj = JSON.parse(s.slice(start, end))
  if (!obj || typeof obj !== 'object' || obj.error) throw new Error(String(obj?.error || '几何模型输出非法'))
  return obj
}

/**
 * 原图裁切质量极差 / 完全无法还原时的兜底：让文本模型只输出 DSL，由代码画图。
 * 不调用任何生图模型；失败返回 null，由调用方回退原图或留白。
 */
export async function generateDslFromStem(stem, { label = 'Geometry-DSL-Fallback', timeoutMs = 60000 } = {}) {
  if (!isDoubaoConfigured()) return null
  try {
    const raw = await callDoubaoAI(GEOMETRY_DSL_SYSTEM_PROMPT_JS,
      `题目：${String(stem || '').slice(-900)}\n\n原卷配图裁切质量极差或缺失。请根据题干的几何关系，只输出该图的 DSL JSON。`,
      { label, timeoutMs, maxTokens: 2500, temperature: 0.05 })
    return extractDslJson(raw)
  } catch (e) {
    console.warn('[dslRenderer] DSL 兜底生成失败', { error: e?.message })
    return null
  }
}

const WARNING_HTML = '<p style="color:#b04a4a;margin:6px 0">（本题需配图，代码渲染失败且原图缺失，请老师手动补图）</p>'
const WARNING_TEXT = '（本题需配图，代码渲染失败且原图缺失，请老师手动补图）'

let healthChecked = false
let healthPromise = null

/** 探活；首次调用时若服务未起，静默拉起（windowsHide 避免黑框闪烁） */
export async function ensureDslService() {
  if (healthChecked) return true
  if (healthPromise) return healthPromise
  healthPromise = (async () => {
    try {
      const r = await fetch(`${SERVICE_URL}/health`, { signal: AbortSignal.timeout(1500) })
      if (r.ok) { healthChecked = true; return true }
    } catch { /* 下面拉起 */ }
    try {
      const py = process.platform === 'win32' ? 'pythonw' : 'python3'
      const child = spawn(py, [PY_SCRIPT], {
        cwd: path.dirname(PY_SCRIPT),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: { ...process.env, GEOMETRY_DSL_PORT: String(SERVICE_PORT) },
      })
      child.unref()
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 250))
        try {
          const r = await fetch(`${SERVICE_URL}/health`, { signal: AbortSignal.timeout(800) })
          if (r.ok) { healthChecked = true; return true }
        } catch { /* retry */ }
      }
    } catch { /* 落到 false */ }
    return false
  })()
  return healthPromise
}

/** 调 Python 渲染单个 DSL；失败返回 {ok:false, reason}，绝不抛给调用方中断业务 */
export async function renderDsl(dsl, options = {}) {
  try {
    if (!(await ensureDslService())) return { ok: false, reason: '几何渲染服务不可用' }
    const resp = await fetch(`${SERVICE_URL}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dsl, style: options.style || 'textbook', validate: true }),
      signal: AbortSignal.timeout(45000),
    })
    const data = await resp.json()
    if (!data.ok) return { ok: false, reason: data.error || '渲染失败', validation: data.validation }
    return {
      ok: true,
      dataUrl: `data:image/png;base64,${data.png_base64}`,
      width: data.width,
      height: data.height,
      validation: data.validation,
    }
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * 把文本中的 [[DSL:...]] 全部替换为图片。
 * @param {string} text 含 DSL 块的解析/题干文本
 * @param {object} options
 *   mode: 'html'（默认，输出 <img>）| 'markdown'（输出 [[FIG:dsl_N]]，并回填 figures）
 *   fallbackImage: 原图 dataUrl/URL，渲染失败时使用
 *   style: 'textbook' | 'sketch'
 * @returns {Promise<{text:string, figures:Array, stats:{rendered:number, fallback:number, warned:number}}>}
 */
export async function replaceDslBlocks(text, options = {}) {
  const input = String(text || '')
  const mode = options.mode || 'html'
  const figures = []
  const stats = { rendered: 0, fallback: 0, warned: 0 }
  if (!DSL_BLOCK_RE.test(input)) {
    DSL_BLOCK_RE.lastIndex = 0
    return { text: input, figures, stats }
  }
  DSL_BLOCK_RE.lastIndex = 0

  let out = ''
  let cursor = 0
  let seq = 0
  let m
  while ((m = DSL_BLOCK_RE.exec(input))) {
    out += input.slice(cursor, m.index)
    cursor = m.index + m[0].length
    let dsl = null
    try { dsl = JSON.parse(m[1]) } catch { /* 无效 DSL 走降级 */ }
    const res = dsl ? await renderDsl(dsl, { style: options.style || 'textbook' }) : { ok: false, reason: 'DSL 不是合法 JSON' }
    if (res.ok) {
      stats.rendered++
      seq++
      if (mode === 'markdown') {
        const id = `dsl_${seq}`
        figures.push({ id, dataUrl: res.dataUrl, source: 'dsl', caption: '代码精绘几何图' })
        out += `[[FIG:${id}]]`
      } else {
        out += `<img src="${res.dataUrl}" alt="几何精绘图" class="question-figure" style="display:block;max-width:100%;height:auto;margin:8px 0" />`
      }
    } else if (options.fallbackImage) {
      stats.fallback++
      seq++
      const img = String(options.fallbackImage)
      const tag = /^(data:image\/|https?:\/\/|\/storage\/)/.test(img)
        ? `<img src="${img}" alt="原图裁切" class="question-figure" style="display:block;max-width:100%;height:auto;margin:8px 0" />`
        : WARNING_HTML
      if (mode === 'markdown') {
        const id = `dsl_${seq}`
        figures.push({ id, dataUrl: img.startsWith('data:image/') ? img : '', source: 'crop-fallback', caption: '原图裁切' })
        out += `[[FIG:${id}]]`
      } else out += tag
    } else {
      stats.warned++
      out += mode === 'markdown' ? WARNING_TEXT : WARNING_HTML
    }
    console.warn('[dslRenderer] 渲染结果', { ok: res.ok, reason: res.reason || '' })
  }
  out += input.slice(cursor)
  return { text: out, figures, stats }
}

/** 清掉残留 DSL 块（兜底，防止 [[DSL:...]] 以字面文本流向老师） */
export function stripDslBlocks(text) {
  return String(text || '').replace(DSL_BLOCK_RE, '')
}
