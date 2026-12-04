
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
import crypto from 'node:crypto'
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
const volunteerApi = await safeImport('./server/batch/volunteerApi.js', 'volunteer')
// 教育规划/家长绑定（Express 直注册模式补齐）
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

// ─── 学生端自助（C 端独立：建档 / 家长邀请码 / 绑定老师 / 我的作业）───
app.all(/^\/api\/student-self(\/.*)?$/, async (req, res) => {
  try {
    const userId = req.identity?.id
    if (!userId) return res.status(401).json({ success: false, message: '未登录或登录已过期' })

    const raw = String(req.originalUrl || req.url || '')
    const mm = raw.match(/\/api\/student-self\/?([^?]*)/)
    const parts = (mm && mm[1] ? mm[1] : '').split('/').filter(Boolean)
    const seg0 = parts[0] || ''
    const seg1 = parts[1] || ''
    const seg2 = parts[2] || ''
    const method = req.method

    const svc = await import('./server/teacher/studentSelfService.js')

    if (seg0 === 'profile' && !seg1 && method === 'GET') {
      const data = await svc.getProfileOverview(userId)
      return res.status(200).json({ success: true, ...data })
    }
    if (seg0 === 'profile' && !seg1 && (method === 'PATCH' || method === 'PUT')) {
      const p = await svc.updateOwnProfile(userId, req.body || {})
      return res.status(200).json({ success: true, profile: p })
    }
    if (seg0 === 'bind-teacher' && method === 'POST') {
      try {
        const r = await svc.bindTeacher(userId, (req.body || {}).code)
        return res.status(200).json({ success: true, ...r })
      } catch (e) {
        return res.status(400).json({ success: false, message: e?.message || '绑定失败' })
      }
    }
    if (seg0 === 'plan' && method === 'GET') {
      const data = await svc.getMyPlan(userId)
      return res.status(200).json({ success: true, ...data })
    }
    if (seg0 === 'assignments' && !seg1 && method === 'GET') {
      const rows = await svc.listAssignments(userId, { status: req.query?.status })
      return res.status(200).json({ success: true, assignments: rows })
    }
    if (seg0 === 'assignments' && seg1 && !seg2 && method === 'GET') {
      const a = await svc.getAssignment(userId, seg1)
      if (!a) return res.status(404).json({ success: false, message: '作业不存在' })
      return res.status(200).json({ success: true, assignment: a })
    }
    if (seg0 === 'assignments' && seg1 && seg2 === 'submit' && method === 'POST') {
      const a = await svc.saveAnswers(userId, seg1, (req.body || {}).answers)
      if (!a) return res.status(404).json({ success: false, message: '作业不存在' })
      return res.status(200).json({ success: true, assignment: a })
    }
    return res.status(405).json({ success: false, message: 'Method not allowed' })
  } catch (e) {
    console.error('[student-self]', e?.message || e)
    if (e?.code === 'ROLE_VIOLATION') {
      return res.status(400).json({ success: false, code: 'ROLE_VIOLATION', message: e?.message || '角色校验失败' })
    }
    return res.status(500).json({ success: false, message: e?.message || '服务异常' })
  }
})

