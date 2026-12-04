/**
 * tightVisual.js —— Tight Visual 1:1 紧复刻（引擎 B · 生产版 v5）
 * ==========================================================
 * 定位：当「模板结构重绘（引擎 A）」表达不了原卷图形（翻折、梯形底、任意标注、
 *      课外组合体……）时，用原卷裁切图做**真值**，确定性复刻出一张印刷级矢量图。
 *
 * 定稿原则（本轮重构）：
 *   · AI 只认字母位置与少量辅助连线；**拓扑最终由 CV 墨迹采样裁决**——
 *     顶点对之间的 inkRatio / 断口数决定「实线 / 虚线 / 没有这条线」，AI 幻觉直接被物证否掉；
 *   · 渲染后做**两次校准**（D-002）：
 *       A. 确定性比对：无标签渲染 vs 原图几何区域 → F1 / SSIM / 宽高比 / 顶点级偏差；
 *       B. 多模态终审：带标签渲染 vs 原卷裁切图，**只记录进 quality，不参与放行**；
 *     放行只认 A（确定性比对唯一放行）；不通过 → REJECT（调用方留白，绝不放行）。
 *
 * 入口：export async function tightVisualRedraw({ stem, caption, imageBase64, mimeType, signal })
 */
import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { callDoubaoVisionAI, callDoubaoVisionMultiAI, isDoubaoConfigured } from '../doubaoClient.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PY_SCRIPT = path.join(__dirname, 'tight_visual_cv.py')
const PY_BIN = process.env.PV_PYTHON || process.env.CV_PYTHON || 'python3'

const CV_TIMEOUT_MS = Number(process.env.TIGHT_VISUAL_CV_TIMEOUT_MS || 60000)
const MIN_LABELS = 3
const MIN_EDGES = 2
// 顶点对墨迹判据（实测校准：印刷实线 ink≈1.0/断口 0；虚线 ink 0.1~0.4/断口 3+）
const SOLID_INK_MIN = 0.78
const SOLID_GAPS_MAX = 1
const DASHED_INK_MIN = 0.08
const DASHED_GAPS_MIN = 3
// 最终裁判门槛（1:1 · A1 收紧：SSIM 0.80→0.85、chamfer 2.5→2.0）
const SCORE_F1_MIN = 0.75
const SCORE_SSIM_MIN = 0.85
const SCORE_CHAMFER_MAX = 2.0
const SCORE_ASPECT_MAX = 0.06
const SCORE_RECALL_MIN = 0.75   // 召回下限：防止「少画一条边但精度高」蒙混过关（2026-12-04）
const THICKNESS = Number(process.env.TIGHT_VISUAL_THICKNESS) || 4

function stripDataUrl(s) {
  const str = String(s || '')
  const i = str.indexOf(',')
  return str.startsWith('data:') && i > 0 ? str.slice(i + 1) : str
}

function runCv(payload, timeoutMs = CV_TIMEOUT_MS, pyBin = PY_BIN, pyScript = PY_SCRIPT) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      pyBin,
      [pyScript],
      { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          reject(new Error(`CV 引擎失败：${`${stderr || ''}`.slice(0, 260)} ${String(err.message || '').slice(0, 140)}`.trim()))
          return
        }
        try {
          resolve(JSON.parse(String(stdout || '').trim()))
        } catch {
          reject(new Error(`CV 输出非 JSON：${String(stdout || '').slice(0, 160)}`))
        }
      },
    )
    // ★ P0（2026-12-04）：CV 子进程崩溃时 stdin 会 EPIPE；没有 error 监听会冒泡成
    //   未捕获异常直接拖垮 Node 进程（整卷/整站重启）。与 structuredPaper.js:107/111 保持一致：
    //   - child.on('error') 兜底启动失败；- stdin.on('error') 兜底写已死管道；回调统一收口。
    child.on('error', (e) => {
      reject(new Error(`CV 引擎进程异常：${String(e?.message || e).slice(0, 160)}`))
    })
    if (child.stdin) child.stdin.on('error', () => { /* 由 execFile 回调统一收口，绝不让 EPIPE 冒泡 */ })
    try {
      child.stdin.write(JSON.stringify(payload))
      child.stdin.end()
    } catch (e) {
      reject(new Error(`CV 引擎写入失败：${e?.message || e}`))
    }
  })
}

