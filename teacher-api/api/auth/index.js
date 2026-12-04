// api/auth/index.js —— 本地认证路由（替代 Supabase Auth）
//
// 提供端点：
//   POST /api/auth/register        手机号 + 密码注册
//   POST /api/auth/login           手机号/邮箱 + 密码登录
//   POST /api/auth/send-otp        发送验证码（返回测试码）
//   POST /api/auth/verify-otp      校验验证码
//   GET  /api/auth/session         获取当前会话（Bearer token）
//   POST /api/auth/signout         注销
//   GET  /api/auth/me              当前用户 + profiles
//
// 返回结构与 supabase-js 保持一致，便于前端平滑替换：
//   { data: { user: {...}, session: { access_token, user } }, error: null }

import authLocal from '../../server/authLocal.js'

let ready = null
function ensureReady() {
  if (!ready) {
    ready = authLocal.ensureAuthTables().catch((e) => {
      ready = null
      throw e
    })
  }
  return ready
}

function bearer(req) {
  const h = req.headers?.authorization || ''
  if (h.startsWith('Bearer ')) return h.slice(7).trim()
  return req.query?.token || req.body?.token || ''
}

function sessionPayload(user, token) {
  return {
    access_token: token,
    token_type: 'bearer',
    expires_in: 60 * 60 * 24 * 30,
    user: {
      id: user.id,
      aud: 'authenticated',
      role: 'authenticated',
      phone: user.phone || '',
      email: user.email || '',
      app_metadata: { provider: 'local', providers: ['local'] },
      user_metadata: { role: user.role || 'teacher', phone: user.phone || '' },
      created_at: user.created_at || new Date().toISOString(),
    },
  }
}

export default async function authHandler(req, res) {
  // 解析子路径：优先用 query.path（catch-all 风格），否则从 URL 中截取 /api/auth/ 之后的部分
  let path = ''
  const qp = req.query?.path
  if (typeof qp === 'string' && qp) {
    path = qp.replace(/^\/+/, '').split('?')[0]
  } else {
    const raw = req.url || ''
    const m = raw.match(/^\/api\/auth\/?(.*)$/)
    path = (m ? m[1] : '').split('?')[0].replace(/\/+$/, '')
  }
  const method = req.method || 'GET'
  const body = req.body && typeof req.body === 'object' ? req.body : {}

  try {
    await ensureReady()
  } catch (e) {
    return res.status(500).json({ data: null, error: { message: `认证模块初始化失败: ${e.message}` } })
  }

  try {
    // ---------- 注册 ----------
    if (path === 'register' && method === 'POST') {
      const { phone, email, password, role } = body
      const { user, token, isNew, welcomeBonus } = await authLocal.register({
        phone, email, password, role: role || 'teacher',
      })
      return res.status(200).json({
        data: { user, session: sessionPayload(user, token), isNew, welcomeBonus: welcomeBonus || 0 },
        error: null,
      })
    }

    // ---------- 登录 ----------
    if (path === 'login' && method === 'POST') {
      const { phone, email, password } = body
      const { user, token } = await authLocal.login({ phone, email, password })
      return res.status(200).json({
        data: { user, session: sessionPayload(user, token) },
        error: null,
      })
    }

    // ---------- 发送验证码 ----------
    if (path === 'send-otp' && method === 'POST') {
      const otp = authLocal.getTestOtp()
      return res.status(200).json({
        data: { sent: true, otp, message: '测试环境验证码已生成' },
        error: null,
      })
    }

    // ---------- 校验验证码 ----------
    if (path === 'verify-otp' && method === 'POST') {
      const ok = authLocal.verifyOtp(body.otp || body.token || body.code)
      return res.status(ok ? 200 : 400).json({
        data: ok ? { verified: true } : null,
        error: ok ? null : { message: '验证码不正确' },
      })
    }

    // ---------- 获取会话 ----------
    if ((path === 'session' || path === 'me') && method === 'GET') {
      const token = bearer(req)
      if (!token) {
        return res.status(200).json({ data: { session: null, user: null }, error: null })
      }
      const resolved = await authLocal.resolveSession(token)
      if (!resolved) {
        return res.status(200).json({ data: { session: null, user: null }, error: null })
      }
      return res.status(200).json({
        data: {
          session: sessionPayload(resolved.user, resolved.token),
          user: resolved.user,
        },
        error: null,
      })
    }

    // ---------- 注册引导资料 ----------
    if (path === 'profile' && method === 'POST') {
      const token = bearer(req)
      const resolved = token ? await authLocal.resolveSession(token) : null
      if (!resolved) {
        return res.status(401).json({ data: null, error: { message: '请先登录' } })
      }
      await authLocal.updateProfileExtras(resolved.user.id, body)
      return res.status(200).json({ data: { success: true }, error: null })
    }

    // ---------- 注销 ----------
    if (path === 'signout' && method === 'POST') {
      await authLocal.signOut(bearer(req))
      return res.status(200).json({ data: { success: true }, error: null })
    }

    // ---------- 健康检查 ----------
    if (path === 'health' && method === 'GET') {
      return res.status(200).json({
        success: true,
        backend: 'local-auth',
        testOtp: authLocal.getTestOtp(),
      })
    }

    return res.status(404).json({
      data: null,
      error: { message: `认证路由不存在: ${path}` },
    })
  } catch (e) {
    const msg = String(e?.message || e)
    const status = /不存在|错误|至少需要|请输入/.test(msg) ? 400 : 500
    return res.status(status).json({ data: null, error: { message: msg } })
  }
}
