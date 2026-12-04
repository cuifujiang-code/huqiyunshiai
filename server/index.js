import dotenv from 'dotenv'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'

const __dirname = dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: join(__dirname, '..', '.env.local'), override: true })
dotenv.config()

import './applyUrlShim.js'
import express from 'express'
import cors from 'cors'
import { ensureMockUser } from './mockAuth.js'
import { registerGenerateExamRoute } from './generateExamRoute.js'
import { registerDiagnosisRoute } from './diagnosisRoute.js'
import { registerDiagnosisAsyncRoutes } from './diagnosisAsyncRoute.js'
import { registerPlanningRoute } from './planningRoute.js'
import { reloadPlanningTemplates } from '../teacher-api/server/planningEngine.js'
import { registerPlanningReportsRoutes } from './planningReportsRoute.js'
import { registerTeacherRoutes } from './teacherRoute.js'
import { registerAdminRoutes } from './admin/adminRoute.js'
import { registerStudentRoutes } from './studentRoute.js'
import { registerPaperAnalysisExportRoutes } from './student/paperAnalysisExportRoute.js'
import { registerParentRoutes } from './parentRoute.js'
import { registerVolunteerRoutes } from './volunteerRoute.js'
import { registerOcrRoutes } from './ocrRoute.js'
import { registerBatchRoutes } from './batchRoute.js'
import { registerPaperRoutes } from './paperRoute.js'
import { registerBookImportRoutes } from './teacher/bookImportRoute.js'
import { registerQuotaRoutes } from './teacher/quotaRoute.js'
import { registerPaymentRoutes } from './teacher/paymentRoute.js'
import { registerWalletRoutes } from './teacher/walletRoute.js'
import { banGuard } from './teacher/adminRiskStore.js'
import { globalIdentityGuard } from './teacher/identityMiddleware.js'
import { registerAdminRiskRoutes } from './teacher/adminRiskRoute.js'
import { resolveChatCompletionsUrl } from './urlUtil.js'

const app = express()
const PORT = process.env.PORT || 3001

app.use(cors())
// ★ 支付回调验签需要未经解析的原始报文；用 verify 保存，不影响正常 body 解析
const captureRawBody = (req, _res, buf) => {
  if (buf && buf.length) req.rawBody = buf.toString('utf8')
}
app.use(express.json({ limit: '100mb', verify: captureRawBody }))
app.use(express.urlencoded({ extended: true, limit: '100mb', verify: captureRawBody }))

// ★ 全局身份收口：Bearer Token 是唯一权威身份，覆盖 body/query 的 userId
//   必须放在 banGuard 之前，让风控也读到规范化后的身份。
app.use(globalIdentityGuard)

// 全局风控：封禁用户所有 API 一律 403
app.use(banGuard)

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: '华祺云师AI API' })
})

app.get('/', (_req, res) => {
  res.json({
    status: 'ok',
    service: '华祺云师AI API',
    hint: '请访问前端 http://localhost:5173 ，API 健康检查见 /api/health',
  })
})

registerGenerateExamRoute(app)
registerDiagnosisRoute(app)
registerDiagnosisAsyncRoutes(app)
try {
  reloadPlanningTemplates()
} catch (err) {
  console.warn('[planning] 模板预加载失败（首次请求时将重试）', err instanceof Error ? err.message : err)
}
registerPlanningRoute(app)
registerPlanningReportsRoutes(app)
registerTeacherRoutes(app)
registerAdminRiskRoutes(app)
registerAdminRoutes(app)
registerStudentRoutes(app)
registerPaperAnalysisExportRoutes(app)
registerParentRoutes(app)
registerVolunteerRoutes(app)
registerOcrRoutes(app)
registerBatchRoutes(app)
registerPaperRoutes(app)
registerBookImportRoutes(app)
registerQuotaRoutes(app)
registerPaymentRoutes(app)
registerWalletRoutes(app)

app.post('/api/auth/ensure-mock-user', async (req, res) => {
  const { phone, role } = req.body ?? {}

  if (!phone || !role) {
    return res.status(400).json({ error: '缺少 phone 或 role 参数' })
  }
  if (role !== 'teacher' && role !== 'student' && role !== 'admin' && role !== 'parent') {
    return res.status(400).json({ error: 'role 只能是 teacher、student、parent 或 admin' })
  }

  const digits = String(phone).replace(/\D/g, '').slice(-11)
  if (digits.length !== 11) {
    return res.status(400).json({ error: '请输入有效的 11 位手机号' })
  }

  try {
    const result = await ensureMockUser(phone, role)
    return res.json({ ok: true, ...result })
  } catch (error) {
    const message = error instanceof Error ? error.message : '创建虚拟账号失败'
    return res.status(500).json({ error: message })
  }
})

app.get('/api/deepseek/test', async (_req, res) => {
  const apiKey = process.env.DEEPSEEK_API_KEY
  const apiBase = (process.env.DEEPSEEK_API_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '')
  const model = process.env.DEEPSEEK_MODEL || 'deepseek-chat'

  if (!apiKey) {
    return res.status(400).json({
      success: false,
      message: 'DEEPSEEK_API_KEY 未配置，请在 .env 或 Vercel 环境变量中设置',
    })
  }

  const url = resolveChatCompletionsUrl(apiBase)

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: '回复：ok' }],
        max_tokens: 8,
        stream: false,
      }),
      signal: AbortSignal.timeout(15000),
    })

    const bodyText = await response.text()
    let body
    try {
      body = JSON.parse(bodyText)
    } catch {
      body = bodyText.slice(0, 500)
    }

    return res.json({
      success: response.ok,
      status: response.status,
      statusText: response.statusText,
      model,
      message: response.ok
        ? 'DeepSeek API 联通成功'
        : `DeepSeek API 返回 ${response.status}，请检查密钥、Base URL 与模型名称`,
      data: body,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : '未知错误'
    return res.status(502).json({
      success: false,
      message: `请求 DeepSeek 失败：${message}`,
    })
  }
})

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API 路由不存在' })
})

const server = app.listen(PORT, () => {
  console.log(`华祺云师AI 后端服务运行在 http://localhost:${PORT}`)
})

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n端口 ${PORT} 已被占用，请先关闭旧的后端进程再启动：`)
    console.error(`  netstat -ano | findstr :${PORT}`)
    console.error(`  taskkill /PID <进程号> /F\n`)
  } else {
    console.error('服务启动失败:', err.message)
  }
  process.exit(1)
})
