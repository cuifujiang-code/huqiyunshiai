/**
 * agentWorker.js —— 后台 Worker（与前台主脑路由完全分离）
 *
 * 启动：node server/agent/agentWorker.js
 * 也可 import { startWorker } 内嵌启动（server.js 会按 AGENT_WORKER_INLINE=1 启用）。
 *
 * 并发：多条 Worker 用 PG `FOR UPDATE SKIP LOCKED` 原子认领，互不抢占；
 *       单进程内 concurrency 默认 3，三种任务可真正并行。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'

import * as store from './agentTaskStore.js'
import { auditByTaskType } from './qualityGate.js'
import { invokeTool, artifactOwnerSlug } from './toolRegistry.js'

const WORKER_ID = process.env.AGENT_WORKER_ID || `worker-${process.pid}`
const ARTIFACT_DIR = process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent'
const ASSET_ROOT = process.env.AGENT_TASK_ASSET_DIR || '/var/teacher-api/storage/agent-tasks/assets'
const INPUT_ROOTS = String(process.env.AGENT_TASK_INPUT_ROOTS || '/var/teacher-api/storage/agent-tasks/input:/var/teacher-api/_samples')
  .split(path.delimiter).filter(Boolean).map((p) => path.resolve(p))

const MIME = {
  pdf: 'application/pdf', png: 'image/png', json: 'application/json; charset=utf-8',
  ggb: 'application/vnd.geogebra.file', html: 'text/html; charset=utf-8', jsonl: 'application/x-ndjson',
}
const slug = (s) => String(s || 'x').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48)

async function writeArtifact(userId, traceId, kind, buffer, ext) {
  await fs.promises.mkdir(ARTIFACT_DIR, { recursive: true })
  const name = `${artifactOwnerSlug(userId)}_${slug(traceId || 'worker')}_${slug(kind)}_${Date.now()}.${ext}`
  const filePath = path.join(ARTIFACT_DIR, name)
  await fs.promises.writeFile(filePath, buffer)
  return {
    name,
    path: filePath,
    bytes: buffer.length,
    media_type: MIME[ext] || 'application/octet-stream',
    download_url: `/api/agent/artifacts/${encodeURIComponent(name)}`,
  }
}

function resolveInputPath(p) {
  const abs = path.resolve(String(p || ''))
  if (process.env.AGENT_TASK_ALLOW_ANY_PATH === '1') return abs
  const allowed = [...INPUT_ROOTS, path.resolve(os.tmpdir())]
  if (!allowed.some((root) => abs === root || abs.startsWith(root + path.sep))) {
    throw new Error(`输入路径不在白名单内：${abs}（需位于 ${allowed.join(' / ')}）`)
  }
  if (!fs.existsSync(abs)) throw new Error(`输入文件不存在：${abs}`)
  return abs
}

async function handleParse(task, ctx, tick) {
  const docxPath = resolveInputPath(task.params?.docx_path)
  const buffer = await fs.promises.readFile(docxPath)
  const sourceHash = createHash('sha256').update(buffer).digest('hex')
  tick(12, '正在直读 OOXML 与 MTEF 公式…')
  const mod = await import('../teacher/textbook/losslessDocxParser.js')
  const assetDir = path.join(ASSET_ROOT, task.taskId)
  const r = mod.parseLossless(buffer, { fileName: path.basename(docxPath), saveAssetsDir: assetDir })
  tick(72, `已还原 ${r.stats?.examples || 0} 道例题 / ${r.stats?.formulas || 0} 处公式，正在自审…`)
  const artifact = await writeArtifact(ctx.userId, task.taskId || task.traceId, 'tiptap_lossless',
    Buffer.from(r.tiptapJson, 'utf8'), 'json')
  return {
    taskResult: {
      stats: r.stats,
      assetCount: Object.keys(r.assets || {}).length,
      assetDir,
      tiptapNodes: r.tiptap?.content?.length || 0,
      artifact,
      tiptap: r.tiptap,
      sourceHash,
    },
    auditPayload: { tiptap: r.tiptap, stats: r.stats, assets: r.assets },
    resultPath: artifact.path,
    assetPayload: { tiptap: r.tiptap, stats: r.stats, assetNames: Object.keys(r.assets || {}) },
    sourceHash,
    summary: `无损解析完成：${r.stats?.examples || 0} 道例题 / ${r.stats?.formulas || 0} 处公式 / ${Object.keys(r.assets || {}).length} 张配图`,
  }
}

async function handleGgb(task, ctx, tick) {
  tick(10, '正在构建动态几何约束模型…')
  const p = task.params || {}
  const r = await invokeTool('Tool_MakeDynamicGGB', {
    subject: p.subject || '数学',
    grade_level: p.grade_level || '高中',
    title: p.title || '动态几何演示',
    stem: p.stem || '如图，沿折痕翻折，观察关键帧变化。',
    geometry_constraints: p.geometry_constraints || {
      vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
      hinge: ['A', 'C'], moving_points: ['D'],
      faces: { fixed: [['A', 'B', 'C']], moving: [['A', 'C', 'D']] },
    },
    dynamic_params: p.dynamic_params || { name: 'theta', min: 0, max: 90, step: 1, default: 0 },
    keyframes: p.keyframes || [0, 45, 90],
  }, ctx)
  if (!r.success) throw new Error(r.error?.message || 'GGB 生成失败')
  tick(70, '正在执行视觉质检（未通过禁止入库）…')

  let vision = null
  try {
    const arts = r.data?.artifacts || {}
    const frames = arts.frames || []
    // θ=0° 时动面与定面共面，视觉上像平面多边形；质检必须取翻折中的中间帧
    const first = frames.find((f) => Number(f.name?.match(/frame_(\d+)/)?.[1]) === 45) || frames[Math.floor(frames.length / 2)] || frames[0]
    if (first?.path) {
      const qaMod = await import('../paperTools/figureVisionQA.js')
      const imageBase64 = (await fs.promises.readFile(first.path)).toString('base64')
      vision = await qaMod.checkFigureMatchesQuestion({ stem: p.stem || '动态几何翻折图', imageBase64, timeoutMs: 20000 })
    }
  } catch (e) {
    vision = { verdict: 'UNAVAILABLE', reason: String(e?.message || '视觉质检不可用').slice(0, 80) }
  }

  const arts = r.data?.artifacts || {}
  return {
    taskResult: { ...r.data, frames: (r.data?.frames?.length ? r.data.frames : (arts.frames || [])), vision },
    auditPayload: { ...r.data },
    auditOpts: { vision },
    resultPath: r.data?.artifacts?.ggb?.path || null,
    assetPayload: { artifacts: r.data?.artifacts, keyframes: r.data?.keyframes, vision },
    summary: `动态 GGB 完成：${(r.data?.keyframes || []).length} 个关键帧，视觉质检 ${vision?.verdict || '未执行'}`,
  }
}

async function handleReport(task, ctx, tick) {
  const p = task.params || {}
  tick(12, '正在汇总学情数据…')
  let weak = null
  try {
    const r = await invokeTool('Tool_GetStudentWeakness', { student_name: p.student_name || '', limit: 5 }, ctx)
    if (r.success) weak = r.data
  } catch { /* 无绑定学生时走确定性报告模板，绝不伪造数据 */ }
  tick(45, '正在排版学情报告 PDF…')
  const weakList = weak?.weak_topics?.length
    ? weak.weak_topics.map((w) => `<li>${String(w)}</li>`).join('')
    : '<li>暂无绑定学情数据（确定性模板，未编造结论）</li>'
  const html = `<h2>${String(p.title || '学情分析报告')}</h2>
    <p>生成方式：${weak ? '真实学情数据 + 排版引擎' : '确定性模板（无真实学情时不编造）'}</p>
    <h3>薄弱知识点</h3><ul>${weakList}</ul>
    <h3>教学建议</h3><p>优先突破上述薄弱点，按周滚动复盘；题目与解析以教辅工作台产出为准。</p>`
  const r = await invokeTool('Tool_GenerateLayout', {
    subject: '数学', grade_level: '高中', template_type: 'handout',
    title: String(p.title || '学情分析报告'), content: html,
  }, ctx)
  if (!r.success) throw new Error(r.error?.message || '学情报告排版失败')
  const artifact = r.data?.artifact || null
  return {
    taskResult: { ...r.data, weak, summary: String(p.title || '学情分析报告') },
    auditPayload: { ...r.data, summary: String(p.title || '学情分析报告') },
    resultPath: artifact?.path || null,
    assetPayload: { weak, artifact },
    summary: weak ? '学情报告完成（真实学情数据）' : '学情报告完成（无绑定数据，确定性模板未编造）',
  }
}