// ─── 老师待办中心 ───
app.all(/^\/api\/teacher\/tasks(\/.*)?$/, async (req, res) => {
  try {
    const teacherId = req.identity?.id
    if (!teacherId) return res.status(401).json({ success: false, message: '未登录' })
    const raw = String(req.originalUrl || req.url || '')
    const mm = raw.match(/\/api\/teacher\/tasks\/?([^?]*)/)
    const parts = (mm && mm[1] ? mm[1] : '').split('/').filter(Boolean)
    const seg0 = parts[0] || ''
    const seg1 = parts[1] || ''
    const method = req.method
    const store = await import('./server/teacher/teacherTaskStore.js')

    if (!seg0 && method === 'GET') {
      const rows = await store.listTasks(teacherId, { status: String(req.query?.status || 'pending') })
      return res.status(200).json({ success: true, tasks: rows })
    }
    if (seg0 === 'invite-code' && method === 'GET') {
      let code = null
      try {
        const { createRequire } = await import('node:module')
        const req2 = createRequire(import.meta.url)
        const pg2 = req2('pg')
        const pool2 = new pg2.Pool({
          host: process.env.PG_HOST || '127.0.0.1', port: Number(process.env.PG_PORT) || 5432,
          database: process.env.PG_DATABASE || 'teacherapi', user: process.env.PG_USER || 'teacherapi',
          password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024', max: 2,
        })
        const r = await pool2.query(`SELECT invite_code FROM profiles WHERE id = $1`, [teacherId])
        code = r.rows[0]?.invite_code || null
        if (!code) {
          const gen = 'TCH' + Math.random().toString(36).slice(2, 5).toUpperCase()
          await pool2.query(`UPDATE profiles SET invite_code = $2 WHERE id = $1`, [teacherId, gen])
          code = gen
        }
        await pool2.end()
      } catch (e) {
        console.warn('[invite-code]', e?.message || e)
      }
      return res.status(200).json({ success: true, inviteCode: code })
    }

    if (seg0 === 'count' && method === 'GET') {
      const n = await store.countPending(teacherId)
      return res.status(200).json({ success: true, count: n })
    }
    if (seg1 === 'handle' && method === 'POST') {
      const action = (req.body || {}).action
      const t = await store.handleTask(teacherId, seg0, action)
      if (!t) return res.status(404).json({ success: false, message: '待办不存在' })

      // 通过时把微卷真推到学生端「我的作业」
      let assignment = null
      if (action === 'approve') {
        try {
          const svc = await import('./server/teacher/studentSelfService.js')
          const detail = t.detail || {}
          assignment = await svc.createAssignment({
            student_id: t.student_id,
            source: 'teacher_remedy',
            title: `补救微卷 · ${String(t.title).replace('家长申请补救审核：', '')}`,
            subject: '数学',
            questions: detail.questions || [],
            related_node_id: t.related_plan_node_id,
            from_teacher_id: teacherId,
          })
        } catch (e) {
          console.error('[tasks] 推送作业失败', e?.message || e)
        }
      }
      if (assignment) {
        try {
          const nn = await import('./server/teacher/notificationStore.js')
          const stuId = await nn.resolveStudentUserId(t.student_id)
          if (stuId) {
            await nn.createNotification({
              userId: stuId, type: 'assignment_pushed',
              title: '老师布置了新作业',
              content: `${assignment.title || '补救微卷'} 已推送，请到「我的作业」在线作答。`,
              link: '/student/assignments', actorId: teacherId,
              refType: 'assignment', refId: assignment.id,
            })
          }
        } catch (e) { console.warn('[notify] 作业推送通知失败', e?.message || e) }
      }
      return res.status(200).json({ success: true, task: t, assignment })
    }
    return res.status(405).json({ success: false, message: 'Method not allowed' })
  } catch (e) {
    console.error('[teacher/tasks]', e?.message || e)
    return res.status(500).json({ success: false, message: e?.message || '服务异常' })
  }
})

