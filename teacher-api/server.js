
import { createRequire } from "module"
const require = createRequire(import.meta.url)
const WebSocket = require("ws")
globalThis.WebSocket = WebSocket

/**
 * Express entry for Tencent Cloud
 * 零通配符、零 apiRouter 依赖 — 每个 handler 独立 try-catch 导入
 * 导入失败的 handler → 返回 503，不影响其他路由
 */
import './server/applyUrlShim.js'
import express from 'express'
import dotenv from 'dotenv'
import { requestContext as wbRequestContext } from './server/storageLocal.js'
import { handleTeacherApi } from './api/teacherApiHandler.js'
import { createServer } from 'http'
import { registerBookImportRoutes } from './server/teacher/bookImportRoute.js'
import { registerQuotaRoutes } from './server/teacher/quotaRoute.js'
import { registerPaymentRoutes } from './server/teacher/paymentRoute.js'
import { registerWalletRoutes } from './server/teacher/walletRoute.js'
import { banGuard } from './server/teacher/adminRiskStore.js'
import { globalIdentityGuard } from './server/teacher/identityMiddleware.js'
import { registerAdminRiskRoutes } from './server/teacher/adminRiskRoute.js'
import { registerAdminQualityRoutes } from './server/teacher/adminQualityRoute.js'
import { registerSelfCheckRoutes } from './server/teacher/selfCheckRoute.js'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'

const __dirname = dirname(fileURLToPath(import.meta.url))
const rootEnvLocal = join(__dirname, '..', '.env.local')

dotenv.config({ path: rootEnvLocal, override: true })
dotenv.config({ path: '.env.local', override: true })
dotenv.config()

const app = express()

// ★ 支付回调验签需要原始报文；verify 保存原文，不影响正常解析
const captureRawBody = (req, _res, buf) => {
  if (buf && buf.length) req.rawBody = buf.toString('utf8')
}
app.use(express.json({ limit: '100mb', verify: captureRawBody }))
app.use(express.raw({ limit: '100mb', type: 'application/octet-stream', verify: captureRawBody }))
app.use(express.text({ limit: '100mb', verify: captureRawBody }))
app.use(express.urlencoded({ extended: true, limit: '100mb', verify: captureRawBody }))

// ─── 请求上下文（AsyncLocalStorage）───
// 让深层调用（createPaper → uploadPaperFile）无需逐层传 req，
// 也能生成「用户实际访问域名 + 协议」的正确 HTTPS 绝对地址，
// 避免 http 混合内容被浏览器拦截、以及换域名后 URL 失效。
app.use((req, res, next) => {
  wbRequestContext.run(req, () => next())
})


// CORS
app.use((req, res, next) => {
  const origin = req.headers.origin
  const allowedOrigins = (process.env.TEACHER_API_ALLOWED_ORIGINS
    || 'https://huqiyunshiai.online,https://www.huqiyunshiai.online,https://api.huqiyunshiai.online,http://localhost:5173,http://127.0.0.1:5173'
  ).split(',').map(s => s.trim()).filter(Boolean)

  let allowOrigin = allowedOrigins[0] || '*'
  if (origin && allowedOrigins.includes(origin)) allowOrigin = origin
  if (origin && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) allowOrigin = origin

  res.setHeader('Access-Control-Allow-Origin', allowOrigin)
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-resource-meta, x-wallet-ref, x-admin-token, x-decompose-process-secret, x-batch-worker-secret, x-ai-orchestrate-secret')
  if (req.method === 'OPTIONS') { res.status(204).end(); return }
  next()
})

// ─── 作者题库图片静态映射（/uploads/author_bank/<file> → /var/teacher-api/uploads/author_bank/<file>）───
app.use('/uploads', express.static(process.env.UPLOADS_ROOT || '/var/teacher-api/uploads', {
  index: false,
  fallthrough: true,
  maxAge: '30d',
  setHeaders: (res) => { res.setHeader('Cache-Control', 'public, max-age=2592000') },
}))

// ─── 全局身份收口：Bearer Token 是唯一权威身份（放在 banGuard 之前）───
app.use(globalIdentityGuard)

// ─── 全局风控：封禁用户所有 API 一律 403（登录/上传/下载/钱包全覆盖）───
app.use(banGuard)

