/**
 * 立体几何 GGB 复刻流水线（6 节点串行 + 循环分支）
 *
 * 节点 1  输入归一化：原图 + 可选题干
 * 节点 2  多模态几何解析器 → 固定 schema 的几何 JSON（禁止 GGB 代码 / 坐标）
 * 节点 3  GGB 构造器 → 约束命令（深度在此分配，只给点与约束）
 * 节点 4  执行器 → 平行斜二测出图 + .ggb + 脚本
 * 节点 5  门禁：几何一致性硬校验 + SSIM/Chamfer 比对 → PASS / REJECT + 差异反馈
 *          分支：PASS 走节点 6；REJECT 且 iter < maxIter 回灌到节点 2；到上限返回最优
 * 节点 6  封装：预览图 / .ggb / 脚本 / 分数 / 逐轮报告
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { callDoubaoAI, callDoubaoVisionMultiAI } from '../doubaoClient.js'
import { executeGgbScript, closeExecutor } from './ggb/ggbExecutor.js'
import { checkSolid, checkTopology } from './ggb/geometryCheck.js'
import {
  PARSER_SYSTEM, SCRIPT_SYSTEM, extractJson, normalizeSchema, normalizeScript,
} from './ggb/geometrySchema.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')
const SSIM_PY = path.join(ROOT, 'scripts/figure_ssim.py')
const TRIM_PY = path.join(ROOT, 'scripts/trim_figure.py')
const ARTIFACT_DIR = path.join(ROOT, 'artifacts', 'geometry-repro')

/** 裁掉画布空白（宿主 canvas 是竖长方形，宽图会留大片白边） */
function trimPng(src, dst) {
  return new Promise((resolve) => {
    execFile('python3', [TRIM_PY, '--in', src, '--out', dst], { timeout: 60000 }, (err) => {
      if (err || !fs.existsSync(dst)) return resolve(src)
      resolve(dst)
    })
  })
}

const MAX_ITER = 5
const SSIM_THRESHOLD = 0.62
const MAX_CHAMFER = 14

function runSsim(aPath, bPath, opts = {}) {
  return new Promise((resolve) => {
    const args = [
      SSIM_PY, '--a', aPath, '--b', bPath,
      '--threshold', String(opts.threshold ?? SSIM_THRESHOLD),
      '--max-chamfer', String(opts.maxChamfer ?? MAX_CHAMFER),
    ]
    execFile('python3', args, { timeout: 120000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) return resolve({ error: err.message, verdict: 'REJECT' })
      try { resolve(JSON.parse(stdout)) } catch { resolve({ error: 'ssim 输出不可解析', raw: String(stdout).slice(0, 200), verdict: 'REJECT' }) }
    })
  })
}

function feedbackText(geo, ssim) {
  const lines = []
  if (geo && !geo.ok) {
    lines.push('【几何一致性未通过】')
    for (const e of geo.errors) lines.push(`- ${e}`)
  } else if (geo?.warnings?.length) {
    lines.push('【几何提示】')
    for (const w of geo.warnings) lines.push(`- ${w}`)
  }
  if (ssim && ssim.verdict === 'REJECT') {
    lines.push(`【像素比对未通过】SSIM ${ssim.ssim}，线均偏离 ${ssim.chamfer}px（阈值 SSIM≥${ssim.threshold ?? SSIM_THRESHOLD}，偏离≤${ssim.max_chamfer ?? MAX_CHAMFER}px）`)
    for (const f of ssim.feedback || []) lines.push(`- ${f}`)
  }
  return lines.join('\n')
}

/**
 * @param {object} input
 * @param {string} input.imageBase64  原图 base64（不含 data: 前缀亦可）
 * @param {string} [input.text]       题干
 * @param {number} [input.maxIter]    迭代上限（硬上限 5）
 * @param {Function} [input.onProgress] 进度回调 (stage, payload)
 */
