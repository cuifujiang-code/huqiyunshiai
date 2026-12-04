/**
 * 多模态几何约束引擎（GGB 3D 求解 + 2D 斜二测出图 + 视觉闭环）
 *
 * 核心思想：
 *   ① GGB 3D 只当"约束求解器"——AI 输出带几何约束的命令（Distance/tan/sin/Midpoint），
 *      由 GGB 精确算坐标，杜绝硬猜；
 *   ② 2D 斜二测引擎负责"出图"——无坐标轴、教材画法；
 *   ③ Vision 对比【原图 vs 生成图】，REJECT 回灌重试，3 次仍失败则标"需人工补图"。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import puppeteer from 'puppeteer'
import { renderTextbookFigure, closeGgb } from '../server/paperTools/ggbTextbookFigure.js'
import { callDoubaoAI, callDoubaoVisionMultiAI } from '../server/doubaoClient.js'
import { checkFigureMatchesQuestion } from '../server/paperTools/figureVisionQA.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
for (const f of ['.env', '.env.local']) {
  const p = path.join(root, f)
  if (!fs.existsSync(p)) continue
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*?)\s*$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
  }
}

/** 在 GGB 3D 里执行约束命令，读回点坐标 */
async function solveIn3D(commands, pointNames) {
  const browser = await puppeteer.launch({
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || '/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell',
    headless: 'shell',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  })
  try {
    const page = await browser.newPage()
    await page.goto('https://huqiyunshiai.online/ggb_host.html', { waitUntil: 'domcontentloaded' })
    const out = await page.evaluate(async ({ commands, pointNames }) => {
      await window.createGGB({ appName: '3d', width: 600, height: 600, showAxes: false })
      const fails = []
      for (const c of commands) {
        try { if (!api.evalCommand(c)) fails.push(c) } catch (e) { fails.push(c + ' :: ' + e.message) }
      }
      const pts = {}
      const missing = []
      for (const n of pointNames) {
        try {
          const x = Number(api.getXcoord(n)); const y = Number(api.getYcoord(n)); const z = Number(api.getZcoord(n))
          if ([x, y, z].every(Number.isFinite)) pts[n] = [x, y, z]
          else missing.push(n)
        } catch (e) { missing.push(n) }
      }
      return { fails, pts, missing }
    }, { commands, pointNames })
    return out
  } finally {
    await browser.close()
  }
}

const GEN = `你是几何约束专家。根据【题干】和【原图】，写出 GGB 3D 命令序列来构造这个几何体。

★ 铁律：禁止硬编码坐标！必须用几何约束让 GGB 自己算。
可用写法（示例）：
  A=(0,0,0)
  AB=2
  B=(AB,0,0)
  C=(AB, AB*tan(pi/6), 0)          // ∠ABC=90° 且 ∠BAC=30°
  M=Midpoint(A,C)
  AC=Distance(A,C)
  A1=(x(M), y(M), AC*sin(pi/3))    // A1A=A1C=AC 且 平面A1ACC1⊥底面
  B1=B+(A1-A)
  C1=C+(A1-A)
  E=Midpoint(A,C)
  F=Midpoint(A1,B1)

常用函数：Distance(A,B)、Midpoint(A,B)、sqrt()、tan()、sin()、cos()、pi、x()、y()、z()、+/-/*//、Intersect()

输出 JSON：
{
  "commands": ["A=(0,0,0)", "AB=2", "..."],
  "pointNames": ["A","B","C","A1","B1","C1","E","F"],
  "segments": [["A","B"],["B","C"],["A1","B1"],["B1","C1"],["C1","A1"],["A","A1"],["B","B1"],["C","C1"]],
  "dashed": [["A","C"],["C","C1"]],
  "extraSegments": [["E","F"]],
  "reasoning": "一句话说明构造依据"
}

要点：
1. 命令顺序必须保证依赖先定义（先 A/B/C，再 M/AC，最后 A1/B1/C1）；
2. segments 是可见棱，dashed 是被遮挡棱（从斜二测视角：x 向右、y 向右上、z 向上，y 大的在后面）；
3. extraSegments 是题中辅助线（如 EF）；
4. 所有点必须在 pointNames 里，否则读不到坐标。

★ 投影公式（决定顶点在图中显示的位置，务必据此安排坐标）：
    screen_x = x + 0.438 * y        （越大越靠右）
    screen_y = 0.438 * y + z        （越大越靠上）
   例：若原图中 A₁ 在左上、C₁ 在右上、B₁ 最高，则需满足
       screen_x(A₁) < screen_x(C₁) 且 screen_y(A₁) ≈ screen_y(C₁)、screen_y(B₁) 最大。
   安排底面朝向时，让题目强调的那个面（垂直面/主视面）的 y 尽量小（朝向观察者），
   这样它在图中显示为正面，与原图一致。`

const COMPARE = `你是几何教研员，负责比对两幅图是否"同一个几何体"。

只输出 JSON：
{"same":true/false,"score":0-100,"issues":["差异1","差异2"],"advice":"如何修正"}

检查：
1. 几何体类型是否相同（三棱柱不能画成四棱柱）
2. 点的相对位置是否正确（哪个顶点在左上/右下、谁在前谁在后）
3. 虚实线是否对应（被遮挡的棱是否是虚线）
4. 长宽比例是否接近
5. 标注字母是否一致`

