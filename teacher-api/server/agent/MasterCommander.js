/**
 * MasterCommander.js —— 总指挥官 · 零妥协调度中枢
 * ------------------------------------------------------------------
 * 流水线：入队（并发≤3）→ 执行 → QA 裁判 → [FAIL] → Fixer 深修 → 再 QA …（最多 5 次）
 *                                    ↓ 连续 PASS
 *                                 沉淀记忆 → 交付
 *
 * 零妥协铁律：
 *   1. 没有任何「占位符兜底」。图必须画对、公式必须渲染成功。
 *   2. 修满 5 次仍不达标 → CRITICAL_ERROR，任务挂起，绝不交付瑕疵品。
 *   3. ★ 遇到不可修复错误（视觉服务宕机 / 余额不足 / 未知错误）→ 立即 NEED_HUMAN_INTERVENTION，
 *      **绝不空跑 5 轮**。重试解决不了服务故障，只会抢内存。
 *   4. ★ 全局并发闸门 + 墙钟预算：超时用 AbortController 真杀底层 fetch，不留僵尸。
 *   5. 全过程记录「思考 / 检索 / 重试」日志，看板实时可见。
 *   6. 成功经验自动沉淀记忆库，复用前做确定性复核，防止张冠李戴。
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { qaAgent } from './QAAgent.js'
import { FixerAgent, unrecoverableIssue } from './FixerAgent.js'
import { callText } from '../student/aiProvider.js'
import { pipelineLimit, gateStats, makeDeadline, DEFAULT_BUDGET_MS } from './concurrencyGate.js'

const MAX_FIX = 5

const tasks = new Map()
const metrics = { date: new Date().toISOString().slice(0, 10), total: 0, success: 0, needManual: 0, critical: 0, timeout: 0, autoFixCount: 0 }

const METRICS_FILE = process.env.COMMANDER_METRICS_FILE || '/var/teacher-api/artifacts/agent/commander_metrics.json'
const TASKS_FILE = process.env.COMMANDER_TASKS_FILE || '/var/teacher-api/artifacts/agent/commander_tasks.json'

/** 异步加载持久化状态（不再用 readFileSync 阻塞事件循环） */
let stateLoaded = false
let stateLoading = null
async function ensureState() {
  if (stateLoaded) return
  if (stateLoading) return stateLoading
  stateLoading = (async () => {
    try {
      const raw = await fs.promises.readFile(METRICS_FILE, 'utf8')
      Object.assign(metrics, JSON.parse(raw))
    } catch { /* 首次 */ }
    try {
      const arr = JSON.parse(await fs.promises.readFile(TASKS_FILE, 'utf8'))
      if (Array.isArray(arr)) {
        for (const t of arr) if (t?.taskId) tasks.set(t.taskId, { ...t, logs: t.logs || [], thoughts: t.thoughts || [] })
      }
    } catch { /* 首次 */ }
    stateLoaded = true
  })()
  return stateLoading
}

function saveMetrics() {
  fs.promises.mkdir(path.dirname(METRICS_FILE), { recursive: true })
    .then(() => fs.promises.writeFile(METRICS_FILE, JSON.stringify(metrics), 'utf8'))
    .catch(() => { /* ignore */ })
}
function saveTasks() {
  const arr = [...tasks.values()].slice(-60).map((t) => ({
    taskId: t.taskId, agentType: t.agentType, caseId: t.caseId, status: t.status, node: t.node,
    attempt: t.attempt, maxFix: t.maxFix, autoFixCount: t.autoFixCount, live: t.live,
    startedAt: t.startedAt, updatedAt: t.updatedAt, qaVerdict: t.qaVerdict, error: t.error,
    logs: (t.logs || []).slice(-16), thoughts: (t.thoughts || []).slice(-16),
  }))
  fs.promises.mkdir(path.dirname(TASKS_FILE), { recursive: true })
    .then(() => fs.promises.writeFile(TASKS_FILE, JSON.stringify(arr), 'utf8'))
    .catch(() => { /* ignore */ })
}