// ─── 家长端：绑定关系 + 数据隔离 ───
app.all(/^\/api\/parent(\/.*)?$/, async (req, res) => {
  try {
    const parentUserId = req.identity?.id
    if (!parentUserId) return res.status(401).json({ success: false, message: '未登录或登录已过期' })

    const raw = String(req.originalUrl || req.url || '')
    const mm = raw.match(/\/api\/parent\/?([^?]*)/)
    const parts = (mm && mm[1] ? mm[1] : '').split('/').filter(Boolean)
    const seg0 = parts[0] || ''
    const seg1 = parts[1] || ''
    const seg2 = parts[2] || ''
    const method = req.method

    const store = await import('./server/teacher/parentBindingStore.js')

    if (seg0 === 'bindings' && !seg1 && method === 'GET') {
      const rows = await store.listBindings(parentUserId)
      return res.status(200).json({ success: true, bindings: rows })
    }
    if (seg0 === 'bindings' && !seg1 && method === 'POST') {
      try {
        const r = await store.bindByCode(parentUserId, (req.body || {}).bindCode, (req.body || {}).relation)
        return res.status(200).json({ success: true, ...r })
      } catch (e) {
        return res.status(400).json({ success: false, message: e?.message || '绑定失败' })
      }
    }
    if (seg0 === 'bindings' && seg1 && method === 'DELETE') {
      const ok = await store.unbind(parentUserId, seg1)
      return res.status(200).json({ success: ok })
    }
    if (seg0 === 'nodes' && seg1 && seg2 === 'remedy' && method === 'POST') {
      try {
        const store2 = await import('./server/teacher/parentRemedyStore.js')
        const data = await store2.buildRemedy({ nodeId: seg1, parentUserId })
        return res.status(200).json({ success: true, ...data })
      } catch (e) {
        if (e?.code === 'FORBIDDEN') return res.status(403).json({ success: false, message: e.message })
        throw e
      }
    }
    if (seg0 === 'nodes' && seg1 && seg2 === 'self-assign' && method === 'POST') {
      // 未绑定老师：微卷直接进入学生自己的作业列表（闭环回 C 端）
      const b = req.body || {}
      const owner = await (await import('./server/teacher/parentRemedyStore.js')).resolveNodeOwner(seg1, parentUserId)
      if (!owner) return res.status(403).json({ success: false, message: '节点不存在或无权访问' })
      const svc = await import('./server/teacher/studentSelfService.js')
      const a = await svc.createAssignment({
        student_id: owner.student_id,
        source: 'auto_remedy',
        title: `巩固微卷 · ${b.title || '规划节点'}`,
        questions: b.questions || [],
        related_node_id: seg1,
      })
      return res.status(200).json({ success: true, assignment: a })
    }

    if (seg0 === 'nodes' && seg1 && seg2 === 'submit-review' && method === 'POST') {
      const b = req.body || {}
      // 学生/老师归属一律从节点反查，不信任前端
      // （身份中间件会把 req.body.student_id 覆盖成当前登录用户，前端传什么都无效）
      const owner = await (await import('./server/teacher/parentRemedyStore.js')).resolveNodeOwner(seg1, parentUserId)
      if (!owner) return res.status(403).json({ success: false, message: '节点不存在或无权访问' })
      const q = await (await import('./server/teacher/teacherTaskStore.js')).createTask({
        teacher_id: owner.teacher_id, student_id: owner.student_id, parent_user_id: parentUserId,
        task_type: 'remedy_review',
        title: `家长申请补救审核：${b.node_title || '规划节点'}`,
        detail: { topics: b.topics || [], advice: b.advice || '', questionCount: b.questionCount || 0, questions: b.questions || [] },
        related_plan_node_id: seg1,
      })
      try {
        const nn = await import('./server/teacher/notificationStore.js')
        await nn.createNotification({
          userId: owner.teacher_id, type: 'remedy_request',
          title: '家长提交补救微卷审核申请',
          content: `${b.node_title || '规划节点'}：家长申请生成补救微卷，请到待办中心审核。`,
          link: '/teacher/tasks', actorId: parentUserId,
          refType: 'remedy_request', refId: q.id,
        })
      } catch (e) { console.warn('[notify] 家长申请通知失败', e?.message || e) }
      return res.status(200).json({ success: true, task: q })
    }

    if (seg0 === 'nodes' && seg1 && seg2 === 'simulate-risk' && method === 'POST') {
      const store2 = await import('./server/teacher/parentRemedyStore.js')
      const node = await store2.markNodeAtRisk({
        nodeId: seg1, parentUserId, reason: (req.body || {}).reason,
      })
      if (!node) return res.status(404).json({ success: false, message: '节点不存在或无权访问' })
      return res.status(200).json({ success: true, node })
    }

    if (seg0 === 'students' && seg1 && seg2 === 'detail' && method === 'GET') {
      // 家长端复用学生详情：后端必须以家长身份 + 绑定表反查，绝不信前端自报 studentId
      const analytics = await import('./server/teacher/studentAnalyticsStore.js')
      const detail = await analytics.getChildDetail(parentUserId, seg1)
      if (!detail) return res.status(404).json({ success: false, message: '该学生未绑定到你' })
      return res.status(200).json({ success: true, ...detail })
    }

    if (seg0 === 'dashboard' && method === 'GET') {
      const data = await store.getParentDashboard(parentUserId)
      return res.status(200).json({ success: true, ...data })
    }

    return res.status(405).json({ success: false, message: 'Method not allowed' })
  } catch (e) {
    console.error('[parent]', e?.message || e)
    return res.status(500).json({ success: false, message: e?.message || '服务异常' })
  }
})

