/** 全局鉴权中间件回归测试（第二阶段 · 模块一）
 * 方案：读取真实 identityMiddleware.js，仅把 resolveIdentity 替换为 mock，
 * 其余中间件逻辑（白名单/覆盖/角色收口）原样执行。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const src = fs.readFileSync(path.join(ROOT, 'server/teacher/identityMiddleware.js'), 'utf8')

const mock = `
export async function resolveIdentity(req, res) {
  const h = String(req.headers?.authorization || '')
  if (!h.startsWith('Bearer ')) { res.status(401).json({ code: 'LOGIN_REQUIRED' }); return null }
  if (h.includes('invalid')) { res.status(401).json({ code: 'INVALID_TOKEN' }); return null }
  return { id: 'AUTH-USER-123', role: 'teacher', isBanned: false }
}
`
const mockPath = path.join(HERE, '_mock_identity_guard.mjs')
fs.writeFileSync(mockPath, mock)
const patched = src.replace(/from '\.\/identityGuard\.js'/, `from '${pathToFileURL(mockPath).href}'`)
const outPath = path.join(HERE, '_identity_middleware_under_test.mjs')
fs.writeFileSync(outPath, patched)
const { globalIdentityGuard } = await import(pathToFileURL(outPath).href + '?t=' + Date.now())

function run(p, method = 'GET', headers = {}, body = {}) {
  return new Promise((resolve) => {
    const req = { originalUrl: p, url: p, method, headers, body, query: {} }
    const state = { status: 200, body: null, nextCalled: false }
    const res = {
      status(s) { state.status = s; return this },
      json(b) { state.body = b; return this },
    }
    globalIdentityGuard(req, res, () => { state.nextCalled = true })
      .then(() => resolve({ req, state }))
  })
}

let passed = 0, failed = 0
const ok = (cond, name, extra = '') => {
  if (cond) { passed++; console.log('  ✅ ' + name) }
  else { failed++; console.log('  ❌ ' + name + (extra ? ' — ' + extra : '')) }
}
const bearer = { authorization: 'Bearer good-token' }

console.log('\n=== 全局鉴权中间件回归 ===')
{
  const r = await run('/api/health')
  ok(r.state.nextCalled && r.state.status === 200, '健康检查无需 Bearer 直接放行')
}
{
  const r = await run('/api/wallet/pay/notify/wechat', 'POST')
  ok(r.state.nextCalled && r.state.status === 200, '支付回调无需 Bearer 直接放行（验签独立）')
}
{
  const r = await run('/api/auth/login', 'POST')
  ok(r.state.nextCalled, '登录接口放行')
}
{
  const r = await run('/api/resources', 'GET')
  ok(r.state.nextCalled, '公开资源列表 GET 放行')
}
{
  const r = await run('/api/student/mistake-book', 'GET')
  ok(r.state.status === 401 && !r.state.nextCalled && r.req.body.userId === undefined,
    '学生错题本无 Bearer → 401 且未写入伪造身份')
}
{
  const r = await run('/api/student/mistake-book?userId=HACK', 'GET', bearer, { userId: 'HACK' })
  ok(r.state.nextCalled && r.req.body.userId === 'AUTH-USER-123',
    'body.userId 被 Bearer 身份覆盖', JSON.stringify(r.req.body))
  ok(r.req.query.userId === 'AUTH-USER-123',
    'query.userId 被覆盖（Express 5 getter 坑）', JSON.stringify(r.req.query))
}
{
  const r = await run('/api/membership/consume', 'POST', bearer, { userId: 'HACK', role: 'teacher', kind: 'exam' })
  ok(r.req.body.role === 'teacher' && r.req.body.userId === 'AUTH-USER-123',
    '会员额度接口角色/身份均不可客户端自报')
}
{
  const r = await run('/api/membership/consume', 'POST', { authorization: 'Bearer invalid-token' }, { userId: 'HACK' })
  ok(r.state.status === 401 && !r.state.nextCalled, '无效 Bearer → 401')
}
{
  const r = await run('/api/admin/ban-user', 'POST', bearer, { userId: 'TARGET-USER' })
  ok(r.req.body.userId === 'TARGET-USER', 'Admin 接口 body.userId 是操作目标，不被覆盖')
}
{
  const r = await run('/api/resources/abc/review', 'POST', bearer, { userId: 'HACK' })
  ok(r.req.body.userId === 'HACK', 'Admin Token 审核通道不覆盖目标身份')
}
console.log(`\n========== ${passed} 通过 / ${failed} 失败 ==========`)
fs.unlinkSync(mockPath)
fs.unlinkSync(outPath)
process.exit(failed ? 1 : 0)