// ─── 安全导入每个 handler（失败 = stub 503） ───
async function safeImport(importPath, label) {
  try {
    const mod = await import(importPath)
    console.log('[server] ✓ Loaded:', label)
    return mod.default || mod
  } catch (err) {
    console.error('[server] ✗ Failed to load:', label, '-', String(err.message || err))
    if (err?.stack) console.error(err.stack.split('\n').slice(0, 4).join('\n'))
    return (req, res) => {
      res.status(503).json({ success: false, message: 'Handler not available: ' + label })
    }
  }
}

// ─── 顺序加载所有 handler ───
const batchRouter = await safeImport('./api/batch/[...path].js', 'batch catch-all')
const batchHealth = await safeImport('./api/batch/health.js', 'batch/health')
const teacherCatchAll = await safeImport('./api/teacher/[...path].js', 'teacher catch-all')
const teacherQuestionsList = await safeImport('./api/teacher/questions.js', 'teacher/questions')
const teacherQuestionsImport = await safeImport('./api/teacher/questions/import.js', 'teacher/questions/import')
const teacherQuestionVersions = await safeImport('./api/teacher/questions/[id]/versions.js', 'teacher/questions/[id]/versions')
const teacherQuestionVersionRestore = await safeImport('./api/teacher/questions/[id]/versions/restore.js', 'teacher/questions/[id]/versions/restore')
const teacherQuestionsById = await safeImport('./api/teacher/questions/[id].js', 'teacher/questions/[id]')
const decomposeSubmit = await safeImport('./api/decompose-submit.js', 'decompose-submit')
const decomposeStatus = await safeImport('./api/decompose-status.js', 'decompose-status')
const decomposeTasks = await safeImport('./api/decompose-tasks.js', 'decompose-tasks')
const decomposeProcess = await safeImport('./api/decompose-process.js', 'decompose-process')
const debugTasks = await safeImport('./api/debug-tasks.js', 'debug-tasks')
const aiOrchestrate = await safeImport('./api/ai/orchestrate.js', 'ai/orchestrate')
const photoSearch = await safeImport('./api/student/photo-search.js', 'student/photo-search')
const diagnosisHandler = await safeImport('./api/diagnosis/index.js', 'diagnosis')
const paperToolsHandler = await safeImport('./api/paper-tools/index.js', 'paper-tools')
const paperRenderHandler = await safeImport('./api/paper/render.js', 'paper/render')
const paperDiagnoseHandler = await safeImport('./api/paper/diagnose.js', 'paper/diagnose')
const paperDiagnoseEvalHandler = await safeImport('./api/paper/diagnoseEval.js', 'paper/diagnose/eval')
const volunteerApi = await safeImport('./server/batch/volunteerApi.js', 'volunteer')
// 教育规划 / 家长绑定（原只在 apiRouter 注册，Express 直注册模式缺失 → 线上 404）
const educationPlanningHandler = await safeImport('./server/batch/educationPlanningApi.js', 'education-planning')
const handwritingHandout = await safeImport('./api/ocr/handwriting-to-handout.js', 'ocr/handwriting-to-handout')
const handwritingBook = await safeImport('./api/ocr/handwriting-to-book.js', 'ocr/handwriting-to-book')
const handoutOcrProcess = await safeImport('./api/handouts/ocr-process.js', 'handouts/ocr-process')
// book-specific routes (Vercel file-system routing → Express explicit routes)
const bookDocxImport = await safeImport('./api/teacher/book/docx-import.js', 'book/docx-import')
const bookDocxClean = await safeImport('./api/teacher/book/docx-clean-chapters.js', 'book/docx-clean-chapters')
const bookSmartGenerate = await safeImport('./api/teacher/book/smart-generate.js', 'book/smart-generate')
const bookExportPdf = await safeImport('./api/teacher/book/export-pdf.js', 'book/export-pdf')
const catalogRouter = await safeImport('./api/catalog/[...path].js', 'catalog catch-all')
const paperRouteMod = await safeImport('./server/paperRoute.js', 'paperRoute')
const studentRouteMod = await safeImport('./server/studentRoute.js', 'student routes')
const paperAnalysisExportMod = await safeImport('./server/student/paperAnalysisExportRoute.js', 'paperAnalysisExport')
// 本地认证（替代 Supabase Auth）
const authHandler = await safeImport('./api/auth/index.js', 'auth')
const authorBankHandler = await safeImport('./server/authorBankRoute.js', 'author-bank')