// ─── 学涯规划引擎（家长端路线图）───
app.all(/^\/api\/study-plan(\/.*)?$/, async (req, res) => {
  try {
    const teacherId = req.identity?.id || req.body?.teacherId || req.query?.teacherId
    if (!teacherId) return res.status(401).json({ success: false, message: '未登录或登录已过期' })

    const raw = String(req.originalUrl || req.url || '')
    const mm = raw.match(/\/api\/study-plan\/?([^?]*)/)
    const parts = (mm && mm[1] ? mm[1] : '').split('/').filter(Boolean)
    const seg0 = parts[0] || ''
    const seg1 = parts[1] || ''
    const seg2 = parts[2] || ''
    const method = req.method

    const store = await import('./server/teacher/studyPlanStore.js')

    // 档案
    if (seg0 === 'profiles' && !seg1 && method === 'GET') {
      const rows = await store.listProfiles(teacherId, {
        limit: Number(req.query?.limit) || 20,
        offset: Number(req.query?.offset) || 0,
      })
      return res.status(200).json({ success: true, profiles: rows })
    }
    if (seg0 === 'profiles' && !seg1 && method === 'POST') {
      const p = await store.createProfile(teacherId, req.body || {})
      return res.status(200).json({ success: true, profile: p })
    }
    if (seg0 === 'profiles' && seg1 && !seg2 && method === 'GET') {
      const p = await store.getProfile(teacherId, seg1)
      if (!p) return res.status(404).json({ success: false, message: '档案不存在' })
      return res.status(200).json({ success: true, profile: p })
    }

    // 该学生的规划列表（学生 id 走 path：query 里的 studentId 会被身份中间件覆盖成当前登录用户）
    if (seg0 === 'profiles' && seg1 && seg2 === 'plans' && method === 'GET') {
      const rows = await store.listPlansByStudent(teacherId, seg1)
      return res.status(200).json({ success: true, plans: rows })
    }

    // 生成规划（AI 起草，失败自动 Mock）
    if (seg0 === 'generate' && method === 'POST') {
      const body = req.body || {}
      let profile = null
      if (body.profile_id) {
        profile = await store.getProfile(teacherId, body.profile_id)
      } else if (body.profile) {
        profile = await store.createProfile(teacherId, body.profile)
      }
      if (!profile) return res.status(400).json({ success: false, message: '缺少学生档案' })

      const { generatePlan } = await import('./server/teacher/studyPlanGenerator.js')
      const draft = await generatePlan(profile, { userId: teacherId })

      const saved = await store.createPlanWithNodes(teacherId, {
        student_id: profile.id,
        plan_type: body.plan_type || 'score',
        title: draft.title,
        target: draft.target,
        constraints: {
          budget_monthly: profile.family_context?.budget_monthly || 0,
          anxiety_level: profile.subjective_state?.anxiety_level || 3,
          weekly_hours: profile.subjective_state?.study_hours_week || 10,
          policy_check: {
            action: draft.policy_action || 'none',
            violations: draft.policy_violations || [],
            sources: draft.policy_sources || [],
          },
        },
        roadmap_summary: draft.roadmap_summary,
        strategy_note: draft.strategy_note,
        generated_by: draft.generated_by || 'ai',
        ai_model: 'doubao',
        nodes: draft.nodes,
      })
      if (!saved) return res.status(404).json({ success: false, message: '学生档案不存在' })
      return res.status(200).json({ success: true, ...saved, generated_by: draft.generated_by })
    }

    // 家长驳回 + 按意见重新推演（同时写入纠错语料飞轮）
    if (seg0 === 'regenerate' && seg1 && method === 'POST') {
      const old = await store.getPlanWithNodes(teacherId, seg1)
      if (!old) return res.status(404).json({ success: false, message: '规划不存在或无权访问' })
      const reason = String(req.body?.reason || '').trim()
      const profile = await store.getProfile(teacherId, old.plan.student_id)
      if (!profile) return res.status(404).json({ success: false, message: '学生档案不存在或无权访问' })

      const { generatePlan } = await import('./server/teacher/studyPlanGenerator.js')
      const draft = await generatePlan(profile, { userId: teacherId, correctionReason: reason })
      const saved = await store.createPlanWithNodes(teacherId, {
        student_id: profile.id,
        plan_type: req.body?.plan_type || old.plan.plan_type || 'score',
        title: draft.title,
        target: draft.target,
        constraints: {
          budget_monthly: profile.family_context?.budget_monthly || 0,
          anxiety_level: profile.subjective_state?.anxiety_level || 3,
          weekly_hours: profile.subjective_state?.study_hours_week || 10,
          policy_check: {
            action: draft.policy_action || 'none',
            violations: draft.policy_violations || [],
            sources: draft.policy_sources || [],
          },
          corrected_from: seg1,
          correction_reason: reason,
        },
        roadmap_summary: draft.roadmap_summary,
        strategy_note: draft.strategy_note,
        generated_by: draft.generated_by || 'ai',
        ai_model: 'doubao',
        nodes: draft.nodes,
      })

      // 静默埋点：驳回意见 + 前后两版规划，是私有模型最稀缺的监督信号
      try {
        const cs = await import('./server/teacher/userCorrectionStore.js')
        const brief = (p, nodes) => JSON.stringify({
          title: p?.title || '',
          roadmap_summary: p?.roadmap_summary || '',
          nodes: (nodes || []).map((n) => ({ title: n.title, description: n.description })),
        }).slice(0, 20000)
        const before = brief(old.plan, old.nodes)
        const after = brief(saved.plan, saved.nodes)
        const common = {
          subject: String(old.plan.title || '').includes('数学') ? '数学' : '数学',
          grade_level: profile.grade || '高中',
          province: profile.region || '浙江',
          context_type: 'study_plan',
          context_id: seg1,
        }
        await cs.createCorrections(teacherId, [
          { ...common, action_type: 'plan_reject', before_content: before, after_content: '',
            reason, metadata: { new_plan_id: saved.plan.id } },
          { ...common, action_type: 'plan_regenerate', before_content: before, after_content: after,
            reason, metadata: { new_plan_id: saved.plan.id, policy_action: draft.policy_action } },
        ])
      } catch (e) {
        console.warn('[study-plan] 纠错语料静默埋点失败', e?.message || e)
      }

      return res.status(200).json({ success: true, ...saved,
        generated_by: draft.generated_by, policy_action: draft.policy_action })
    }

    // 规划详情
    if (seg0 === 'plans' && seg1 && method === 'GET') {
      const data = await store.getPlanWithNodes(teacherId, seg1)
      if (!data) return res.status(404).json({ success: false, message: '规划不存在' })
      return res.status(200).json({ success: true, ...data })
    }
    if (seg0 === 'plans' && method === 'GET') {
      const rows = await store.listPlansByStudent(teacherId, String(req.query?.studentId || ''))
      return res.status(200).json({ success: true, plans: rows })
    }

    // 节点状态更新
    if (seg0 === 'nodes' && seg1 && (method === 'PATCH' || method === 'PUT')) {
      const n = await store.updateNodeStatus(teacherId, seg1, req.body || {})
      if (!n) return res.status(404).json({ success: false, message: '节点不存在' })
      return res.status(200).json({ success: true, node: n })
    }

    return res.status(405).json({ success: false, message: 'Method not allowed' })
  } catch (e) {
    console.error('[study-plan]', e?.message || e)
    return res.status(500).json({ success: false, message: e?.message || '服务异常' })
  }
})

