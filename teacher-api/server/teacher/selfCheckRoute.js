/**
 * selfCheckRoute.js —— 教师端「智能体自检与自愈」可视化入口
 * ------------------------------------------------------------------
 * 前端点一次按钮，跑一遍真实流水线：执行 → QA →（失败）Fixer → 复审 → 交付/CRITICAL
 * 全程以 SSE 推给前端，思考流与自愈卡都来自真实事件，不是前端造的假动画。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { commander } from '../agent/MasterCommander.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

function datasetPaths() {
  return [
    process.env.GOLDEN_DATASET_PATH,
    '/var/teacher-api/_eval/golden_dataset/questions.json',
    path.resolve(__dirname, '../../../_eval/golden_dataset/questions.json'),
    path.resolve(__dirname, '../../../../_eval/golden_dataset/questions.json'),
  ].filter(Boolean)
}

function loadCases() {
  for (const p of datasetPaths()) {
    try {
      if (!fs.existsSync(p)) continue
      const arr = JSON.parse(fs.readFileSync(p, 'utf8'))
      return arr.map((q) => ({
        caseId: q.case_id,
        category: q.category,
        note: q.note,
        questionType: q.question_type,
        hasFigure: !!q.has_figure,
        isChoice: !!q.is_choice,
        optionCount: (q.options || []).length,
        ocrText: q.ocr_text,
        answer: q.answer,
        expect: q.expect || {},
      }))
    } catch { /* 换下一个路径 */ }
  }
  return []
}

function sse(res, payload) {
  try { res.write(`data: ${JSON.stringify(payload)}\n\n`) } catch { /* client gone */ }
}

export function registerSelfCheckRoutes(app) {
  app.get('/api/teacher/selfcheck/cases', (req, res) => {
    try {
      const cases = loadCases()
      return res.status(200).json({
        success: true,
        count: cases.length,
        cases: cases.map(({ caseId, category, note, questionType, hasFigure, isChoice, optionCount }) => ({
          caseId, category, note, questionType, hasFigure, isChoice, optionCount,
        })),
      })
    } catch (e) {
      return res.status(500).json({ success: false, message: String(e?.message || e) })
    }
  })

  app.post('/api/teacher/selfcheck/stream', async (req, res) => {
    const userId = req.identity?.id || req.identity?.userId || ''
    if (!userId) return res.status(401).json({ success: false, message: '未登录' })

    res.status(200)
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    if (res.flushHeaders) res.flushHeaders()

    const caseId = String(req.body?.caseId || 'g02')
    const cases = loadCases()
    const q = cases.find((x) => x.caseId === caseId)
    if (!q) {
      sse(res, { type: 'error', node: 'error', message: `未找到用例 ${caseId}` })
      return res.end()
    }

    const started = Date.now()
    let seq = 0
    const push = (p) => sse(res, { seq: ++seq, at: new Date().toISOString(), ...p })

    push({ type: 'start', node: 'start', caseId, message: `开始自检：${q.note || q.caseId}`, case: { caseId: q.caseId, note: q.note, category: q.category } })

    const ctx = {
      userId,
      traceId: `selfcheck_${Date.now()}`,
      artifactDir: '/var/teacher-api/artifacts/agent',
      stepResults: {},
    }

    try {
      const out = await commander.runPipeline({
        caseId,
        ctx,
        stages: [
          {
            agentType: 'parse',
            payload: { ocrText: q.ocrText, answer: q.answer, title: q.note || `用例 ${caseId}`, caseId },
            expected: {
              required_options: q.isChoice ? Array.from({ length: Math.max(4, q.optionCount) }, (_, i) => String.fromCharCode(65 + i)) : [],
              require_summary: true,
            },
          },
          {
            agentType: 'layout',
            payload: {},
            expected: { require_answer_space: true },
          },
        ],
        onEvent: (p) => {
          // 主脑事件 → 前端事件（qa/fix/critical 是自愈卡的数据源）
          push({
            type: p.node === 'qa' ? 'qa' : p.node === 'fix' ? 'fix' : p.node === 'critical' ? 'critical' : 'stage',
            node: p.node,
            taskId: p.taskId,
            message: p.message || '',
            verdict: p.verdict || null,
            report: p.report || null,
            strategy: p.strategy || null,
            stage: p.stage || null,
          })
        },
      })

      const summary = {
        type: 'final',
        node: out.status === 'success' ? 'done' : out.status,
        status: out.status,
        elapsed_ms: Date.now() - started,
        failedAt: out.failedAt || null,
        taskId: out.results?.[out.results.length - 1]?.taskId || null,
        message: out.status === 'success'
          ? '全流程通过质检，已交付'
          : out.status === 'critical'
            ? '经多次修复仍未达标，需人工介入'
            : '流程中止',
      }
      push(summary)
      return res.end()
    } catch (e) {
      push({ type: 'critical', node: 'critical', message: `自检异常：${String(e?.message || e)}` })
      return res.end()
    }
  })
}
