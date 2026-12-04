/**
 * 战役二：GGB 补图（复用 browser/page，单图目标 <2s）
 *
 * 用法：node ggb_backfill.mjs <input.json> <out.json> [concurrency]
 * 输入：[{ id, content, kind?: '3d'|'func' }]
 */
import fs from 'node:fs'
import path from 'node:path'
import puppeteer from 'puppeteer'
import { callDoubaoAI } from '../server/doubaoClient.js'

const INPUT = process.argv[2] || '/tmp/ggb_sample.json'
const OUT = process.argv[3] || '/tmp/ggb_sample_out.json'
const CONC = Number(process.argv[4] || 3)
const FIG_DIR = '/var/teacher-api/storage/exam-papers/figures'
const PUB_BASE = 'https://huqiyunshiai.online/storage/exam-papers/figures'

const EXEC = process.env.PUPPETEER_EXECUTABLE_PATH
  || '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell'

const SYSTEM = `你是 K12 数学图形脚本生成器。只输出 GeoGebra 命令行，每行一条，不要解释、不要 markdown 代码块。

【硬约束】
1. 立体几何输出三维坐标 A=(0,0,0)，**坐标必须是纯数值**（不要 sqrt、pi、分数表达式，用小数近似到 4 位）；
   系统会自动做斜二测投影（x + 0.3536y, 0.3536y + z）转成平面图。平面几何/函数图直接用二维坐标。
2. 只输出几何对象与视图命令，禁止输出 SetColor / SetLineThickness / SetPointStyle 等样式命令（系统统一设置）。
3. 不要输出坐标系轴、网格、文字说明（Annotate 除外且仅在必要时）。
4. 顶点标签用 A/B/C/D/P 等，不要带坐标。
5. 立体图必须让底面构成平行四边形、顶点明显高于底面。
   底面与截面一律用 **Segment 逐边绘制**，禁止使用 Polygon（Polygon 会产生填充底色，试卷上不允许）。
   **被遮挡的棱必须输出 DASH(A,B)（每行一条），这是硬性要求，不得省略、不得用 Segment 代替。**
   判断依据：从外部看不见的棱（如底面后侧棱、顶点被面遮挡的连线）。
6. 函数图输出 f(x)=... 形式，并给出合理的 x 范围（如 SetVisibleInView 或 ZoomIn）。

【示例：四棱锥】
A=(0,0,0)
B=(2,0,0)
C=(2,2,0)
D=(0,2,0)
P=(0,0,2.2)
Polygon(A,B,C,D)
Segment(P,A)
Segment(P,B)
Segment(P,C)
Segment(P,D)

【示例：函数】
f(x)=x^3-3x
ZoomIn(-3,-2,3,4)`

/** GGB 3D 的 xOy 坐标平面无法用 API 关闭，导出后把中性浅灰洗成纯白 */
async function cleanGgbPng(buf) {
  if (!buf) return buf
  try {
    const sharp = (await import('sharp')).default
    const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3]
      if (a < 10) { data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255; continue }
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b)
      // 中性灰且偏亮 → 坐标平面；线条(黑)与文字不受影响
      if (mx - mn < 14 && r >= 178 && r <= 240) {
        data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255
      }
    }
    return await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
      .png({ compressionLevel: 8 }).toBuffer()
  } catch {
    return buf
  }
}

/** 三维脚本 → 斜二测二维脚本（教辅标准画法，不是真透视） */
function projectToOblique(script) {
  const K = 0.3536
  return script.split('\n').map((line) => {
    const m = line.match(/^\s*([A-Za-z][A-Za-z0-9_]*)\s*=\s*\(([^()]+)\)\s*$/)
    if (!m) return line
    const nums = m[2].split(',').map((x) => Number(x.trim()))
    if (nums.length !== 3 || !nums.every((x) => Number.isFinite(x))) return line
    const [x, y, z] = nums
    const px = x + y * K
    const py = y * K + z
    return `${m[1]}=(${px.toFixed(4)},${py.toFixed(4)})`
  }).join('\n')
}