// ─── 教辅排版工作台：文档持久化（Bearer 身份 + 本人隔离）───

// ─── 纠错语料飞轮：静默埋点接收（用户身份从 token 反查）───
app.all(/^\/api\/user-corrections(\/.*)?$/, async (req, res) => {
  if (req.method === 'GET') {
    try {
      const store = await import('./server/teacher/userCorrectionStore.js')
      return res.status(200).json({ success: true, stats: await store.stats() })
    } catch (e) {
      return res.status(500).json({ success: false, message: e?.message || '统计失败' })
    }
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method not allowed' })
  }
  try {
    const userId = req.identity?.id
    if (!userId) return res.status(401).json({ success: false, message: '未登录或登录已过期' })
    const store = await import('./server/teacher/userCorrectionStore.js')
    const saved = await store.createCorrection(userId, req.body || {})
    // 埋点接口永远返回成功，前端不需要感知失败
    return res.status(200).json({ success: true, saved: !!saved })
  } catch (e) {
    console.warn('[user-corrections]', e?.message || e)
    return res.status(200).json({ success: true, saved: false })
  }
})
// ── 教辅工作台：插入动态 3D 演示（由 Agent Tool 真实生成，非伪造） ──
app.post('/api/teacher/handout/dynamic-3d', async (req, res) => {
  try {
    const userId = req.identity?.id
    if (!userId) return res.status(401).json({ success: false, message: '未登录或登录已过期' })
    const stem = String(req.body?.stem || '').trim().slice(0, 1200)
    if (!stem) return res.status(400).json({ success: false, message: '请先输入题目文字' })
    const reg = await import('./server/agent/toolRegistry.js')
    const { classifyGeometryMode } = await import('./server/agent/geometryMode.js')
    const mode = classifyGeometryMode({ stem, analysis: String(req.body?.analysis || '') })
    const ctx = {
      userId,
      traceId: `handout3d_${Date.now()}`,
      artifactDir: process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent',
    }
    const defaultGeometry = {
      vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
      hinge: ['A', 'C'], moving_points: ['D'],
      faces: { fixed: [['A', 'B', 'C']], moving: [['A', 'C', 'D']] },
    }
    const r = await reg.invokeTool('Tool_MakeDynamicGGB', {
      subject: '数学', grade_level: '高中',
      title: String(req.body?.title || '动态几何演示'),
      stem,
      geometry_constraints: req.body?.geometry_constraints || defaultGeometry,
      dynamic_params: req.body?.dynamic_params || { name: 'theta', min: 0, max: 90, step: 1, default: 0 },
      keyframes: req.body?.keyframes || [0, 45, 90],
    }, ctx)
    if (!r.success) {
      return res.status(500).json({ success: false, message: r.error?.message || '动态模型生成失败' })
    }
    const exp = Date.now() + 7 * 24 * 3600 * 1000
    const secret = process.env.AGENT_ARTIFACT_SECRET || process.env.RESOURCE_ADMIN_TOKEN || 'huaqi-agent'
    const sign = (a) => a ? `/api/agent/artifacts/${encodeURIComponent(a.name)}?exp=${exp}&sig=${crypto.createHmac('sha256', secret).update(`${a.name}|${exp}`).digest('hex')}` : null
    const a = r.data.artifacts || {}
    return res.status(200).json({
      success: true,
      mode: mode.mode,
      generatedBy: 'Tool_MakeDynamicGGB',
      keyframes: r.data.keyframes,
      animation: r.data.animation,
      frames: (a.frames || []).map((f, i) => ({ angle: Number((r.data.keyframes || [])[i] ?? f.angle ?? 0), name: f.name, url: sign(f) })),
      ggb: { name: a.ggb?.name, url: sign(a.ggb) },
      preview: { name: a.preview?.name, url: sign(a.preview) },
      handout: { name: a.handout?.name, url: sign(a.handout) },
    })
  } catch (e) {
    console.error('[handout-dynamic-3d]', e?.message || e)
    return res.status(500).json({ success: false, message: e?.message || '动态演示生成失败' })
  }
})