export async function runGgbRepro(input = {}) {
  const maxIter = Math.min(Number(input.maxIter) || MAX_ITER, MAX_ITER)
  const runId = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14) + '-' + crypto.randomBytes(3).toString('hex')
  const outDir = path.join(ARTIFACT_DIR, runId)
  fs.mkdirSync(outDir, { recursive: true })

  const progress = (stage, detail = {}) => {
    try { input.onProgress?.(stage, { runId, ...detail }) } catch { /* noop */ }
  }

  // ── 节点 1：输入归一化
  const rawB64 = String(input.imageBase64 || '').replace(/^data:[^;]+;base64,/, '')
  if (!rawB64) return { ok: false, error: '缺少原图（imageBase64）', runId }
  const stem = String(input.text || '').trim()
  const srcPath = path.join(outDir, 'source.png')
  fs.writeFileSync(srcPath, Buffer.from(rawB64, 'base64'))
  // 视觉模型统一按 PNG 传（若原图是 jpg，mime 声明错会被拒）
  let mime = 'image/png'
  try {
    const b = Buffer.from(rawB64, 'base64')
    if (b[0] === 0xFF && b[1] === 0xD8) mime = 'image/jpeg'
  } catch { /* noop */ }
  progress('input', { bytes: rawB64.length, mime })

  const trace = []
  const report = []
  let feedback = ''
  let best = null
  let schema = null

  for (let iter = 1; iter <= maxIter; iter++) {
    const t0 = Date.now()

    // ── 节点 2：多模态几何解析
    const parseUser = [
      stem ? `【题干】\n${stem.slice(0, 1200)}` : '【题干】（未提供，请完全依据图片判断）',
      feedback ? `\n【上一轮未通过，必须针对性修正以下问题】\n${feedback}\n\n注意：只改有问题的地方，不要推翻已经正确的结构。` : '',
      '\n请输出几何结构 JSON。',
    ].join('\n')
    let parsed = null
    try {
      const raw = await callDoubaoVisionMultiAI(
        PARSER_SYSTEM,
        parseUser,
        [{ base64: rawB64, mimeType: mime, label: '原图' }],
        { temperature: iter === 1 ? 0.15 : 0.1 },
      )
      const json = extractJson(typeof raw === 'string' ? raw : (raw?.text || raw?.content || ''))
      parsed = normalizeSchema(json)
    } catch (e) {
      parsed = { ok: false, error: `解析调用失败：${e.message}` }
    }
    if (!parsed.ok) {
      feedback = `解析失败：${parsed.error}。请重新严格按 schema 输出。`
      report.push({ iter, stage: 'parse', ok: false, error: parsed.error })
      trace.push({ node: 2, iter, ms: Date.now() - t0, ok: false, error: parsed.error })
      progress('parse', { iter, ok: false, error: parsed.error })
      continue
    }
    schema = parsed.schema
    const topo = checkTopology(schema)
    trace.push({ node: 2, iter, ms: Date.now() - t0, ok: topo.ok, solid: schema.solid_kind, vertices: schema.vertices.length })
    progress('parse', { iter, ok: topo.ok, solid: schema.solid_kind, edges: schema.edges_visible.length + schema.edges_hidden.length })
    if (!topo.ok) {
      feedback = `拓扑自检未通过：\n- ${topo.errors.join('\n- ')}`
      report.push({ iter, stage: 'topology', ok: false, errors: topo.errors })
      continue
    }

    // ── 节点 3：GGB 构造命令
    const t1 = Date.now()
    const scriptUser = [
      '【几何结构 JSON】',
      JSON.stringify(schema, null, 1),
      feedback ? `\n【上一轮未通过，必须修正】\n${feedback}` : '',
      '\n请输出 GGB 构造命令 JSON（只含点与约束，严禁 Segment/面/颜色）。',
    ].join('\n')
    let spec = null
    try {
      const raw = await callDoubaoAI(SCRIPT_SYSTEM, scriptUser, { temperature: iter === 1 ? 0.2 : 0.1 })
      spec = normalizeScript(extractJson(typeof raw === 'string' ? raw : (raw?.text || raw?.content || '')))
    } catch (e) {
      spec = { ok: false, error: `构造调用失败：${e.message}` }
    }
    trace.push({ node: 3, iter, ms: Date.now() - t1, ok: spec.ok, commands: spec.spec?.commands?.length || 0, violations: spec.spec?.violations || [] })
    if (!spec.ok) {
      feedback = `GGB 构造失败：${spec.error}。请确保 commands 数组只包含点定义与约束。`
      report.push({ iter, stage: 'script', ok: false, error: spec.error })
      continue
    }

    // ── 节点 4：执行出图
    const t2 = Date.now()
    const pointNames = spec.spec.pointNames.length ? spec.spec.pointNames : schema.vertices
    const rendered = await executeGgbScript({
      commands: spec.spec.commands,
      pointNames,
      segments: schema.edges_visible,
      dashed: schema.edges_hidden,
      auxiliary: schema.auxiliary,
      labels: schema.vertices,
      thickness: 5,
    })
    trace.push({ node: 4, iter, ms: Date.now() - t2, ok: !!rendered.ok, fails: rendered.fails?.slice(0, 5) })
    if (!rendered.ok) {
      feedback = `GGB 执行失败：${(rendered.fails || []).slice(0, 5).join(' | ') || '未求解出坐标'}\n请检查命令依赖顺序与函数写法。`
      report.push({ iter, stage: 'execute', ok: false, fails: rendered.fails })
      progress('execute', { iter, ok: false })
      continue
    }
    const tag = `iter${iter}`
    const pngPath = path.join(outDir, `${tag}.png`)
    const ggbPath = path.join(outDir, `${tag}.ggb`)
    const jsPath = path.join(outDir, `${tag}.js`)
    fs.writeFileSync(pngPath, Buffer.from(rendered.pngBase64, 'base64'))
    if (rendered.ggbBuffer) fs.writeFileSync(ggbPath, rendered.ggbBuffer)
    fs.writeFileSync(jsPath, rendered.scriptText, 'utf8')
    // 交付图裁掉画布白边（.ggb 保留完整画布，老师可继续编辑）
    const tightPath = await trimPng(pngPath, path.join(outDir, `${tag}_tight.png`))

    // ── 节点 5：双闸门（几何一致性 + 像素相似度）
    const t3 = Date.now()
    const geo = checkSolid(schema, rendered.pts3d, { pts2d: rendered.pts2d })
    const ssim = await runSsim(srcPath, pngPath)
    const pass = geo.ok && ssim.verdict === 'PASS'
    trace.push({ node: 5, iter, ms: Date.now() - t3, ok: pass, geo: geo.ok, ssim: ssim.ssim, chamfer: ssim.chamfer })
    progress('gate', { iter, pass, ssim: ssim.ssim, chamfer: ssim.chamfer, geoOk: geo.ok })

    const entry = {
      iter,
      ok: pass,
      geometry: { ok: geo.ok, errors: geo.errors, warnings: geo.warnings, metrics: geo.metrics },
      ssim: { score: ssim.ssim, chamfer: ssim.chamfer, iou: ssim.iou, verdict: ssim.verdict, feedback: ssim.feedback, align: ssim.align },
      key: tag,
      pngPath: tightPath,
      rawPath: pngPath,
      ggbPath,
      jsPath,
    }
    report.push(entry)

    // 排序准则：几何正确优先于像素相似。
    // 一张「像素很像但几何是错的」图比没有图更糟（会让学生建立错误的空间观念）。
    const better = !best
      || (geo.ok && !best.geometry.ok)
      || (geo.ok === best.geometry.ok && (Number(ssim.ssim) || 0) > (Number(best.ssim.score) || 0))
    if (better) best = entry
    if (pass) break

    feedback = feedbackText(geo, ssim)
    if (!feedback) feedback = '未达到相似度阈值，请检查顶点相对位置与虚实线归属。'
  }

  // ── 节点 6：封装
  const latestSchemaPath = path.join(outDir, 'schema.json')
  if (schema) fs.writeFileSync(latestSchemaPath, JSON.stringify(schema, null, 2), 'utf8')

  if (!best) {
    return {
      ok: false, runId,
      error: '所有迭代均未产出可用的图形',
      report, trace,
    }
  }

  const pngB64 = fs.readFileSync(best.pngPath).toString('base64')
  const ggbName = path.basename(best.ggbPath)
  return {
    ok: best.ok,
    runId,
    iterations: report.length,
    maxIter,
    passed: best.ok,
    best: {
      iter: best.iter,
      ssim: best.ssim.score,
      chamfer: best.ssim.chamfer,
      iou: best.ssim.iou,
      score: Math.round((0.6 * best.ssim.score * 100 + 0.4 * Math.max(0, 1 - best.ssim.chamfer / 26) * 100)),
      verdict: best.ok ? 'PASS' : 'REJECT',
      geometryOk: best.geometry.ok,
    },
    preview: `data:image/png;base64,${pngB64}`,
    pngUrl: `/api/teacher/geometry/repro/file/${runId}/${path.basename(best.pngPath)}`,
    ggbUrl: best.ggbPath ? `/api/teacher/geometry/repro/file/${runId}/${ggbName}` : null,
    scriptUrl: `/api/teacher/geometry/repro/file/${runId}/${path.basename(best.jsPath)}`,
    script: fs.existsSync(best.jsPath) ? fs.readFileSync(best.jsPath, 'utf8') : '',
    schema,
    report,
    trace,
    note: best.ok
      ? `第 ${best.iter} 轮达标（SSIM ${best.ssim.score}，线均偏离 ${best.ssim.chamfer}px）。`
      : `已达 ${maxIter} 轮迭代上限，返回最优结果（SSIM ${best.ssim.score}，线均偏离 ${best.ssim.chamfer}px）。`
        + '建议补充题面已知条件（如若干边长、垂直关系、哪个面为正视面），或直接人工核对后再入库。',
  }
}

export async function shutdownRepro() {
  await closeExecutor()
}

export { ARTIFACT_DIR, MAX_ITER }