/** 测试钩子：允许注入会立即崩溃的进程，验证「python 崩溃不拖垮 Node」。 */
export function _runCvForTest(payload, timeoutMs = CV_TIMEOUT_MS, pyBin = PY_BIN, pyScript = PY_SCRIPT) {
  return runCv(payload, timeoutMs, pyBin, pyScript)
}

function extractJson(raw) {
  const s = String(raw || '').replace(/```[a-zA-Z]*/g, '').trim()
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

/** A₁ / A_1 / A 1 → A1 */
function normalizeLabel(raw) {
  return String(raw || '')
    .replace(/[\u2080-\u2089]/g, (d) => String(d.charCodeAt(0) - 0x2080))
    .replace(/\s+/g, '')
    .replace(/_/g, '')
    .replace(/[^A-Za-z0-9'′]/g, '')
    .replace(/′/g, "'")
    .slice(0, 6)
}

function toGgbName(label, used = new Set()) {
  let base = normalizeLabel(label).replace(/[^A-Za-z0-9]/g, '')
  if (!base) return ''
  if (!/^[A-Za-z]/.test(base)) base = `P${base}`
  let name = base
  let k = 2
  while (used.has(name)) name = `${base}${k++}`
  used.add(name)
  return name
}

function captionFor(label) {
  const norm = String(label || '').trim()
  const idx = norm.match(/[\u2080-\u2089]/g)
  const base = norm.match(/^([A-Za-z]+)/)
  if (idx && base) return `${base[1]}_${idx.map((d) => String(d.charCodeAt(0) - 0x2080)).join('')}`
  const under = norm.match(/^([A-Za-z]+)_?(\d+)$/)
  if (under) return `${under[1]}_${under[2]}`
  return norm
}

const BIND_SYSTEM = `你是高中数学图形的「结构语义标注员」。用户会给你一张从试卷上裁下来的几何图形（可能带学生手写痕迹），图上用蓝色圆圈+编号标注了若干**候选顶点**。

铁律：
1. 你只负责「认字母、认线」，绝不计算/输出精确几何坐标。
2. 字母标注分两种：
   · 字母紧贴某个蓝色编号点（即图形顶点）→ 直接填那个编号（整数）；
   · 字母标在边的中间/内部（辅助点，如中点 E、交点 F）→ 填该字母的**相对坐标** [x,y]（0~1，左上角原点，x 向右、y 向下，±3% 即可，系统会自动吸附到线上）。
3. 忽略学生手写涂改、铅笔辅助线、圈注、箭头；只认印刷体的线条和字母。
4. 不臆造图中没有的顶点或连线；看不清的边不要编造。
5. 只输出一个 JSON 对象，不要 markdown、不要解释。

输出格式：
{"labels":{"A":3,"B":5,"C":7,"E":[0.35,0.76],"F":[0.52,0.13]},
 "solid_edges":[["A","B"],["B","C"]],
 "dashed_edges":[["A","C"]],
 "note":"一句话"}
- labels：图中印刷字母 → 蓝色编号(整数) 或 相对坐标([x,y])。带下标的写成 A1、B1。
- solid_edges / dashed_edges：用字母表示印刷图形本体的连线（辅助线也列）；被遮挡的棱/辅助线用虚线。
- 同一条边不得同时出现在两个数组里。`

const JUDGE_SYSTEM = `你是印前质检员，负责「原卷图形 vs 复刻图」的终审。用户给你两张图：第一张=原卷裁切图（可能带学生手写痕迹），第二张=系统复刻图。

判断复刻图是否精准复刻了原卷的**印刷图形本体**：
1. 顶点位置与整体形状是否一致（允许手写被去除，但印刷图形的几何不能变）；
2. 连线是否一致（不能多线、少线、错连）；
3. 实线与虚线是否一致；
4. 字母标注是否齐全、是否标在正确位置。
只要上述任一项有明显不一致 → REJECT。

只输出 JSON：{"verdict":"PASS"或"REJECT","reason":"不超过30字","score":0-100}`

async function bindSemantics({ overlay, vertexCount, stem, signal }) {
  if (!vertexCount) throw new Error('CV 未发现候选顶点')
  const user = [
    `【题干（仅供识别图形类型，不要求判断几何）】\n${String(stem || '').slice(-500)}`,
    `图中蓝色编号候选顶点共 ${vertexCount} 个（编号 0..${vertexCount - 1}）；辅助点请用相对坐标。`,
    '请输出结构 JSON。',
  ].join('\n')
  const raw = await callDoubaoVisionAI(BIND_SYSTEM, user, stripDataUrl(overlay), 'image/png', {
    temperature: 0.05, maxTokens: 1600, label: 'TightVisual-Bind', signal,
  })
  const j = extractJson(raw)
  if (!j) throw new Error('AI 结构绑定响应无法解析')
  return j
}

function round2(v) { return Math.round(Number(v) * 100) / 100 }

/**
 * 主入口
 */
export async function tightVisualRedraw({ stem = '', caption = '', imageBase64 = '', mimeType = 'image/png', signal } = {}) {
  if (!imageBase64) throw new Error('缺少原卷裁切图')
  if (!isDoubaoConfigured()) throw new Error('视觉模型未配置，无法做语义绑定/终审')

  // ① 确定性 CV：交点聚类出候选顶点 + 编号叠加图（给 AI 指认用）
  const cv = await runCv({ mode: 'analyze', image: stripDataUrl(imageBase64), maxSide: 1600 })
  if (!cv?.ok) throw new Error(`CV 分析失败：${cv?.error || '未知'}`)
  const verts = Array.isArray(cv.vertices) ? cv.vertices : []
  const segs = Array.isArray(cv.segments) ? cv.segments : []
  if (verts.length < 3) throw new Error(`CV 只发现 ${verts.length} 个顶点，无法复刻`)
  const imgW = Number(cv.width) || 900
  const imgH = Number(cv.height) || 900
  const maxSide = Math.max(imgW, imgH)

  // ② AI 只做语义绑定：字母位置 + 辅助线候选
  const bind = await bindSemantics({ overlay: cv.overlay, vertexCount: verts.length, stem, signal })
  const rawLabels = bind?.labels && typeof bind.labels === 'object' ? bind.labels : {}

  const snapTol = 0.035 * maxSide
  const segsWithEnds = segs.filter((s) => s && s.a != null && s.b != null && s.a !== s.b)
  function nearestVertex(px, py) {
    let best = null
    let bestD = snapTol
    for (const v of verts) {
      const d = Math.hypot(v.x - px, v.y - py)
      if (d < bestD) { best = v; bestD = d }
    }
    return best
  }
  function nearestOnSegment(px, py) {
    let best = null
    let bestD = 0.085 * maxSide
    for (const s of segsWithEnds) {
      const dx = s.x2 - s.x1, dy = s.y2 - s.y1
      const L2 = dx * dx + dy * dy || 1e-9
      let t = ((px - s.x1) * dx + (py - s.y1) * dy) / L2
      t = Math.max(0.04, Math.min(0.96, t))
      const x = s.x1 + dx * t, y = s.y1 + dy * t
      const d = Math.hypot(x - px, y - py)
      if (d < bestD) { best = { x, y }; bestD = d }
    }
    return best
  }

  const labels = {}
  for (const [rawName, rawPos] of Object.entries(rawLabels)) {
    const name = normalizeLabel(rawName)
    if (!name || labels[name]) continue
    let px = Number.NaN, py = Number.NaN
    if (Array.isArray(rawPos) && rawPos.length >= 2) {
      px = Number(rawPos[0]) * imgW
      py = Number(rawPos[1]) * imgH
    } else if (rawPos && typeof rawPos === 'object' && Array.isArray(rawPos.xy)) {
      px = Number(rawPos.xy[0]) * imgW
      py = Number(rawPos.xy[1]) * imgH
    } else if (Number.isInteger(Number(rawPos)) && verts[Number(rawPos)]) {
      px = verts[Number(rawPos)].x
      py = verts[Number(rawPos)].y
    }
    if (!Number.isFinite(px) || !Number.isFinite(py)) continue
    const v = nearestVertex(px, py)
    if (v) { labels[name] = { x: v.x, y: v.y, snapped: 'vertex' }; continue }
    const onSeg = nearestOnSegment(px, py)
    if (onSeg) { labels[name] = { x: onSeg.x, y: onSeg.y, snapped: 'segment' }; continue }
    labels[name] = { x: px, y: py, snapped: 'raw' }
  }
  const labelNames = Object.keys(labels)
  if (labelNames.length < MIN_LABELS) throw new Error(`AI 只完成 ${labelNames.length} 个字母定位，不足以复刻`)

  // ②.5 CV 线段证据 → 字母对（AI 漏线时补全拓扑；不是所有顶点对，只认 CV 真的看到的线）
  const ekeyEarly = (a, b) => [a, b].sort().join('|')
  const vertexIdToLabel = new Map()
  for (const n of labelNames) {
    if (labels[n].snapped !== 'vertex') continue
    let bestId = null
    let bestD = 2.5
    for (const v of verts) {
      const d = Math.hypot(v.x - labels[n].x, v.y - labels[n].y)
      if (d < bestD) { bestD = d; bestId = v.id }
    }
    if (bestId != null) vertexIdToLabel.set(bestId, n)
  }
  const cvBacked = new Map()   // edgeKey → { ink, dashedHint, len }
  for (const sg of segsWithEnds) {
    const a = vertexIdToLabel.get(sg.a)
    const b = vertexIdToLabel.get(sg.b)
    if (!a || !b || a === b) continue
    const k = ekeyEarly(a, b)
    const ink = Number(sg.ink) || 0
    const prev = cvBacked.get(k)
    if (!prev || ink > prev.ink) {
      cvBacked.set(k, { ink, dashedHint: Boolean(sg.dashedHint), len: Number(sg.len) || 0 })
    }
  }

  // ③ 候选连线 = 所有「顶点对」+ AI 声明的边（去重）
  const edgeKey = (a, b) => [a, b].sort().join('|')
  const vertexNames = labelNames.filter((n) => labels[n].snapped === 'vertex')
  const seen = new Set()
  const candidates = []
  const addPair = (a, b) => {
    if (!a || !b || a === b || !labels[a] || !labels[b]) return
    const k = edgeKey(a, b)
    if (seen.has(k)) return
    seen.add(k)
    candidates.push([a, b])
  }
  for (let i = 0; i < vertexNames.length; i++) {
    for (let j = i + 1; j < vertexNames.length; j++) addPair(vertexNames[i], vertexNames[j])
  }
  const aiSolidKeys = new Set()
  const aiDashedKeys = new Set()
  const collect = (arr, target) => {
    for (const pair of Array.isArray(arr) ? arr : []) {
      if (!Array.isArray(pair) || pair.length < 2) continue
      const a = normalizeLabel(pair[0])
      const b = normalizeLabel(pair[1])
      if (!a || !b || a === b || !labels[a] || !labels[b]) continue
      addPair(a, b)
      target.add(edgeKey(a, b))
    }
  }
  collect(bind.solid_edges, aiSolidKeys)
  collect(bind.dashed_edges, aiDashedKeys)
  if (candidates.length < MIN_EDGES) throw new Error('候选连线不足，无法复刻')

  // ④ 墨迹采样：候选边统一采一次（后续两种拓扑假设共用，不重复付费）
  const vf = await runCv({
    mode: 'verify', image: stripDataUrl(imageBase64),
    edges: candidates.map(([a, b]) => ({ x1: labels[a].x, y1: labels[a].y, x2: labels[b].x, y2: labels[b].y })),
  })
  const samples = Array.isArray(vf?.edges) ? vf.edges : []
  const { renderTextbookFigure } = await import('./ggbTextbookFigure.js')

  /** 拓扑假设 A：AI 认线为主 + 墨迹否决（拍图/清洗断口场景）
   *  拓扑假设 B：纯墨迹裁决（AI 认线有误/漏线时的兜底）
   *  两个假设各自渲染 + 确定性评分，取更优者；任一假设过门禁即 PASS。
   *  这样既不会因一次 AI 抖动而误杀，也绝不降低门禁。 */
  function classify(useAI) {
    const solidSet = new Set()
    const dashedSet = new Set()
    const edgeEvidence = {}
    const dropped = []
    candidates.forEach(([a, b], i) => {
      const s = samples[i] || { inkRatio: 0, gaps: 0, longestRun: 0, len: 0 }
      const ink = Number(s.inkRatio) || 0
      const gaps = Number(s.gaps) || 0
      const len = Number(s.len) || 1
      const runRatio = (Number(s.longestRun) || 0) / len
      const k = edgeKey(a, b)
      edgeEvidence[k] = { ink: round2(ink), gaps, runRatio: round2(runRatio) }
      const rInk = Number(s.refinedInk)
      const rGaps = Number(s.refinedGaps)
      // ★ 中段墨迹覆盖率：端点区的字母/线头不算数，防止「只靠两端碰到墨迹」的幻觉虚线通过
      const interior = Number(s.interiorInk)
      const interiorOk = !Number.isFinite(interior) ? true : interior >= 0.10
      const isAuxPair = labels[a].snapped !== 'vertex' || labels[b].snapped !== 'vertex'
      let kind = null
      if (isAuxPair) {
        if (ink >= DASHED_INK_MIN && (aiSolidKeys.has(k) || aiDashedKeys.has(k))) {
          if (aiDashedKeys.has(k) || gaps >= 2) kind = interiorOk ? 'dashed' : null
          else kind = 'solid'
        }
      } else if (cvBacked.has(k) && cvBacked.get(k).ink >= 0.5) {
        // ★ CV 亲眼看到的线：优先采信（AI 漏线/误标的兜底；两端都绑定了字母才会进来）
        const cvb = cvBacked.get(k)
        kind = (cvb.dashedHint || gaps >= 4) ? (interiorOk ? 'dashed' : null) : 'solid'
      } else if (useAI) {
        const aiS = aiSolidKeys.has(k) && !aiDashedKeys.has(k)
        const aiD = aiDashedKeys.has(k)
        if (aiS && (ink >= 0.25 || (Number.isFinite(rInk) && rInk >= 0.5))) kind = 'solid'
        else if (aiD && ink >= 0.05 && interiorOk) kind = 'dashed'
        else if (ink >= 0.95 && gaps <= 0) kind = 'solid'
        else if (ink >= 0.90 && runRatio >= 0.8) kind = 'solid'
        else if (gaps >= DASHED_GAPS_MIN && ink >= DASHED_INK_MIN && runRatio <= 0.5 && interiorOk) kind = 'dashed'
      } else {
        if (ink >= SOLID_INK_MIN && gaps <= SOLID_GAPS_MAX) kind = 'solid'
        else if (gaps >= DASHED_GAPS_MIN && ink >= DASHED_INK_MIN && runRatio <= 0.5 && interiorOk) kind = 'dashed'
        else if (aiDashedKeys.has(k) && ink >= 0.10 && gaps >= 2 && interiorOk) kind = 'dashed'
      }
      if (kind === 'solid') solidSet.add(k)
      else if (kind === 'dashed') {
        if (Number.isFinite(rInk) && rInk >= 0.88 && Number.isFinite(rGaps) && rGaps <= 1) {
          solidSet.add(k)
          edgeEvidence[k] = { ...edgeEvidence[k], rescued: true, refinedInk: round2(rInk) }
        } else {
          dashedSet.add(k)
        }
      } else if (ink >= 0.2) dropped.push({ edge: [a, b], ink, gaps })
    })
    return { solidSet, dashedSet, edgeEvidence, dropped }
  }

  function passScoreOf(score, lab, validNames) {
    const unsnapped = validNames.filter((n) => lab[n].snapped === 'raw')
    return Boolean(score?.ok
      && Number(score.f1) >= SCORE_F1_MIN
      && Number(score.ssim) >= SCORE_SSIM_MIN
      && Number(score.chamferPx) <= SCORE_CHAMFER_MAX
      && Number(score.aspectDelta) <= SCORE_ASPECT_MAX
      && Number(score.recall) >= SCORE_RECALL_MIN
      && unsnapped.length === 0)
  }

  async function buildCandidate(cls) {
    const { solidSet, dashedSet, edgeEvidence, dropped } = cls
    if (solidSet.size + dashedSet.size < MIN_EDGES) throw new Error('连线不足 2 条，拒绝复刻')
    const lab = {}
    for (const n of labelNames) lab[n] = { ...labels[n] }

    // 辅助点吸附（E/F 投到已判定顶点连线）
    const linePairs = [...solidSet, ...dashedSet].map((k) => k.split('|'))
      .filter(([a, b]) => lab[a]?.snapped === 'vertex' && lab[b]?.snapped === 'vertex')
    for (const n of labelNames) {
      if (lab[n].snapped === 'vertex') continue
      let best = null
      let bestD = 0.08 * maxSide
      for (const [a, b] of linePairs) {
        const A = lab[a], B = lab[b]
        const dx = B.x - A.x, dy = B.y - A.y
        const L2 = dx * dx + dy * dy || 1e-9
        let t = ((lab[n].x - A.x) * dx + (lab[n].y - A.y) * dy) / L2
        t = Math.max(0.05, Math.min(0.95, t))
        const x = A.x + dx * t, y = A.y + dy * t
        const d = Math.hypot(x - lab[n].x, y - lab[n].y)
        if (d < bestD) { best = { x, y }; bestD = d }
      }
      if (best) { lab[n].x = best.x; lab[n].y = best.y; lab[n].snapped = 'line' }
    }

    // 顶点级 chamfer 拟合（仅当代价明显下降才采纳，单点位移 >16px 拒绝）
    let fitNote = ''
    try {
      const fitEdges = [...solidSet, ...dashedSet].map((k) => k.split('|'))
      if (fitEdges.length >= MIN_EDGES) {
        const fitLabels = Object.fromEntries(labelNames.map((n) => [n, { x: lab[n].x, y: lab[n].y }]))
        const fit = await runCv({ mode: 'fit', image: stripDataUrl(imageBase64), labels: fitLabels, edges: fitEdges })
        if (fit?.ok && Number(fit.costRefined) < Number(fit.costInit) * 0.97) {
          let moved = 0
          for (const n of labelNames) {
            const p = fit.labels?.[n]
            if (!p || !Number.isFinite(Number(p.x)) || !Number.isFinite(Number(p.y))) continue
            const d = Math.hypot(p.x - lab[n].x, p.y - lab[n].y)
            if (d <= 16) { lab[n].x = Number(p.x); lab[n].y = Number(p.y); moved += 1 }
          }
          if (moved) fitNote = `顶点拟合 ${moved} 个（cost ${fit.costInit}→${fit.costRefined}）`
        }
      }
    } catch { /* 拟合失败不影响该假设 */ }

    // 坐标 → GGB
    const usedNames = new Set()
    const names = {}
    for (const n of labelNames) names[n] = toGgbName(n, usedNames)
    const validNames = labelNames.filter((n) => names[n])
    if (validNames.length < MIN_LABELS) throw new Error('有效字母名不足，无法渲染')
    const points = {}
    for (const n of validNames) points[names[n]] = [round2(lab[n].x), round2(-lab[n].y)]
    const rename = (k) => [names[k[0]], names[k[1]]].filter(Boolean)
    const solidG = [...solidSet].map((k) => rename(k.split('|'))).filter((p) => p.length === 2 && p[0] !== p[1])
    const dashedG = [...dashedSet].map((k) => rename(k.split('|'))).filter((p) => p.length === 2 && p[0] !== p[1])
    if (solidG.length + dashedG.length < MIN_EDGES) throw new Error('有效连线不足，无法渲染')

    const cx = validNames.reduce((s, n) => s + points[names[n]][0], 0) / validNames.length
    const cy = validNames.reduce((s, n) => s + points[names[n]][1], 0) / validNames.length
    const labelPlacement = {}
    const captions = {}
    for (const n of validNames) {
      const gname = names[n]
      const [x, y] = points[gname]
      const dx = x - cx, dy = y - cy
      const len = Math.hypot(dx, dy) || 1
      const off = Math.max(22, Math.round(maxSide * 0.034))
      labelPlacement[gname] = [round2((dx / len) * off), round2((dy / len) * off)]
      captions[gname] = captionFor(n)
    }

    const rendered = await renderTextbookFigure({
      mode: 'plane', points, segments: solidG, dashed: dashedG,
      captions, labelPlacement, thickness: THICKNESS, pointSize: 1,
    })
    if (!rendered?.png?.length) throw new Error('复刻渲染返回空图')
    const dataUrl = `data:image/png;base64,${rendered.png.toString('base64')}`
    const renderedBare = await renderTextbookFigure({
      mode: 'plane', points, segments: solidG, dashed: dashedG,
      thickness: THICKNESS, pointSize: 1, hideLabels: validNames.map((n) => names[n]),
    })
    const bareUrl = `data:image/png;base64,${renderedBare.png.toString('base64')}`
    const xs = validNames.map((n) => lab[n].x)
    const ys = validNames.map((n) => lab[n].y)
    const refBox = [Math.floor(Math.min(...xs)), Math.floor(Math.min(...ys)), Math.ceil(Math.max(...xs)), Math.ceil(Math.max(...ys))]
    let score = null
    try {
      const sc = await runCv({ mode: 'score', reference: stripDataUrl(imageBase64), rendered: stripDataUrl(bareUrl), refBox })
      if (sc?.ok) score = sc
    } catch (e) {
      score = { ok: false, error: String(e?.message || e).slice(0, 160) }
    }
    const passScore = passScoreOf(score, lab, validNames)
    const value = Number(score?.f1) || 0
    return {
      hypothesis: cls.name,
      solidSet, dashedSet, edgeEvidence, dropped, lab, validNames, names,
      dataUrl, bareUrl, score, passScore, value, fitNote,
      renderWarnings: rendered.warnings || [],
    }
  }

  // ⑤ 三假设求解（D-004 扩展）：
  //   ai-topology（AI 认线为主）/ ink-only（纯墨迹）/ union（两者并集，虚线优先）
  //   各假设独立渲染 + 确定性评分，取通过门禁者；都不过取 F1 更高者。
  //   加 union 的原因：拍图裁切上 AI 偶尔漏实线、纯墨迹偶尔漏虚线，并集能把两边漏的都补回来，
  //   多余的幻觉边由确定性评分否决（不会降低门禁）。
  const clsA = classify(true); clsA.name = 'ai-topology'
  const clsI = classify(false); clsI.name = 'ink-only'
  const solidU = new Set([...clsA.solidSet, ...clsI.solidSet])
  const dashedU = new Set([...clsA.dashedSet])
  // 并集只吸收「AI 也认的虚线」或「CV 线段证据支撑的虚线」，避免凭空多画虚线（实测会被终审/召回拉低）
  for (const k of clsI.dashedSet) if (cvBacked.has(k)) dashedU.add(k)
  for (const k of dashedU) solidU.delete(k)
  const clsU = {
    name: 'union', solidSet: solidU, dashedSet: dashedU,
    edgeEvidence: { ...clsA.edgeEvidence, ...clsI.edgeEvidence }, dropped: clsA.dropped,
  }
  let chosen = null
  let lastErr = null
  for (const cls of [clsA, clsI, clsU]) {
    try {
      const c = await buildCandidate(cls)
      if (!chosen || (c.passScore && !chosen.passScore) || (c.passScore === chosen.passScore && c.value > chosen.value)) chosen = c
      if (c.passScore) break
    } catch (e) {
      lastErr = lastErr || e
    }
  }
  if (!chosen) throw lastErr || new Error('复刻失败')

  // ⑥ 多模态终审（只记录，不参与放行，D-002）
  let judge = null
  try {
    const jraw = await callDoubaoVisionMultiAI(
      JUDGE_SYSTEM,
      `【题干（仅供核对图形类型）】\n${String(stem || '').slice(-400)}\n\n请判断第二张（复刻图）是否精准复刻了第一张（原卷）的印刷图形本体。`,
      [
        { base64: stripDataUrl(imageBase64), mimeType: mimeType || 'image/png', label: '原卷裁切' },
        { base64: stripDataUrl(chosen.dataUrl), mimeType: 'image/png', label: '复刻图' },
      ],
      { temperature: 0.05, maxTokens: 400, label: 'TightVisual-Judge', signal },
    )
    judge = extractJson(jraw) || { verdict: 'REJECT', reason: '终审响应无法解析' }
  } catch (e) {
    judge = { verdict: 'REJECT', reason: `终审不可用：${String(e?.message || e).slice(0, 60)}` }
  }

  const warnings = []
  if (chosen.dropped.length) warnings.push(`${chosen.dropped.length} 条疑似连线未过墨迹裁决，已剔除`)
  if (chosen.fitNote) warnings.push(chosen.fitNote)
  if (chosen.renderWarnings.length) warnings.push(...chosen.renderWarnings.slice(0, 2))
  const unsnappedLabels = chosen.validNames.filter((n) => chosen.lab[n].snapped === 'raw')
  if (unsnappedLabels.length) warnings.push(`${unsnappedLabels.join('/')} 未能吸附到已判定边，位置不可信`)
  warnings.push(`拓扑假设 ${chosen.hypothesis}（${chosen.solidSet.size} 实线 / ${chosen.dashedSet.size} 虚线）`)

  const passJudge = String(judge?.verdict || '').toUpperCase() === 'PASS'
  const verdict = chosen.passScore ? 'PASS' : 'REJECT'
  const spec = {
    source: 'tight-visual',
    labels: Object.fromEntries(chosen.validNames.map((n) => [n, { x: round2(chosen.lab[n].x), y: round2(chosen.lab[n].y), snapped: chosen.lab[n].snapped }])),
    solid: [...chosen.solidSet].map((k) => k.split('|')),
    dashed: [...chosen.dashedSet].map((k) => k.split('|')),
    evidence: chosen.edgeEvidence,
    hypothesis: chosen.hypothesis,
    imageSize: [imgW, imgH],
    bindNote: String(bind.note || '').slice(0, 120),
    dropped: chosen.dropped,
  }

  // ★ 2026-12-04：REJECT 时留证（输入裁切 + 无标签渲染 + 完整评分），便于复盘「差多少」
  if (verdict === 'REJECT') {
    try {
      const { writeFile, mkdir } = await import('node:fs/promises')
      const dir = process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent'
      await mkdir(dir, { recursive: true })
      const stamp = Date.now()
      const meta = {
        quality: { ...(chosen.score || {}), judge, passScore: chosen.passScore, verdict },
        hypothesis: chosen.hypothesis,
        spec,
        warnings,
      }
      await writeFile(path.join(dir, `tightvis_reject_${stamp}_input.png`), Buffer.from(String(imageBase64).split(',')[1] || imageBase64, 'base64'))
      await writeFile(path.join(dir, `tightvis_reject_${stamp}_bare.png`), Buffer.from(String(chosen.bareUrl).split(',')[1] || '', 'base64'))
      await writeFile(path.join(dir, `tightvis_reject_${stamp}_meta.json`), JSON.stringify(meta, null, 1))
    } catch { /* 留证失败不影响主流程 */ }
  }
  return {
    dataUrl: chosen.dataUrl,
    bareDataUrl: chosen.bareUrl,
    width: 900,
    height: 900,
    spec,
    quality: { ...(chosen.score || {}), judge, passScore: chosen.passScore, passJudge, verdict },
    warnings,
    accepted: verdict === 'PASS',
  }
}

export default { tightVisualRedraw }