app.all(/^\/api\/teacher\/handout-documents(\/.*)?$/, async (req, res) => {
  try {
    const userId = req.identity?.id || req.body?.teacherId || req.query?.teacherId
    if (!userId) {
      return res.status(401).json({ success: false, message: '未登录或登录已过期' })
    }
    const store = await import('./server/teacher/handoutDocumentStore.js')
    const parts = String(req.path || '').replace(/^\/api\/teacher\/handout-documents\/?/, '').split('/').filter(Boolean)
    const id = parts[0]
    const sub = parts[1] || ''
    const method = req.method

    if (!id && method === 'GET') {
      const { rows, total } = await store.listDocuments(userId, {
        limit: req.query?.limit, offset: req.query?.offset,
      })
      return res.status(200).json({ success: true, documents: rows, total })
    }
    if (!id && method === 'POST') {
      const doc = await store.createDocument(userId, req.body || {})
      return res.status(200).json({ success: true, document: doc })
    }
    if (id && !sub && method === 'GET') {
      const doc = await store.getDocument(userId, id)
      if (!doc) return res.status(404).json({ success: false, message: '文档不存在或无权访问' })
      return res.status(200).json({ success: true, document: doc })
    }
    if (id && !sub && (method === 'PATCH' || method === 'PUT')) {
      try {
        const doc = await store.patchDocument(userId, id, req.body || {})
        if (!doc) return res.status(404).json({ success: false, message: '文档不存在或无权访问' })
        return res.status(200).json({ success: true, document: doc })
      } catch (e) {
        if (e?.code === 'CONFLICT') {
          return res.status(409).json({
            success: false, message: e.message, currentUpdatedAt: e.currentUpdatedAt,
          })
        }
        throw e
      }
    }
    if (id && sub === 'publish' && method === 'POST') {
      const doc = await store.publishDocument(userId, id)
      if (!doc) return res.status(404).json({ success: false, message: '文档不存在或无权访问' })
      return res.status(200).json({ success: true, document: doc })
    }
    if (id && sub === 'versions' && method === 'GET') {
      const versions = await store.listVersions(userId, id)
      return res.status(200).json({ success: true, versions })
    }
    if (id && !sub && method === 'DELETE') {
      const ok = await store.deleteDocument(userId, id)
      return res.status(200).json({ success: ok })
    }
    return res.status(405).json({ success: false, message: 'Method not allowed' })
  } catch (e) {
    console.error('[handout-documents]', e?.message || e)
    return res.status(500).json({ success: false, message: e?.message || '服务异常' })
  }
})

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
// ─── 异步通知中枢（全站铃铛，必须在 catch-all 之前）───
const notifyMod = await import('./server/teacher/notificationRoutes.js')
if (typeof notifyMod?.registerNotificationRoutes === 'function') {
  notifyMod.registerNotificationRoutes(app)
}