function rollMetricsDate() {
  const today = new Date().toISOString().slice(0, 10)
  if (metrics.date !== today) {
    metrics.date = today
    metrics.total = 0; metrics.success = 0; metrics.needManual = 0; metrics.critical = 0; metrics.timeout = 0; metrics.autoFixCount = 0
    saveMetrics()
  }
}

function nowIso() { return new Date().toISOString() }
async function load(rel) { return import(new URL(rel, import.meta.url).href) }

/**
 * 基础设施故障识别：这类错误重试一万次也不会好，必须立即挂起。
 * （浏览器缺失 / 视觉服务未配置 / 网络不可达 / 余额不足）
 */
function looksLikeInfraFailure(message) {
  const m = String(message || '')
  return /executablePath|Browser was not found|未配置|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|VISION_SERVICE_DOWN|余额|欠费|Insufficient|quota/i.test(m)
}

/**
 * 执行期「结构性/可修复」异常识别（2026-12-04 P0）：
 * 这类错误是结构参数推导错了，Fixer 完全可以通过回灌理由重画修好，
 * 绝不能直接 critical 把任务打死。
 */
function isExecValidationError(message) {
  const m = String(message || '')
  return /不是该几何体的底顶点|渲染失败|渲染返回空图|结构\s*JSON|结构解析|结构体检|结构级重绘|validateSpec|未知几何体类型|base\.kind|缺少\s*(?:side|w|h)|apexAt|extraPoints|未声明|挂在|缺少\s*edge|越界/i.test(m)
}

function extractJson(raw) {
  const s = String(raw || '')
  const a = s.indexOf('{'); const b = s.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  try { return JSON.parse(s.slice(a, b + 1)) } catch { return null }
}

async function generateSummary(markdown, answer = '', caseId = '', signal) {
  try {
    const resp = await callText(
      '你是资深高中数学教研员。只输出 JSON：{"summary":"一段不超过50字的中文点评，点出本题易错点或核心考点"}',
      `【题目】${String(markdown).slice(0, 1200)}\n【答案】${String(answer || '（无）').slice(0, 300)}`,
      { temperature: 0.2, maxTokens: 260, cacheBypass: true, sessionId: `cmd-sum-${caseId}-${Date.now()}`, label: 'commander-summary', signal },
    )
    const j = extractJson(resp?.content || resp) || {}
    return String(j.summary || '').trim()
  } catch { return '' }
}