// ─── 注册路由 ───

// GET /api 与根路径（Nginx 健康检查、apiRoot 自检）
const healthPayload = () => ({
  status: 'ok',
  service: 'teacher-api',
  timestamp: new Date().toISOString(),
})
app.get('/api', (req, res) => {
  res.json(healthPayload())
})
app.get('/', (req, res) => {
  res.json(healthPayload())
})

// batch/* — single handler handles all sub-routes via req.query.path
// ─── 本地认证（替代 Supabase Auth）───
app.all(/^\/api\/auth(\/.*)?$/, authHandler)

// ─── 作者题库只读 API（登录用户可读）───
app.all(/^\/api\/author-bank(\/.*)?$/, authorBankHandler)

app.all('/api/batch/upload', batchRouter)
app.all('/api/batch/start', batchRouter)
app.all('/api/batch/progress', batchRouter)
app.all('/api/batch/health', batchHealth)
app.all('/api/batch/worker', batchRouter)
app.all('/api/batch/auto-retry', batchRouter)
app.all('/api/batch/results', batchRouter)
app.all('/api/batch/debug', batchRouter)

// teacher（显式 questions → 独立 book 路由 → catch-all 兜底）
app.all('/api/teacher/questions/import', teacherQuestionsImport)
const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

// ─── teacher/questions 路由分发（统一入口）───
// 背景：Express 按注册顺序匹配。若把 '/api/teacher/questions/:id' 单独注册，
// 它会把 questions/topics、questions/stats、questions/ocr-correct、
// questions/upload-image、questions/ai/batch-analysis 等子路径误当成题目 id，
// 表现为接口返回"缺少题目 id"。
app.all(/^\/api\/diagnosis(\/.*)?$/, diagnosisHandler)
app.all(/^\/api\/paper-tools(\/.*)?$/, paperToolsHandler)
// P0-1 IR → DOCX（复用 W 的 pandoc 渲染器 report-docx 服务；无本地路径依赖）
app.all(/^\/api\/paper\/render(\/health)?$/, paperRenderHandler)
// P0-3 逐题诊断（题干+标准答案+学生过程 → correct/error_cause/basis/confidence）
app.all('/api/paper/diagnose', paperDiagnoseHandler)
app.all('/api/paper/diagnose/eval', paperDiagnoseEvalHandler)