async function handleAgentRun(task, ctx, tick) {
  tick(10, '主脑正在规划工具链…')
  const router = await import('./AgentRouter.js')
  const r = await router.route(String(task.params?.instruction || ''), ctx)
  const artifact = await writeArtifact(ctx.userId, task.taskId, 'agent_run',
    Buffer.from(JSON.stringify(r, null, 2), 'utf8'), 'json')
  return {
    taskResult: { ...r, artifact },
    auditPayload: { summary: r.summary || '', artifact },
    resultPath: artifact.path,
    assetPayload: { result: r },
    summary: String(r.summary || '主脑任务完成').slice(0, 200),
  }
}

const HANDLERS = {
  parse_document_lossless: handleParse,
  draw_geometry_ggb: handleGgb,
  generate_study_report: handleReport,
  agent_run: handleAgentRun,
}

// 仅测试模式：可控长任务，用于 kill -9 恢复验证（生产不注册）
if (process.env.AGENT_TEST_MODE === '1') {
  HANDLERS.selftest_slow = async (task, _ctx, tick) => {
    const ms = Math.max(1000, Number(task.params?.sleep_ms) || 15000)
    const t0 = Date.now()
    while (Date.now() - t0 < ms) {
      await new Promise((r) => setTimeout(r, 1000))
      tick(Math.min(90, Math.round(((Date.now() - t0) / ms) * 80)), 'selftest 长任务运行中')
    }
    return { taskResult: { selftest: true, ms }, auditPayload: {}, summary: `selftest 完成 ${ms}ms` }
  }
}

