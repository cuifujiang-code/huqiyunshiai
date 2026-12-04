/**
 * 管理员质量看板 API
 *
 * GET /api/admin/quality-report  读取黄金测试集最近一次裸考结果（需管理员权限）
 *
 * 数据源：_eval/golden_dataset/last_eval_result.json（由 _eval/run_golden_eval.mjs 生成）
 * 设计：只读文件，不触发评测；评测由运维手动/定时跑，避免后台管理页拖垮服务。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isAdminRequest } from './adminRiskStore.js'
import { commander } from '../agent/MasterCommander.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

/** 异步 pipeline 结果表（容量有限，避免内存泄漏） */
const pipelineRuns = new Map()

/** 多候选路径探测：兼容本地 E:/华祺云师AI/_eval 与生产 /var/teacher-api/_eval */
function resolveResultPath() {
  const cands = [
    process.env.GOLDEN_EVAL_RESULT,
    '/var/teacher-api/_eval/golden_dataset/last_eval_result.json',
    path.resolve(__dirname, '../../../../_eval/golden_dataset/last_eval_result.json'), // 本地
    path.resolve(__dirname, '../../../_eval/golden_dataset/last_eval_result.json'),
  ].filter(Boolean)
  for (const p of cands) {
    try { if (fs.existsSync(p)) return p } catch { /* ignore */ }
  }
  return null
}

/** 指挥官跑批结果（优先级高于裸考） */
function resolveCommanderPath() {
  const cands = [
    '/var/teacher-api/_eval/golden_dataset/last_commander_eval.json',
    path.resolve(__dirname, '../../../../_eval/golden_dataset/last_commander_eval.json'),
    path.resolve(__dirname, '../../../_eval/golden_dataset/last_commander_eval.json'),
  ]
  for (const p of cands) {
    try { if (fs.existsSync(p)) return p } catch { /* ignore */ }
  }
  return null
}

/** 把指挥官结果转换成看板统一结构 */
function adaptCommanderResult(data) {
  const rows = (data.rows || []).map((r) => {
    const ok = (v) => (v && v.status === 'skip') ? 'skip' : (v ? v.ok === true : null)
    return {
      case_id: r.case_id,
      category: r.category,
      parse: ok(r.parse),
      layout: ok(r.layout),
      draw: ok(r.draw),
      parse_checks: r.parse?.ok === false ? [{ key: 'qa', label: 'QA 未通过', pass: false, detail: r.parse?.status || '' }] : [],
      layout_checks: r.layout?.ok === false ? [{ key: 'qa', label: 'QA 未通过', pass: false, detail: r.layout?.status || '' }] : [],
      draw_checks: r.draw?.ok === false ? [{ key: 'qa', label: 'QA 未通过', pass: false, detail: r.draw?.status || r.draw?.mode || '' }] : [],
    }
  })
  const rate = (k) => {
    const valid = rows.filter((r) => r[k] !== null && r[k] !== 'skip')
    const pass = valid.filter((r) => r[k] === true).length
    return { pass, total: valid.length, pct: valid.length ? Math.round((pass / valid.length) * 100) : null }
  }
  const overallPass = rows.filter((r) => r.parse === true && r.layout === true && (r.draw === null || r.draw === 'skip' || r.draw === true)).length
  return {
    generated_at: data.at || null,
    total_cases: rows.length,
    overall_pass: overallPass,
    parse: rate('parse'), layout: rate('layout'), draw: rate('draw'),
    rows,
    mode: 'commander',
  }
}