// ─── 教师资源库 / 错题→针对性作业（终极形态缝合，必须在 catch-all 之前）───
const teacherResourceMod = await import('./server/teacher/teacherResourceRoutes.js')
if (typeof teacherResourceMod?.registerTeacherResourceRoutes === 'function') {
  teacherResourceMod.registerTeacherResourceRoutes(app)
}

// book 独立路由（必须放在 catch-all middleware 之前）
registerQuotaRoutes(app)
registerPaymentRoutes(app)
registerWalletRoutes(app)
registerAdminRiskRoutes(app)
registerBookImportRoutes(app)
app.all('/api/teacher/book/docx-import', bookDocxImport)
app.all('/api/teacher/book/docx-clean-chapters', bookDocxClean)
app.all('/api/teacher/book/smart-generate', bookSmartGenerate)
app.all('/api/teacher/book/export-pdf', bookExportPdf)  // 统一别名：/api/teacher/books/export-pdf（teacherApiHandler）↔ /api/teacher/book/export-pdf
// ── 立体几何 GGB 复刻流水线（必须早于 teacher catch-all）──
app.use(async (req, res, next) => {
  const p = req.path || ''
  if (!p.startsWith('/api/teacher/geometry/repro')) return next()
  try {
    const mod = await import('./server/batch/geometryReproApi.js')
    return mod.default(req, res)
  } catch (e) {
    return res.status(500).json({ success: false, message: 'geometry-repro 加载失败：' + e.message })
  }
})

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