async function processTask(task) {
  const started = Date.now()
  const ctx = {
    userId: task.ownerId,
    traceId: task.taskId,
    artifactDir: ARTIFACT_DIR,
    token: '',
    onEvent: () => {},
    logs: [], steps: [], stepResults: [],
  }
  const tick = (progress, message) => { void store.updateProgress(task.taskId, progress, message) }
  try {
    const handler = HANDLERS[task.taskType]
    if (!handler) throw new Error(`未知任务类型：${task.taskType}`)
    const out = await handler(task, ctx, tick)

    tick(88, '正在执行全局质量自审…')
    const audit = auditByTaskType(task.taskType, out.auditPayload, out.auditOpts || {})
    if (!audit.passed) {
      // 质量大于速度：不达标不交付空壳，留白提示并显式失败
      return await store.markFailed(task.taskId, {
        code: 'QUALITY_GATE_REJECT',
        message: `${audit.note}（${audit.checks.filter((c) => !c.pass).map((c) => c.label).join('、')}）`,
        result: { ...out.taskResult, audit },
      })
    }
    const allowAsset = audit.allowAsset !== false
    if (allowAsset) {
      await store.saveDataAsset({
        ownerId: task.ownerId, taskId: task.taskId,
        kind: audit.kind, payload: out.assetPayload,
        sourceHash: out.sourceHash || null, qualityScore: audit.score, audit,
      })
    }
    const done = await store.markSuccess(task.taskId, {
      result: { ...out.taskResult, audit, dataAssetSaved: allowAsset, elapsed_ms: Date.now() - started },
      resultPath: out.resultPath,
      message: out.summary,
    })
    console.log(`[agent-worker] ✅ ${task.taskId} ${task.taskType} ${Date.now() - started}ms audit=${audit.score}`)
    return done
  } catch (e) {
    console.error(`[agent-worker] ❌ ${task.taskId} ${task.taskType}:`, e?.message || e)
    return await store.markFailed(task.taskId, {
      code: e?.code || 'TASK_FAILED', message: String(e?.message || '后台执行失败').slice(0, 400),
      result: { elapsed_ms: Date.now() - started },
    })
  }
}

let timer = null
let active = 0
let ticking = false

let hbTimer = null

export async function startWorker({ concurrency = 3, pollMs = 700 } = {}) {
  if (timer) return { already: true, workerId: WORKER_ID }
  // ★ M1：先清同机死 PID，再登记存活，最后恢复“死进程留下的 processing”
  const pruned = await store.pruneDeadWorkers(os.hostname())
  if (pruned) console.log(`[agent-worker] 清理死 Worker ${pruned} 个`)
  await store.registerWorker(WORKER_ID, { host: os.hostname(), pid: process.pid })
  const rec = await store.recoverInterrupted({
    staleMs: Number(process.env.AGENT_WORKER_STALE_MS) || 30000,
  })
  if (rec.total) {
    console.log(`[agent-worker] 重启恢复：重排 ${rec.requeued} 条，标记中断 ${rec.interrupted} 条`)
  }
  console.log(`[agent-worker] ${WORKER_ID} 启动，并发=${concurrency}，轮询=${pollMs}ms`)
  hbTimer = setInterval(() => { void store.heartbeatWorker(WORKER_ID) },
    Number(process.env.AGENT_WORKER_HEARTBEAT_MS) || 5000)
  if (typeof hbTimer.unref === 'function') hbTimer.unref()
  timer = setInterval(async () => {
    if (ticking) return
    ticking = true
    try {
      while (active < concurrency) {
        const task = await store.claimNext(WORKER_ID)
        if (!task) break
        active += 1
        void processTask(task).finally(() => { active -= 1 })
      }
    } catch (e) {
      console.warn('[agent-worker] 轮询异常:', e?.message || e)
    } finally {
      ticking = false
    }
  }, pollMs)
  return { already: false, workerId: WORKER_ID }
}

export function stopWorker() {
  if (timer) { clearInterval(timer); timer = null }
  if (hbTimer) { clearInterval(hbTimer); hbTimer = null }
}

export { processTask, HANDLERS }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startWorker({
    concurrency: Number(process.env.AGENT_WORKER_CONCURRENCY) || 3,
    pollMs: Number(process.env.AGENT_WORKER_POLL_MS) || 700,
  }).catch((e) => { console.error('[agent-worker] 启动失败:', e); process.exit(1) })
}