/** 从 Markdown 提取几何结构线索，供绘图部门复用（跨部门协调） */
function extractVertexHints(markdown) {
  const s = String(markdown || '')
  const letters = new Set()
  for (const m of s.matchAll(/\$?\b([A-Z])(?:[A-Z0-9']{0,3})\b\$?/g)) {
    const L = m[1]
    if (/^[A-Z]$/.test(L)) letters.add(L)
  }
  const shape = (s.match(/四棱锥|三棱锥|棱柱|正方体|正四面体|菱形|等腰梯形|矩形|正方形|翻折|折起/) || [])[0] || ''
  const hingeMatch = s.match(/沿\s*\$?([A-Z])\s*([A-Z])\$?\s*(?:翻折|折起|为公共棱)/)
  const hinge = hingeMatch ? [hingeMatch[1], hingeMatch[2]] : null
  return { vertices: [...letters].slice(0, 8), shape, hinge }
}

export class MasterCommander {
  constructor({ ctx = {} } = {}) { this.ctx = ctx }

  async _execute(agentType, payload, execCtx = this.ctx, signal) {
    if (signal?.aborted) throw Object.assign(new Error('任务已被中止'), { code: 'ABORTED' })
    if (agentType === 'parse') {
      const { recomposeExamMarkdown } = await load('../paperTools/examMarkdownRecomposer.js')
      const r = await recomposeExamMarkdown(String(payload.ocrText || payload.problemText || ''), {
        title: payload.title, subject: '数学', grade: '高中',
      })
      const summary = await generateSummary(r.markdown, payload.answer, payload.caseId, signal)
      return { markdown: r.markdown, summary, ocrText: payload.ocrText || payload.problemText, answer: payload.answer }
    }
    if (agentType === 'layout') {
      // 跨部门继承：未显式给 markdown 时，沿用解析部门产出的 Markdown
      const md = String(payload.markdown || payload.sharedContext?.markdown || '')
      const draw = payload.sharedContext?.drawProduct
      const figures = payload.figures || (draw?.outputPath ? [{ id: 'auto', dataUrl: null, path: draw.outputPath }] : [])
      return { markdown: md, figures, layout: payload.layout || {} }
    }
    /**
     * ★ 前端所有重绘入口（Tiptap / 组卷 / 导出补图）共用的唯一执行器。
     * 每次执行都带独立 nonce，杜绝 aiCache 把上一版错误结构原样吐回；
     * QA 不通过时由 FixerAgent 带确定性断言结论重画，直到 PASS 或 CRITICAL。
     */
    if (agentType === 'figure') {
      const { specRedraw } = await load('../paperTools/figureSpecRedraw.js')
      const stem = String(payload.stem || payload.problemText || '')
      const imageBase64 = String(payload.imageBase64 || payload.subjectImage || '')
      const nonce = String(payload.nonce || `figure-${Date.now()}-${randomUUID().slice(0, 6)}`)
      const rd = await specRedraw({
        stem, caption: String(payload.caption || ''), imageBase64,
        mimeType: String(payload.mimeType || 'image/png'),
        feedback: String(payload.feedback || ''), nonce, maxTries: 1,
        overrides: payload.overrides || null,
        signal,
      })
      if (signal?.aborted) throw Object.assign(new Error('任务已被中止'), { code: 'ABORTED' })
      return {
        mode: 'spec', stem, dataUrl: rd.dataUrl, width: rd.width, height: rd.height,
        spec: rd.spec, warnings: rd.warnings || [],
        imageBase64, mimeType: String(payload.mimeType || 'image/png'), nonce,
        lastSpec: rd.spec,
      }
    }

    if (agentType === 'draw') {
      if (payload.mode === 'cv') {
        const { invokeTool } = await load('./toolRegistry.js')
        const r = await invokeTool('Tool_CleanAndOverlay', { subject_image: payload.subjectImage }, execCtx)
        return { mode: 'cv', subjectImage: payload.subjectImage, inputPath: payload.inputPath || null, outputPath: r.success ? r.data?.artifacts?.cleaned?.path : null }
      }
      // GGB：优先复用跨部门传入的结构线索
      const { invokeTool } = await load('./toolRegistry.js')
      const hint = payload.sharedContext?.vertexHints || null
      const hinge = hint?.hinge || ['A', 'C']
      const moving = hint?.hinge ? (hint.vertices.find((v) => !hint.hinge.includes(v)) || 'D') : 'D'
      const args = {
        subject: '数学', grade_level: '高中', title: payload.title || '翻折图', stem: String(payload.stem || payload.problemText || '').slice(0, 300),
        geometry_constraints: payload.geometry_constraints || {
          vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
          hinge,
          moving_points: [moving],
          moving_labels: { [moving]: "D'" },
          faces: { fixed: [['A', 'B', 'C']], moving: [hinge[0], hinge[1], moving] },
        },
        dynamic_params: { name: 'theta', min: 0, max: 90, step: 1, default: 45 },
        keyframes: [45, 60, 90],
      }
      const r = await invokeTool('Tool_MakeDynamicGGB', args, execCtx)
      const frames = r.success ? (r.data?.artifacts?.frames || []) : []
      const frame = frames.find((f) => Number(String(f.name).match(/frame_(\d+)/)?.[1]) === 45) || frames[0]
      let b64 = null
      // ★ 异步读取（原 readFileSync 会在大图时卡住整个事件循环）
      if (frame?.path) b64 = (await fs.promises.readFile(frame.path)).toString('base64')
      return { mode: 'ggb', stem: args.stem, ggbFrameBase64: b64, lastConstraints: args.geometry_constraints }
    }
    throw new Error(`未知智能体类型：${agentType}`)
  }

  /**
   * 统一入口：建任务 → 入并发闸门 → 执行。
   * 返回时任务一定已终结（success / critical / need_manual / timeout / aborted）。
   */
  /** 创建任务（立即对外可见，状态 queued），供同步/异步两条入口复用 */
  _createTask({ agentType, caseId, live }) {
    const taskId = `cmd_${Date.now().toString(36)}_${randomUUID().slice(0, 8)}`
    const task = {
      taskId, agentType, caseId,
      status: 'running', node: 'queued', attempt: 0, maxFix: MAX_FIX,
      startedAt: nowIso(), updatedAt: nowIso(), aborted: false,
      logs: [], thoughts: [], autoFixCount: 0,
      live: live || `${agentType}任务`,
    }
    tasks.set(taskId, task)
    metrics.total += 1
    return task
  }

  /**
   * 异步接单：立即返回 taskId，后台执行。
   * 管理端/看板用它，避免 HTTP 请求同步 await 导致连接与内存堆积。
   */
  async start({ agentType, payload = {}, expected = {}, caseId = '', onEvent, ctx, budgetMs }) {
    await ensureState()
    rollMetricsDate()
    const task = this._createTask({ agentType, caseId, live: payload.label })
    this.run({ agentType, payload, expected, caseId, onEvent, ctx, budgetMs, __task: task })
      .catch((e) => this._emit(task, onEvent, 'critical', `入队执行异常：${e?.message || e}`))
    return task.taskId
  }

  async run({ agentType, payload = {}, expected = {}, caseId = '', onEvent, ctx, budgetMs, __task }) {
    await ensureState()
    const execCtx = ctx || this.ctx
    rollMetricsDate()

    const task = __task || this._createTask({ agentType, caseId, live: payload.label })

    const deadline = makeDeadline(
      Number(budgetMs) || Number(payload.budgetMs) || DEFAULT_BUDGET_MS,
      `${agentType}/${task.taskId}`,
    )
    task.deadline = deadline

    try {
      return await pipelineLimit(() => this._runBody({ task, agentType, payload, expected, caseId, onEvent, execCtx, deadline }))
    } catch (e) {
      const timeout = e?.code === 'WALL_CLOCK_BUDGET_EXCEEDED'
      const infra = looksLikeInfraFailure(e?.message)
      const msg = timeout
        ? `WALL_CLOCK_TIMEOUT：${e.message}`
        : infra ? `NEED_HUMAN_INTERVENTION：基础设施故障 ${e?.message || e}` : `执行异常：${e?.message || e}`
      const status = timeout ? 'timeout' : (infra ? 'need_manual' : 'critical')
      this._emit(task, onEvent, status, msg)
      return this._finish(task, status, null, null, msg)
    } finally {
      deadline.clear()
      delete task.deadline
    }
  }

  async _runBody({ task, agentType, payload, expected, caseId, onEvent, execCtx, deadline }) {
    const emit = (node, message, extra = {}) => this._emit(task, onEvent, node, message, extra)
    const think = (p) => {
      task.thoughts.push({ at: nowIso(), ...p })
      try { onEvent?.({ taskId: task.taskId, ...p }) } catch { /* ignore */ }
    }
    const aborted = () => task.aborted || deadline.expired()
    const stop = (status, product, qa, error) => this._finish(task, status, product, qa, error)

    try {
      if (aborted()) return stop('aborted', null, null, '任务在排队阶段已被中止')
      task.node = 'execute'
      emit('execute', `执行智能体开始产出（${agentType}），剩余预算 ${Math.round(deadline.remaining() / 1000)}s`)

      const problemText = String(payload.problemText || payload.stem || payload.ocrText || payload.markdown || '')
      let product
      let qa = null
      try {
        product = await this._execute(agentType, payload, execCtx, deadline.signal)
      } catch (e) {
        // ★ 2026-12-04 P0 止血：执行期结构性异常必须进自愈回路，不得直接 critical。
        //   线上铁证：apexAt="A1" 报错后 5 次 Fixer 从未启动，最终由未验证的 2D 示意图入卷。
        if (e?.code === 'ABORTED' || aborted()) throw e
        if (looksLikeInfraFailure(e?.message)) throw e
        if (agentType === 'figure' && isExecValidationError(e?.message)) {
          const detail = String(e?.message || e).slice(0, 300)
          // Fixer 重画必需：stem / 参考图 / mime / caption 从 payload 透传
          product = {
            mode: 'spec',
            stem: String(payload.stem || payload.problemText || ''),
            imageBase64: String(payload.imageBase64 || payload.subjectImage || ''),
            mimeType: String(payload.mimeType || 'image/png'),
            caption: String(payload.caption || ''),
            spec: null,
            dataUrl: '',
            width: 0,
            height: 0,
            warnings: [],
            execError: detail,
          }
          qa = {
            verdict: 'FAIL',
            score: 0,
            issues: [{
              code: 'EXEC_VALIDATION_FAILED',
              label: '执行期结构校验失败',
              detail,
              fatal: true,
              fixHint: 'figure_qa_refix',
            }],
            report: `【QA 报告】case=${caseId || '-'} agent=figure verdict=FAIL\n  1. [EXEC_VALIDATION_FAILED] 执行期结构校验失败：${detail} → 修复策略:figure_qa_refix`,
          }
          think({ stage: 'thought', message: `执行期异常转 Fixer：${detail}` })
          emit('fix', `执行期异常转 Fixer 回路（不直接 critical）：${detail}`)
        } else {
          throw e
        }
      }
      if (aborted()) return stop('aborted', product, null, '执行结束时收到中止')

      if (!qa) {
        qa = await qaAgent.review({ agentType, product, expected, caseId, signal: deadline.signal })
        emit('qa', `QA 裁判审核 → ${qa.verdict}`, { verdict: qa.verdict, report: qa.report })
        if (qa.verdict === 'PASS') think({ stage: 'thought', message: '首版即通过质检，无瑕疵交付' })
      } else {
        emit('qa', `QA 裁判审核 → ${qa.verdict}`, { verdict: qa.verdict, report: qa.report })
      }

      // ★ 不可修复错误：立即挂起，绝不空跑 5 轮
      let blocker = qa.verdict === 'FAIL' ? unrecoverableIssue(qa.issues) : null
      if (blocker) {
        const msg = `NEED_HUMAN_INTERVENTION：${blocker.code} ${blocker.detail || ''}`.trim()
        emit('need_manual', `检测到不可修复错误 [${blocker.code}]，立即挂起，不进行任何空转重试`, { code: blocker.code })
        return stop('need_manual', product, qa, msg)
      }

      let fixAttempt = 0
      while (qa.verdict === 'FAIL' && fixAttempt < MAX_FIX) {
        if (aborted()) return stop('aborted', product, qa, '重试过程中收到中止')
        fixAttempt += 1
        task.attempt = fixAttempt
        think({ stage: 'thought', message: `第 ${fixAttempt} 次反思：${qa.issues.map((i) => i.label).join('、')}` })
        emit('fix', `第 ${fixAttempt}/${MAX_FIX} 次深修：${qa.issues.map((i) => i.code).join('；')}`)
        let fix
        try {
          fix = await new FixerAgent({ ctx: execCtx }).fix({
            agentType, product, issues: qa.issues, attempt: fixAttempt, expected,
            onThought: think, problemText, signal: deadline.signal,
          })
        } catch (e) {
          if (e?.needHuman || e?.code === 'NEED_HUMAN_INTERVENTION') {
            const msg = `NEED_HUMAN_INTERVENTION：${e.code || ''} ${e.message || ''}`.trim()
            emit('need_manual', `Fixer 判定不可修复（${e.message || e.code}），立即挂起`, { code: e.code })
            return stop('need_manual', product, qa, msg)
          }
          // ★ 2026-12-04 主脑接管 P0：单次修复失败 ≠ 任务失败。
          //   结构性错误（specRedraw 校验失败 / 渲染失败 / 模板表达不了）必须跑满 MAX_FIX 次，
          //   否则「5 次死磕」在第一次 Fixer 抛错时就被打穿（线上 18 题翻折卷的真实死因）。
          if (looksLikeInfraFailure(e?.message)) {
            const msg = `NEED_HUMAN_INTERVENTION：修复阶段基础设施故障 ${e?.message || e}`
            emit('need_manual', msg)
            return stop('need_manual', product, qa, msg)
          }
          emit('fix', `第 ${fixAttempt} 次修复未产出（${String(e?.message || e).slice(0, 140)}），继续重试`)
          think({ stage: 'thought', message: `第 ${fixAttempt} 次修复失败，继续下一轮：${String(e?.message || e).slice(0, 120)}` })
          continue
        }
        product = fix.product
        task.autoFixCount += 1
        metrics.autoFixCount += 1
        emit('fix', `修复动作：${fix.strategy}｜${fix.detail}`, { strategy: fix.strategy })
        if (aborted()) return stop('aborted', product, qa, '修复后收到中止')

        qa = await qaAgent.review({ agentType, product, expected, caseId, signal: deadline.signal })
        emit('qa', `第 ${fixAttempt} 次复审 → ${qa.verdict}`, { verdict: qa.verdict, report: qa.report })

        // 复审若变成“服务不可用”，同样立即挂起
        blocker = qa.verdict === 'FAIL' ? unrecoverableIssue(qa.issues) : null
        if (blocker) {
          const msg = `NEED_HUMAN_INTERVENTION：${blocker.code} ${blocker.detail || ''}`.trim()
          emit('need_manual', `复审发现不可修复错误 [${blocker.code}]，立即挂起`, { code: blocker.code })
          return stop('need_manual', product, qa, msg)
        }
      }

      if (qa.verdict === 'PASS') {
        try {
          const { saveMemory } = await load('./memoryBank.js')
          const params = agentType === 'draw'
            ? { constraints: product.lastConstraints || null, camera: product.lastCamera || null }
            : agentType === 'figure'
              ? { spec: product.lastSpec || null, visualQa: 'PASS' }
              : agentType === 'parse' ? { summary: product.summary } : { layout: product.layout }
          const mid = await saveMemory({ taskType: agentType, problemText, params: { ...params, fixAttempt }, qualityScore: 1.0 })
          if (mid) think({ stage: 'memory_save', message: `已沉淀记忆 ${String(mid).slice(0, 8)}（修复 ${fixAttempt} 次后达标）` })
        } catch { /* 记忆写入失败不影响交付 */ }
        return stop('success', product, qa)
      }

      const msg = `CRITICAL_ERROR：${agentType} 经 ${MAX_FIX} 次深修仍未达标，任务已挂起，需人工介入`
      emit('critical', msg, { report: qa.report })
      return stop('critical', product, qa, msg)
    } catch (e) {
      if (e?.code === 'ABORTED' || aborted()) {
        return stop('aborted', null, null, '任务被墙钟预算/人工中止')
      }
      // 基础设施故障（浏览器缺失 / 服务不可用 / 网络不可达）重试无意义 → 立即挂起
      const infra = looksLikeInfraFailure(e?.message)
      const msg = infra
        ? `NEED_HUMAN_INTERVENTION：基础设施故障 ${e?.message || e}`
        : (e?.critical ? `CRITICAL_ERROR：${e.message}` : `执行异常：${e?.message || e}`)
      emit(infra ? 'need_manual' : 'critical', msg)
      return stop(infra ? 'need_manual' : 'critical', null, null, msg)
    }
  }

  /**
   * 跨部门串行流水线：解析 → 绘图 → 排版
   * 前一环节的产物/结构线索自动作为后一环节上下文。
   */
  async runPipeline({ stages = [], caseId = '', onEvent, ctx }) {
    const execCtx = ctx || this.ctx
    const results = []
    const sharedContext = {}
    for (const st of stages) {
      if (st.skip) { results.push({ agentType: st.agentType, status: 'skipped' }); continue }
      const payload = { ...(st.payload || {}), sharedContext, caseId }
      const r = await this.run({ agentType: st.agentType, payload, expected: st.expected || {}, caseId, onEvent, ctx: execCtx })
      results.push(r)
      if (r.status !== 'success') return { status: r.status, results, sharedContext, failedAt: st.agentType }
      if (st.agentType === 'parse' && r.product?.markdown) {
        sharedContext.markdown = r.product.markdown
        sharedContext.summary = r.product.summary
        sharedContext.vertexHints = extractVertexHints(r.product.markdown)
      }
      if (st.agentType === 'draw' && r.product) sharedContext.drawProduct = r.product
    }
    return { status: 'success', results, sharedContext }
  }

  _emit(task, onEvent, node, message, extra = {}) {
    task.node = node
    task.updatedAt = nowIso()
    task.logs.push({ at: nowIso(), node, message, ...extra })
    try { onEvent?.({ taskId: task.taskId, node, message, ...extra }) } catch { /* ignore */ }
  }

  _finish(task, status, product, qa = null, error = null) {
    task.status = status
    task.node = status === 'success' ? 'done' : status
    task.updatedAt = nowIso(); task.finishedAt = nowIso()
    task.product = product
    task.qaReport = qa?.report || null
    task.qaVerdict = qa?.verdict || null
    task.error = error
    if (status === 'success') metrics.success += 1
    if (status === 'critical') { metrics.critical += 1; metrics.needManual += 1 }
    if (status === 'need_manual') metrics.needManual += 1
    if (status === 'timeout') metrics.timeout += 1
    saveMetrics(); saveTasks()
    if (tasks.size > 200) tasks.delete([...tasks.keys()][0])
    return { taskId: task.taskId, agentType: task.agentType, status, product, qa, error }
  }

  abort(taskId) {
    const t = tasks.get(taskId)
    if (!t) return false
    if (t.status === 'running') {
      t.aborted = true
      t.logs.push({ at: nowIso(), node: 'abort', message: '收到强制终止指令，正在掐断底层请求' })
      try { t.deadline?.controller?.abort(new Error('ABORTED_BY_ADMIN')) } catch { /* ignore */ }
    }
    return true
  }

  /** 单任务详情（含产物，供 202 异步轮询） */
  getTask(taskId) {
    const t = tasks.get(taskId)
    if (!t) return null
    return {
      taskId: t.taskId, agentType: t.agentType, caseId: t.caseId, status: t.status, node: t.node,
      attempt: t.attempt, maxFix: t.maxFix, autoFixCount: t.autoFixCount,
      startedAt: t.startedAt, updatedAt: t.updatedAt, qaVerdict: t.qaVerdict,
      error: t.error, qaReport: t.qaReport || null,
      logs: (t.logs || []).slice(-40), thoughts: (t.thoughts || []).slice(-20),
      product: t.product || null,
      qa: t.qaVerdict ? { verdict: t.qaVerdict, report: t.qaReport } : null,
    }
  }

  getTasks(limit = 50) {
    return [...tasks.values()]
      .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
      .slice(0, limit)
      .map((t) => ({
        taskId: t.taskId, agentType: t.agentType, caseId: t.caseId,
        status: t.status, node: t.node, attempt: t.attempt, maxFix: t.maxFix,
        autoFixCount: t.autoFixCount, live: t.live,
        startedAt: t.startedAt, updatedAt: t.updatedAt,
        qaVerdict: t.qaVerdict, error: t.error,
        logs: (t.logs || []).slice(-12),
        thoughts: (t.thoughts || []).slice(-12),
      }))
  }

  getMetrics() {
    rollMetricsDate()
    const deliveryRate = metrics.total ? Math.round((metrics.success / metrics.total) * 100) : 0
    return {
      date: metrics.date, totalTasks: metrics.total, success: metrics.success,
      needManual: metrics.needManual, critical: metrics.critical || 0,
      timeout: metrics.timeout || 0,
      autoFixCount: metrics.autoFixCount, deliveryRate,
      running: [...tasks.values()].filter((t) => t.status === 'running').length,
      queue: gateStats(),
    }
  }
}

export const commander = new MasterCommander()
export default MasterCommander