function extractJson(text) {
  const s = String(text || '')
  const i = s.indexOf('{')
  if (i < 0) return null
  let d = 0, inStr = false, esc = false
  for (let k = i; k < s.length; k++) {
    const c = s[k]
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue }
    if (c === '"') inStr = true
    else if (c === '{') d++
    else if (c === '}') {
      d--
      if (d === 0) {
        const raw = s.slice(i, k + 1)
        try { return JSON.parse(raw) } catch { return JSON.parse(repair(raw)) }
      }
    }
  }
  return null
}
function repair(s) {
  let o = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch !== '\\') { o += ch; continue }
    const n = s[i + 1]
    if (n === undefined) { o += '\\\\'; continue }
    if ('\\"/bfnrt'.includes(n)) { o += ch + n; i++; continue }
    if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) { o += s.slice(i, i + 6); i += 5; continue }
    o += '\\\\'
  }
  return o
}

/**
 * @param {{stem:string, originalImage?:string}} input  originalImage 为原图 base64（可选）
 */
export async function redrawByConstraint({ stem, originalImage = null, maxRetry = 3 }) {
  let feedback = ''
  const history = []
  for (let attempt = 1; attempt <= maxRetry; attempt++) {
    const user = `【题干】\n${stem.slice(0, 900)}\n${feedback ? `\n【上一轮视觉对比失败，必须修正】\n${feedback}\n` : ''}\n请输出 GGB 约束命令 JSON。`
    const raw = await callDoubaoAI(GEN, user, { temperature: attempt === 1 ? 0.25 : 0.12 })
    const spec = extractJson(typeof raw === 'string' ? raw : (raw?.text || raw?.content || ''))
    if (!spec?.commands?.length) { feedback = '上次输出缺少 commands 数组'; history.push({ attempt, error: 'no commands' }); continue }

    const solved = await solveIn3D(spec.commands, spec.pointNames || [])
    if (solved.fails.length || solved.missing.length) {
      feedback = `GGB 执行失败：${solved.fails.join(' | ')}；未读到坐标的点：${solved.missing.join(',')}。请修正命令。`
      history.push({ attempt, error: 'ggb', fails: solved.fails, missing: solved.missing })
      console.log(`  第${attempt}轮 GGB 失败 ${solved.fails.length} 条 / 缺点 ${solved.missing.length}`)
      continue
    }

    let png = null
    try {
      const fig = await renderTextbookFigure({
        mode: 'solid',
        points: solved.pts,
        segments: spec.segments || [],
        dashed: spec.dashed || [],
        captions: Object.fromEntries((spec.pointNames || []).map((n) => [n, n])),
      })
      png = fig.png
    } catch (e) {
      feedback = `2D 渲染失败：${e.message}`
      history.push({ attempt, error: 'render' })
      continue
    }

    // 视觉对比（有原图就对比原图；否则退回"题干 vs 图"）
    let verdict = { same: true, score: 85, issues: [] }
    if (originalImage) {
      const raw2 = await callDoubaoVisionMultiAI(
        COMPARE,
        `【图1＝原图】【图2＝生成图】请比对这两幅图是否为同一个几何体。题干：${stem.slice(0, 400)}`,
        [
          { base64: originalImage, mimeType: 'image/png', label: '原图' },
          { base64: png.toString('base64'), mimeType: 'image/png', label: '生成图' },
        ],
        { temperature: 0.1 },
      )
      verdict = extractJson(typeof raw2 === 'string' ? raw2 : (raw2?.text || raw2?.content || '')) || { same: false, score: 0, issues: ['对比不可解析'] }
    } else {
      const v = await checkFigureMatchesQuestion({ stem, imageBase64: png.toString('base64') })
      verdict = { same: v.verdict === 'PASS', score: v.verdict === 'PASS' ? 80 : 40, issues: [v.reason] }
    }

    console.log(`  第${attempt}轮 视觉对比 same=${verdict.same} score=${verdict.score} ${JSON.stringify(verdict.issues || []).slice(0, 100)}`)
    history.push({ attempt, score: verdict.score, same: verdict.same, issues: verdict.issues, spec, pts: solved.pts })

    if (verdict.same || Number(verdict.score) >= 80) {
      return { ok: true, png, spec, pts: solved.pts, verdict, attempt, history }
    }
    feedback = `对比得分 ${verdict.score}。问题：\n- ${(verdict.issues || []).join('\n- ')}\n修正建议：${verdict.advice || ''}`
  }
  return { ok: false, png: null, verdict: { same: false, score: 0, issues: ['三次重试仍不一致，需人工补图'] }, history }
}

// CLI
if (process.argv[1] && process.argv[1].endsWith('geometry_constraint_engine.mjs')) {
  const stem = process.argv.find((a) => a.startsWith('--stem='))?.slice(7)
    || '如图，已知三棱柱 $ABC-A_{1}B_{1}C_{1}$，平面 $A_{1}AC_{1}C \\perp$ 平面 $ABC$，$\\angle ABC=90^\\circ$，$\\angle BAC=30^\\circ$，$A_{1}A=A_{1}C=AC$，$E,F$ 分别是 $AC,A_{1}B_{1}$ 的中点。'
  const origPath = process.argv.find((a) => a.startsWith('--orig='))?.slice(7)
  const orig = origPath && fs.existsSync(origPath) ? fs.readFileSync(origPath).toString('base64') : null
  console.log('开始约束反推...')
  const r = await redrawByConstraint({ stem, originalImage: orig })
  if (r.ok) {
    fs.writeFileSync('/tmp/jy/constraint_out.png', r.png)
    console.log('成功，输出 /tmp/jy/constraint_out.png', r.png.length, 'bytes')
  } else {
    console.log('失败：需人工补图')
  }
  await closeGgb()
}