const PROMPT_USER = (stem) => `题目：\n${stem}\n\n只输出 GeoGebra 命令，不要任何解释。`

function stripHtml(html) {
  return String(html || '')
    .replace(/<img[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanScript(raw) {
  let s = String(raw || '')
  s = s.replace(/```[a-zA-Z]*/g, '').replace(/```/g, '')
  const lines = s.split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\/\//.test(l))
    // 禁样式命令（系统统一设置）
    .filter((l) => !/^Set(Color|LineThickness|PointStyle|PointSize|Filling|LineStyle)\s*\(/i.test(l))
  return lines.join('\n')
}

/** DASH(A,B) → Segment(A,HQ_DASH_n) + SetLineStyle 由执行层处理；这里先转成可执行形式 */
function expandDash(script) {
  let k = 0
  return script.split('\n').map((line) => {
    const m = line.match(/^DASH\s*\(\s*([A-Za-z0-9_]+)\s*,\s*([A-Za-z0-9_]+)\s*\)$/i)
    if (!m) return line
    k += 1
    return `dash${k}=Segment(${m[1]},${m[2]})`
  }).join('\n')
}

function applyDashStyles(api) {
  for (const nm of api.getAllObjectNames() || []) {
    if (/^dash\d+$/.test(nm)) {
      try { api.setLineStyle(nm, 1) } catch (e) { /* ignore */ }
      try { api.setLineThickness(nm, 3) } catch (e) { /* ignore */ }
      try { api.setColor(nm, 0, 0, 0) } catch (e) { /* ignore */ }
    }
  }
}

/** 复用型渲染器：一个 appName 一个常驻 page */
class GGBPool {
  constructor(browser) {
    this.browser = browser
    this.pages = new Map()
    this.busy = new Map()
  }

  async pageFor(appName) {
    if (this.pages.has(appName)) return this.pages.get(appName)
    const page = await this.browser.newPage()
    await page.setViewport({ width: 1000, height: 800 })
    await page.goto('https://huqiyunshiai.online/ggb_host.html', {
      waitUntil: 'domcontentloaded', timeout: 60000,
    })
    const ok = await page.evaluate(
      (opts) => window.createGGB(opts).then(() => true).catch((e) => String(e)),
      { appName, width: 900, height: 700, showAxes: false },
    )
    if (ok !== true) throw new Error(`GGB init failed: ${ok}`)
    this.pages.set(appName, page)
    return page
  }

  /** 串行化同一 page 的渲染，避免并发踩踏 */
  async withPage(appName, fn) {
    const prev = this.busy.get(appName) || Promise.resolve()
    let release
    const gate = new Promise((r) => { release = r })
    this.busy.set(appName, prev.then(() => gate))
    await prev
    try {
      const page = await this.pageFor(appName)
      return await fn(page)
    } finally {
      release()
    }
  }

  /**
   * 渲染并导出 PNG —— 必须是**一次加锁内的原子操作**。
   * 早期把 render 和 png 拆成两次 withPage，并发时 A 会导出 B 的画面（三张图字节数完全相同）。
   */
  async renderAndExport(appName, script, { axes = false, tight = false } = {}) {
    return this.withPage(appName, async (page) => {
      return page.evaluate(async ({ script, axes, tight, appName }) => {
        const lines = script.split('\n').filter(Boolean)
        try {
          // 暂停重绘 → 批量设置 → 恢复重绘，否则 3D 画面会滞后于设置
          try { api.setRepaintingActive(false) } catch (e) { /* ignore */ }
          api.newConstruction()
          await new Promise((r) => setTimeout(r, 150))
          for (const l of lines) {
            try { api.evalCommand(l) } catch (e) { /* 单条失败继续 */ }
          }
          // 统一试卷样式
          let n = 0
          const names = api.getAllObjectNames() || []
          for (const name of names) {
            let t = ''
            try { t = api.getObjectType(name) } catch (e) { continue }
            try {
              if (t === 'point') {
                try { api.setPointStyle(name, 0) } catch (e) { /* ignore */ }
                try { api.setPointSize(name, 1) } catch (e) { /* ignore */ }
                try { api.setColor(name, 0, 0, 0) } catch (e) { /* ignore */ }
              } else if (t === 'segment' || t === 'line' || t === 'ray') {
                try { api.setLineThickness(name, 3) } catch (e) { /* ignore */ }
                try { api.setColor(name, 0, 0, 0) } catch (e) { /* ignore */ }
                try { api.setLabelVisible(name, false) } catch (e) { /* ignore */ }
                if (/^dash\d+$/.test(name)) {
                  try { api.setLineStyle(name, 1) } catch (e) { /* ignore */ }
                }
              } else if (t === 'polygon') {
                // 只显示边、不填充（教辅图底面留白）
                try { api.setDisplayStyle(name, 1) } catch (e) { /* ignore */ }
                try { api.setFilling(name, 0) } catch (e) { /* ignore */ }
                try { api.setLabelVisible(name, false) } catch (e) { /* ignore */ }
                try { api.setLineThickness(name, 3) } catch (e) { /* ignore */ }
                try { api.setColor(name, 0, 0, 0) } catch (e) { /* ignore */ }
              } else if (t === 'conic' || t === 'function' || t === 'curve') {
                try { api.setLineThickness(name, 3) } catch (e) { /* ignore */ }
                try { api.setColor(name, 0, 0, 0) } catch (e) { /* ignore */ }
                // 函数对象默认会画出 "f" 标签，试卷上不能出现
                try { api.setLabelVisible(name, false) } catch (e) { /* ignore */ }
              } else if (t === 'text') {
                api.evalCommand(`SetColor(${name},0,0,0)`)
              }
            } catch (e) { /* ignore */ }
            n += 1
          }
          // 坐标轴：3D 必须传三个参数，否则 z 轴仍然显示
          try {
            if (axes) {
              api.setAxesVisible(true, true)
              api.setGridVisible(false)
              // x 固定 [-10,10]，y 按函数值自适应，避免曲线被截断
              try {
                const xs = []
                const ys = []
                const fnames = (api.getAllObjectNames() || []).filter((n) => api.getObjectType(n) === 'function')
                for (const fn of fnames) {
                  for (let x = -10; x <= 10.0001; x += 0.25) {
                    let v = NaN
                    try { v = api.getValue(`${fn}(${x.toFixed(2)})`) } catch (e) { v = NaN }
                    if (Number.isFinite(v) && Math.abs(v) < 1e4) { xs.push(x); ys.push(v) }
                  }
                }
                if (ys.length) {
                  let mn = Math.min(...ys); let mx = Math.max(...ys)
                  const span = Math.max(mx - mn, 1)
                  mn -= span * 0.15; mx += span * 0.15
                  api.setCoordSystem(-10, 10, mn, mx)
                } else {
                  api.setCoordSystem(-10, 10, -8, 8)
                }
              } catch (e) { /* ignore */ }
            } else if (appName === '3d') {
              // 3D 必须三参数
              api.setAxesVisible(false, false, false)
              api.setGridVisible(false)
            } else {
              // 2D 只接受两参数，传三个会被忽略（踩过）
              api.setAxesVisible(false, false)
              api.setGridVisible(false)
            }
          } catch (e) { /* ignore */ }
          // 3D 投影后按点包围盒收紧视图，避免图形缩在角落
          if (tight) {
            try {
              const pts = []
              for (const n of (api.getAllObjectNames() || [])) {
                if (api.getObjectType(n) === 'point') pts.push([api.getXcoord(n), api.getYcoord(n)])
              }
              if (pts.length) {
                const xs = pts.map((p) => p[0]); const ys = pts.map((p) => p[1])
                const pad = 0.55
                api.setCoordSystem(Math.min(...xs) - pad, Math.max(...xs) + pad,
                                   Math.min(...ys) - pad, Math.max(...ys) + pad)
              }
            } catch (e) { /* ignore */ }
          }
          api.setRepaintingActive(true)
          await new Promise((r) => setTimeout(r, 700))
          const png = api.getPNGBase64(2, false, 300)
          return { ok: true, objects: n, png }
        } catch (e) {
          return { ok: false, err: String(e).slice(0, 160), objects: 0 }
        }
      }, { script, axes, tight, appName })
    })
  }

  /** 与 renderAndExport 同一把锁：内部完成导出，不单独对外 */
  async pngLocked(appName) {
    return this.withPage(appName, async (page) => {
      const b64 = await page.evaluate(() => api.getPNGBase64(2, false, 300))
      return b64 ? Buffer.from(b64, 'base64') : null
    })
  }

  async png(appName) {
    return this.withPage(appName, async (page) => {
      const b64 = await page.evaluate(() => api.getPNGBase64(2, false, 300))
      return b64 ? Buffer.from(b64, 'base64') : null
    })
  }

  async close() {
    for (const p of this.pages.values()) { try { await p.close() } catch { /* ignore */ } }
  }
}

const browser = await puppeteer.launch({
  executablePath: EXEC,
  headless: 'shell',
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
         '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
})
const pool = new GGBPool(browser)
// 预热两个 app
await pool.pageFor('3d')
await pool.pageFor('classic')
console.log('POOL_READY')

const list = JSON.parse(fs.readFileSync(INPUT, 'utf8'))
const results = []
let cursor = 0
let done = 0
const t0 = Date.now()

async function one(q) {
  const stem = stripHtml(q.content).slice(0, 900)
  const appName = q.kind === 'func' ? 'classic' : '3d'
  try {
    const raw = await callDoubaoAI(SYSTEM, PROMPT_USER(stem), {
      label: 'GGB-Script', maxTokens: 900, temperature: 0.1, timeoutMs: 60000,
    })
    const script = cleanScript(raw)
    if (!script) return { id: q.id, ok: false, reason: 'AI 空脚本' }

    const t1 = Date.now()
    const is3d = q.kind !== 'func'
    const finalScript = is3d ? expandDash(projectToOblique(script)) : script
    const outcome = await pool.renderAndExport('classic', finalScript, { axes: !is3d, tight: is3d })
    if (!outcome.ok) return { id: q.id, ok: false, reason: `渲染失败: ${outcome.err}` }
    if (!outcome.objects) return { id: q.id, ok: false, reason: '未生成任何对象' }
    let buf = outcome.png ? Buffer.from(outcome.png, 'base64') : null
    if (!buf || buf.length < 3000) return { id: q.id, ok: false, reason: '图片为空' }
    if (appName === '3d') buf = await cleanGgbPng(buf)

    const file = path.join(FIG_DIR, `ggb_${q.id}.png`)
    fs.writeFileSync(file, buf)
    return {
      id: q.id, ok: true, app: appName, objects: outcome.objects,
      bytes: buf.length, url: `${PUB_BASE}/ggb_${q.id}.png`,
      renderMs: Date.now() - t1, script,
    }
  } catch (e) {
    console.error('[one] stack:', e?.stack || e)
    return { id: q.id, ok: false, reason: String(e?.message || e).slice(0, 160) }
  }
}

async function worker() {
  while (cursor < list.length) {
    const q = list[cursor++]
    const r = await one(q)
    results.push(r)
    done += 1
    console.log(`[${done}/${list.length}] ${r.ok ? 'OK' : 'FAIL'} ${r.id.slice(0, 8)} ${r.ok ? r.renderMs + 'ms' : r.reason}`)
  }
}

await Promise.all(Array.from({ length: Math.min(CONC, list.length) }, worker))
await pool.close()
await browser.close()

fs.writeFileSync(OUT, JSON.stringify(results, null, 2))
const okN = results.filter((r) => r.ok).length
const avg = results.filter((r) => r.ok).reduce((a, r) => a + (r.renderMs || 0), 0) / Math.max(1, okN)
console.log(`DONE ok=${okN} fail=${results.length - okN} avg_render=${Math.round(avg)}ms total=${Date.now() - t0}ms`)