// ─── 教辅排版工作台：Tiptap HTML → 高保真 A4 PDF ───
app.all('/api/teacher/handout-studio/pdf', async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method not allowed' })
  }
  try {
    const { generateHandoutPdf } = await import('./server/paperTools/handoutStudioPdf.js')
    const body = req.body || {}
    if (!body.html || String(body.html).trim().length < 20) {
      return res.status(400).json({ success: false, message: '正文为空，无法导出' })
    }
    const buf = await generateHandoutPdf({
      html: body.html,
      title: body.title,
      template: body.template === 'exam' ? 'exam' : 'handout',
    })
    const name = encodeURIComponent(`${body.title || '讲义'}.pdf`)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="handout.pdf"; filename*=UTF-8''${name}`)
    res.setHeader('Content-Length', String(buf.length))
    return res.status(200).send(buf)
  } catch (e) {
    console.error('[handout-studio] 导出失败', e?.message || e)
    return res.status(500).json({ success: false, message: e?.message || '导出失败' })
  }
})
app.all(/^\/api\/teacher\/questions(\/.*)?$/, async (req, res, next) => {
  // ─── teacher/questions 统一分发 ───
  // 背景：Express 按注册顺序匹配，若单独注册 '/api/teacher/questions/:id'，
  // 会把 questions/topics、questions/stats、questions/ocr-correct、
  // questions/upload-image、questions/ai/batch-analysis 等子路径误当成题目 id
  // （表现为"缺少题目 id"）。这里统一接管全部形态。
  const raw = req.originalUrl || req.url || ''
  const rest = raw.replace(/^\/api\/teacher\/questions/, '').replace(/^\/+/, '').split('?')[0].replace(/\/+$/, '')
  const seg = rest ? ['questions', ...rest.split('/').filter(Boolean)] : ['questions']
  // 补齐 query string（teacherId 等参数靠它）
  const qi = raw.indexOf('?')
  if (qi >= 0) {
    for (const kv of raw.slice(qi + 1).split('&')) {
      if (!kv) continue
      const eq = kv.indexOf('=')
      const k = eq >= 0 ? decodeURIComponent(kv.slice(0, eq)) : decodeURIComponent(kv)
      const v = eq >= 0 ? decodeURIComponent(kv.slice(eq + 1).replace(/\+/g, ' ')) : ''
      if (k && req.query[k] === undefined) req.query[k] = v
    }
  }
  try {
    await handleTeacherApi(req, res, seg)
  } catch (err) {
    next(err)
  }
})
// book 独立路由（必须放在 catch-all middleware 之前）
registerQuotaRoutes(app)
registerPaymentRoutes(app)
registerWalletRoutes(app)
registerAdminRiskRoutes(app)
registerAdminQualityRoutes(app)
registerSelfCheckRoutes(app)
registerBookImportRoutes(app)
app.all('/api/teacher/book/docx-import', bookDocxImport)
app.all('/api/teacher/book/docx-clean-chapters', bookDocxClean)
app.all('/api/teacher/book/smart-generate', bookSmartGenerate)
app.all('/api/teacher/book/export-pdf', bookExportPdf)  // 统一别名：/api/teacher/books/export-pdf（teacherApiHandler）↔ /api/teacher/book/export-pdf
app.use((req, res, next) => {
  const p = req.path || ''
  if (!p.startsWith('/api/teacher/')) return next()
  if (p === '/api/teacher/questions' || p.startsWith('/api/teacher/questions/')) return next()
  if (p.startsWith('/api/teacher/book/')) return next()  // book 路由已显式处理
  return teacherCatchAll(req, res)
})

// decompose-*
app.all('/api/decompose-submit', decomposeSubmit)
app.all('/api/decompose-status', decomposeStatus)
app.all('/api/decompose-tasks', decomposeTasks)
app.all('/api/decompose-process', decomposeProcess)
app.all('/api/debug-tasks', debugTasks)

// catalog
app.use((req, res, next) => {
  if (!req.path.startsWith('/api/catalog')) return next()
  return catalogRouter(req, res)
})
app.all('/api/ai/orchestrate', aiOrchestrate)
app.all('/api/student/photo-search', photoSearch)

// 高考志愿填报（含 /api/volunteer/zhejiang/* 浙江扩展）
app.all(/^\/api\/volunteer(\/.*)?$/, volunteerApi)

app.all('/api/ocr/handwriting-to-handout', handwritingHandout)
app.all('/api/ocr/handwriting-to-book', handwritingBook)

app.all('/api/handouts/ocr-process', handoutOcrProcess)

// 试题试卷
if (paperRouteMod?.registerPaperRoutes) {
  paperRouteMod.registerPaperRoutes(app)
} else if (typeof paperRouteMod === 'function' && paperRouteMod.name === 'registerPaperRoutes') {
  paperRouteMod(app)
}


// 学生端路由（考试复盘 / 试卷批改 / 拍照搜题 / 家长绑定）
if (studentRouteMod?.registerStudentRoutes) {
  studentRouteMod.registerStudentRoutes(app)
} else if (typeof studentRouteMod === 'function' && studentRouteMod.name === 'registerStudentRoutes') {
  studentRouteMod(app)
}

// 试卷分析报告导出（Word 原生公式 DOCX）
if (paperAnalysisExportMod?.registerPaperAnalysisExportRoutes) {
  paperAnalysisExportMod.registerPaperAnalysisExportRoutes(app)
} else if (typeof paperAnalysisExportMod === 'function' && paperAnalysisExportMod.name === 'registerPaperAnalysisExportRoutes') {
  paperAnalysisExportMod(app)
}

// 教育规划 / 家长绑定（/api/planning/* /api/parent/*）
// ─── 老接口已废弃：AI 规划统一走 /api/study-plan/generate ───
// 必须放在 /api/planning/* catch-all 之前，否则会被吞成 404。
app.all(/^\/api\/planning\/generate$/, (req, res) => {
  return res.status(410).json({
    success: false,
    deprecated: true,
    message: '/api/planning/generate 已废弃。请改用 POST /api/study-plan/generate（含政策 RAG 硬约束与纠错语料闭环）。',
    replacement: '/api/study-plan/generate',
  })
})

if (educationPlanningHandler) {
  app.all(/^\/api\/(planning|parent)(\/.*)?$/, educationPlanningHandler)
}

// ─── Agent Router（智能体路由中枢）：自然语言 → Tool 链 → 真实产物 ───
// POST /api/agent/run · POST /api/agent/run-stream(SSE) · GET /api/agent/tools · GET /api/agent/artifacts/:name
app.all(/^\/api\/agent(\/.*)?$/, async (req, res) => {
  try {
    const raw = String(req.originalUrl || req.url || '')
    const mm = raw.match(/\/api\/agent\/([^?]*)/)
    const seg = (mm && mm[1] ? mm[1] : '').replace(/\/$/, '')
    const userId = req.identity?.id
    if (!userId) return res.status(401).json({ success: false, message: '未登录或登录已过期' })

    // ── 安全产物下载：文件名带登录用户前缀，禁止路径穿越，禁止越权下载 ──
    if (seg.startsWith('artifacts/') && (req.method === 'GET' || req.method === 'HEAD')) {
      try {
        const name = decodeURIComponent(seg.slice('artifacts/'.length))
        if (!name || name.includes('/') || name.includes('\\') || name.includes('..') || !/^[\w-]+\.(pdf|png|jsonl|json|zip|ggb|html)$/i.test(name)) {
          return res.status(400).json({ success: false, message: '非法产物文件名' })
        }
        const reg = await import('./server/agent/toolRegistry.js')
        if (!name.startsWith(reg.artifactOwnerSlug(userId) + '_')) {
          return res.status(403).json({ success: false, message: '无权下载该产物' })
        }
        const fsMod = await import('node:fs/promises')
        const pathMod = await import('node:path')
        const dir = pathMod.resolve(process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent')
        const file = pathMod.resolve(dir, name)
        if (!file.startsWith(dir + pathMod.sep)) return res.status(400).json({ success: false, message: '非法路径' })
        const stat = await fsMod.stat(file)
        if (!stat.isFile()) return res.status(404).json({ success: false, message: '产物不存在' })
        if (stat.size > 30 * 1024 * 1024) return res.status(413).json({ success: false, message: '产物过大' })
        const ext = name.split('.').pop().toLowerCase()
        const mime = ext === 'pdf' ? 'application/pdf'
          : ext === 'png' ? 'image/png'
            : ext === 'zip' ? 'application/zip'
              : ext === 'ggb' ? 'application/vnd.geogebra.file'
                : ext === 'html' ? 'text/html; charset=utf-8'
                  : ext === 'json' ? 'application/json; charset=utf-8'
                    : 'application/jsonl'
        res.setHeader('Content-Type', mime)
        res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/"/g, '')}"`)
        res.setHeader('Content-Length', String(stat.size))
        res.setHeader('Cache-Control', 'private, no-store')
        if (req.method === 'HEAD') return res.end()
        return res.status(200).send(await fsMod.readFile(file))
      } catch (e) {
        if (e?.code === 'ENOENT') return res.status(404).json({ success: false, message: '产物不存在或已被归档' })
        throw e
      }
    }

    if (seg === 'tools' && req.method === 'GET') {
      const reg = await import('./server/agent/toolRegistry.js')
      const all = reg.listTools()
      return res.status(200).json({
        success: true,
        count: all.length,
        tools: all.map((t) => ({ name: t.name, description: t.description, required_role: t.required_role })),
      })
    }
    // ── 多智能体异步任务中枢：前台只受理，Worker 在后台并发执行 ──
    if (seg === 'tasks' || seg.startsWith('tasks/')) {
      const tasksMod = await import('./server/agent/agentTaskStore.js')
      const sub = seg.startsWith('tasks/') ? seg.slice('tasks/'.length) : ''
      if (!sub && req.method === 'POST') {
        const taskType = String(req.body?.task_type || req.body?.taskType || '')
        if (!taskType) return res.status(400).json({ success: false, message: '缺少 task_type' })
        const task = await tasksMod.createTask({
          ownerId: userId,
          taskType,
          params: req.body?.params || {},
          traceId: `api_${Date.now()}`,
        })
        return res.status(202).json({
          success: true,
          taskId: task.taskId,
          status: task.status,
          message: '任务已下发给对应部门',
          pollUrl: `/api/agent/tasks/${task.taskId}`,
        })
      }
      if (!sub && req.method === 'GET') {
        const items = await tasksMod.listTasks(userId, { limit: req.query?.limit, status: req.query?.status })
        return res.status(200).json({ success: true, count: items.length, items })
      }
      if (sub && req.method === 'GET') {
        const task = await tasksMod.getTask(userId, sub)
        if (!task) return res.status(404).json({ success: false, message: '任务不存在' })
        return res.status(200).json({ success: true, task })
      }
      return res.status(405).json({ success: false, message: '该任务接口仅支持 GET / POST' })
    }

    if (seg !== 'run' && seg !== 'run-stream') {
      return res.status(404).json({ success: false, message: 'Agent 接口不存在', path: seg })
    }
    if (req.method !== 'POST') return res.status(405).json({ success: false, message: '仅支持 POST' })

    const instruction = String(req.body?.instruction || req.body?.message || req.body?.query || '').trim()
    if (!instruction) return res.status(400).json({ success: false, message: '缺少指令 instruction' })
    if (instruction.length > 2000) return res.status(400).json({ success: false, message: '指令过长（上限 2000 字）' })

    const router = await import('./server/agent/AgentRouter.js')
    const context = {
      userId,
      token: String(req.headers.authorization || ''),
      artifactDir: process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent',
    }

    // ── SSE 流式：逐条推送「思考链路」与工具步骤，前端不需要等全链跑完 ──
    if (seg === 'run-stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.write(': connected\n\n')
      let closed = false
      req.on('close', () => { closed = true })
      const send = (event) => {
        if (closed || res.writableEnded) return
        try { res.write(`data: ${JSON.stringify(event)}\n\n`) } catch { /* 客户端已断开 */ }
      }
      try {
        const result = await router.route(instruction, { ...context, onEvent: send })
        send({ type: 'done', trace_id: result.trace_id, elapsed_ms: result.elapsed_ms, mode: result.mode })
      } catch (e) {
        send({ type: 'error', message: 'Agent 执行失败：' + (e?.message || '未知错误') })
      }
      return res.end()
    }

    const result = await router.route(instruction, context)
    return res.status(200).json({ success: true, ...result })
  } catch (e) {
    console.error('[agent-router]', e?.message || e)
    if (res.headersSent) return res.end()
    return res.status(500).json({ success: false, message: 'Agent 执行失败：' + (e?.message || '未知错误') })
  }
})