// 教育规划 / 家长绑定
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
    // 签名产物 URL：浏览器 <img>/<iframe> 不带 Bearer，先放行再在下面做 HMAC 校验
    const wantsSignedArtifact = seg.startsWith('artifacts/') && (req.method === 'GET' || req.method === 'HEAD') && !!req.query?.sig
    if (!userId && !wantsSignedArtifact) return res.status(401).json({ success: false, message: '未登录或登录已过期' })

    // ── 安全产物下载：文件名带登录用户前缀，禁止路径穿越，禁止越权下载 ──
    if (seg.startsWith('artifacts/') && (req.method === 'GET' || req.method === 'HEAD')) {
      try {
        const name = decodeURIComponent(seg.slice('artifacts/'.length))
        // 短期签名 URL：编辑器卡片里的 <img>/<iframe> 无法带 Bearer，凭 HMAC 放行
        const signed = (() => {
          const exp = Number(req.query?.exp || 0)
          const sig = String(req.query?.sig || '')
          if (!exp || exp < Date.now() || !sig) return false
          const secret = process.env.AGENT_ARTIFACT_SECRET || process.env.RESOURCE_ADMIN_TOKEN || 'huaqi-agent'
          const expect = crypto.createHmac('sha256', secret).update(`${name}|${exp}`).digest('hex')
          return sig.length === expect.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))
        })()
        if (!name || name.includes('/') || name.includes('\\') || name.includes('..') || !/^[\w-]+\.(pdf|png|jsonl|json|zip|ggb|html)$/i.test(name)) {
          return res.status(400).json({ success: false, message: '非法产物文件名' })
        }
        const reg = await import('./server/agent/toolRegistry.js')
        if (!signed && !name.startsWith(reg.artifactOwnerSlug(userId) + '_')) {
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
        res.setHeader('Content-Disposition', `${signed ? 'inline' : 'attachment'}; filename="${name.replace(/"/g, '')}"`)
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
          ownerId: userId, taskType, params: req.body?.params || {}, traceId: `api_${Date.now()}`,
        })
        return res.status(202).json({
          success: true, taskId: task.taskId, status: task.status,
          message: '任务已下发给对应部门', pollUrl: `/api/agent/tasks/${task.taskId}`,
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

bootstrapBackend().then(() => {
  createServer(app).listen(PORT, '0.0.0.0', () => {
    console.log('[server] ✅ Teacher API running on port', PORT)
  })
})