export function registerAdminQualityRoutes(app) {
  // ── 总指挥官：实时任务总线 ──
  app.get('/api/admin/commander/tasks', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) return res.status(403).json({ success: false, message: '无权限' })
      return res.status(200).json({ success: true, tasks: commander.getTasks(Number(req.query.limit) || 50) })
    } catch (e) { return res.status(500).json({ success: false, message: String(e?.message || e) }) }
  })

  app.get('/api/admin/commander/metrics', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) return res.status(403).json({ success: false, message: '无权限' })
      return res.status(200).json({ success: true, metrics: commander.getMetrics() })
    } catch (e) { return res.status(500).json({ success: false, message: String(e?.message || e) }) }
  })

  // 记忆库概览（终身学习记忆库）
  app.get('/api/admin/commander/memory', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) return res.status(403).json({ success: false, message: '无权限' })
      const { memoryStats } = await import('../agent/memoryBank.js')
      return res.status(200).json({ success: true, memory: await memoryStats() })
    } catch (e) { return res.status(500).json({ success: false, message: String(e?.message || e) }) }
  })

  // 跨部门串行流水线：解析 → 绘图 → 排版（前一环节线索自动传给后一环节）
  app.post('/api/agent/commander/pipeline', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {}
      const stages = Array.isArray(body.stages) ? body.stages : []
      if (!stages.length) return res.status(400).json({ success: false, message: '缺 stages' })
      const userId = req.identity?.id || req.identity?.userId || ''
      if (!userId) return res.status(401).json({ success: false, message: '未登录' })
      // ★ 2026-12-04 P0：不再在 HTTP 请求里同步 await 整条流水线，
      //   立即返回 pipelineId，后台执行，调用方轮询结果。避免长连接堆积与 OOM。
      const pipelineId = `pipe_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
      pipelineRuns.set(pipelineId, {
        pipelineId, status: 'running', caseId: String(body.caseId || ''),
        startedAt: new Date().toISOString(), results: [], sharedContext: {},
      })
      if (pipelineRuns.size > 40) pipelineRuns.delete([...pipelineRuns.keys()][0])
      commander.runPipeline({
        stages,
        caseId: String(body.caseId || ''),
        ctx: { userId, traceId: `pipe-${Date.now()}`, artifactDir: '/var/teacher-api/artifacts/agent', stepResults: {} },
      }).then((out) => {
        pipelineRuns.set(pipelineId, { ...pipelineRuns.get(pipelineId), ...out, status: out.status, finishedAt: new Date().toISOString() })
      }).catch((e) => {
        pipelineRuns.set(pipelineId, { ...pipelineRuns.get(pipelineId), status: 'critical', error: String(e?.message || e), finishedAt: new Date().toISOString() })
      })
      return res.status(202).json({
        success: true, accepted: true, pipelineId,
        message: '流水线已入队，请轮询 /api/admin/commander/pipeline/:pipelineId',
      })
    } catch (e) { return res.status(500).json({ success: false, message: String(e?.message || e) }) }
  })

  // 单任务详情（含产物），供 202 异步轮询
  app.get('/api/admin/commander/task/:taskId', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) return res.status(403).json({ success: false, message: '无权限' })
      const t = commander.getTask(String(req.params.taskId || ''))
      if (!t) return res.status(404).json({ success: false, message: '任务不存在或已过期' })
      return res.status(200).json({ success: true, task: t })
    } catch (e) { return res.status(500).json({ success: false, message: String(e?.message || e) }) }
  })

  // 并发闸门实时状态
  app.get('/api/admin/commander/queue', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) return res.status(403).json({ success: false, message: '无权限' })
      return res.status(200).json({ success: true, queue: commander.getMetrics().queue })
    } catch (e) { return res.status(500).json({ success: false, message: String(e?.message || e) }) }
  })

  // 异步 pipeline 结果查询
  app.get('/api/admin/commander/pipeline/:pipelineId', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) return res.status(403).json({ success: false, message: '无权限' })
      const r = pipelineRuns.get(String(req.params.pipelineId || ''))
      if (!r) return res.status(404).json({ success: false, message: '流水线不存在或已过期' })
      return res.status(200).json({ success: true, ...r })
    } catch (e) { return res.status(500).json({ success: false, message: String(e?.message || e) }) }
  })

  app.post('/api/admin/commander/abort', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) return res.status(403).json({ success: false, message: '无权限' })
      const taskId = String(req.body?.taskId || '')
      if (!taskId) return res.status(400).json({ success: false, message: '缺 taskId' })
      return res.status(200).json({ success: true, aborted: commander.abort(taskId) })
    } catch (e) { return res.status(500).json({ success: false, message: String(e?.message || e) }) }
  })

  // ── 总指挥官：统一接单（教师/管理员） ──
  app.post('/api/agent/commander/run', async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {}
      const agentType = String(body.agentType || '')
      if (!['parse', 'layout', 'draw', 'figure'].includes(agentType)) {
        return res.status(400).json({ success: false, message: 'agentType 必须是 parse|layout|draw|figure' })
      }
      const userId = req.identity?.id || req.identity?.userId || ''
      if (!userId) return res.status(401).json({ success: false, message: '未登录' })
      // ★ 2026-12-04 P0：异步接单。全局并发闸门（默认 3）+ 6 分钟墙钟预算，
      //   超时用 AbortController 真杀底层 fetch，绝不把请求线程挂死在这里。
      const budgetMs = Number(body.budgetMs) || undefined
      const taskId = await commander.start({
        agentType,
        payload: body.payload || {},
        expected: body.expected || {},
        caseId: String(body.caseId || ''),
        budgetMs,
        ctx: { userId, traceId: `cmd-${Date.now()}`, artifactDir: '/var/teacher-api/artifacts/agent', stepResults: {} },
      })
      return res.status(202).json({
        success: true, accepted: true, taskId,
        message: '任务已入队（并发上限 3），请轮询 /api/admin/commander/task/:taskId',
      })
    } catch (e) {
      return res.status(500).json({ success: false, message: String(e?.message || e) })
    }
  })

  app.get('/api/admin/quality-report', async (req, res) => {
    try {
      if (!(await isAdminRequest(req))) {
        return res.status(403).json({ success: false, message: '无质量看板权限（需管理员登录态或 Admin Token）' })
      }
      // 优先展示「指挥官跑批」结果（达标数据），没有再退回裸考结果
      const cp = resolveCommanderPath()
      if (cp) {
        const data = adaptCommanderResult(JSON.parse(fs.readFileSync(cp, 'utf8')))
        return res.status(200).json({
          success: true, available: true, source: cp, mode: 'commander',
          generated_at: data.generated_at,
          total_cases: data.total_cases,
          overall_pass: data.overall_pass,
          agents: { parse: data.parse, layout: data.layout, draw: data.draw },
          rows: data.rows,
        })
      }
      const p = resolveResultPath()
      if (!p) {
        return res.status(200).json({
          success: true, available: false,
          message: '尚未跑过黄金测试集。请在服务器执行：node /var/teacher-api/_eval/run_golden_eval.mjs',
        })
      }
      const raw = fs.readFileSync(p, 'utf8')
      const data = JSON.parse(raw)
      return res.status(200).json({
        success: true,
        available: true,
        source: p,
        mode: 'bare',
        generated_at: data.generated_at || null,
        total_cases: data.total_cases || 0,
        overall_pass: data.overall_pass || 0,
        agents: { parse: data.parse || {}, layout: data.layout || {}, draw: data.draw || {} },
        rows: data.rows || [],
      })
    } catch (e) {
      console.error('[admin-quality]', e?.message || e)
      return res.status(500).json({ success: false, message: '读取评测结果失败：' + (e?.message || '未知错误') })
    }
  })
}

export default { registerAdminQualityRoutes }