// ─── 404 兜底 ───
app.use('/api', (req, res) => {
  res.status(404).json({ success: false, message: 'API route not found', path: req.path + " | originalUrl=" + req.originalUrl + " | url=" + req.url })
})

// ─── 启动 ───
const PORT = Number(process.env.PORT) || 3001

// ─── 数据后端预加载 ───
// DB_BACKEND=local 时，提前加载本地 PostgreSQL 兼容层，
// 保证后续所有同步的 getSupabaseAdmin() 调用都能拿到 client。
async function bootstrapBackend() {
  try {
    const backend = await import('./server/supabaseAdmin.js')
    if (typeof backend.preloadLocalBackend === 'function') {
      await backend.preloadLocalBackend()
    }
    console.log('[server] 数据后端 =', process.env.DB_BACKEND || 'supabase')
  } catch (e) {
    console.error('[server] 后端预加载失败:', e.message)
  }
}

bootstrapBackend().then(async () => {
  // 后台 Worker：生产默认由独立 PM2 进程运行；本地/单体可设 AGENT_WORKER_INLINE=1 内嵌启动。
  if (process.env.AGENT_WORKER_INLINE === '1') {
    try {
      const w = await import('./server/agent/agentWorker.js')
      await w.startWorker({ concurrency: Number(process.env.AGENT_WORKER_CONCURRENCY) || 3, pollMs: 700 })
    } catch (e) { console.error('[server] 后台 Worker 启动失败:', e.message) }
  }
  createServer(app).listen(PORT, '0.0.0.0', () => {
    console.log('[server] ✅ Teacher API running on port', PORT)
  })
})
