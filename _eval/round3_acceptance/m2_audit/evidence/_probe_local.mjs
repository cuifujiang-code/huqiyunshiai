/**
 * M2 入口审计 · 本地确定性探针（不发网络请求、不调用真实 AI、不写业务文件）
 * 运行：cd teacher-api && node ..\_eval\round3_acceptance\m2_audit\evidence\_probe_local.mjs
 */
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..', '..', '..')       // _eval/round3_acceptance/m2_audit/evidence -> repo root
const APP = path.join(REPO, 'teacher-api')
const mod = (rel) => import(pathToFileURL(path.join(APP, rel)).href)
const results = []
const rec = (name, pass, detail) => { results.push({ name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} | ${name} | ${detail}`) }

// ── A. 复用结构化结果：客户端 figures 直通校验 ────────────────────────────
{
  const { normalizeStructuredInput } = await mod('server/paperTools/structuredPaper.js')
  const md = '# 测试卷\n\n1. 如图，正方体 ABCD-A1B1C1D1 中，求体积。\n'
  const base = { markdown: md, title: '测试卷' }
  const forgedClean = normalizeStructuredInput({ ...base, figures: [{
    id: 'f1', caption: 'x', dataUrl: 'data:image/png;base64,iVBORw0KGgo=', source: 'original-crop',
    note: '原卷实拍裁切（已过脏图门禁）',
  }] })
  rec('复用：伪造「original-crop+已过脏图门禁」被接受', forgedClean?.figures?.length === 1 && !!forgedClean.figures[0].dataUrl,
    `figures=${forgedClean?.figures?.length} source=${forgedClean?.figures?.[0]?.source} dataUrl保留=${!!forgedClean?.figures?.[0]?.dataUrl}`)

  const stale = normalizeStructuredInput({ ...base, figures: [{
    id: 'f2', caption: 'x', dataUrl: 'data:image/png;base64,iVBORw0KGgo=', source: 'original-crop', note: '原卷实拍裁切',
  }] })
  rec('复用：旧裁切图（无门禁标记）被 fail-closed 清空', (stale?.figures?.length || 0) === 0, `figures=${stale?.figures?.length}`)

  const spoof = normalizeStructuredInput({ ...base, figures: [{
    id: 'f3', caption: 'x', dataUrl: 'data:image/png;base64,iVBORw0KGgo=', source: 'tight-visual', note: '任意',
  }] })
  rec('复用：source=tight-visual 可自报，且不加脚注', spoof?.figures?.length === 1 && spoof.figures[0].footnote === undefined,
    `source=${spoof?.figures?.[0]?.source} footnote=${String(spoof?.figures?.[0]?.footnote)}`)

  const inject = normalizeStructuredInput({ ...base, figures: [{
    id: 'f4', caption: 'x', dataUrl: 'https://evil.example/a.png" onerror="alert(1)', source: 'redrawn-commander',
  }] })
  rec('复用：http(s) dataUrl 放行（HTML 注入/SSRF 面）', inject?.figures?.length === 1,
    `url=${inject?.figures?.[0]?.dataUrl}`)

  const big = normalizeStructuredInput({ markdown: '# 标题\n\n' + 'x'.repeat(1024 * 1024), figures: [] })
  rec('复用：1MB markdown 无长度上限被接受', !!big && big.markdown.length > 1024 * 1024, `len=${big?.markdown?.length}`)
}

// ── B. 确定性几何断言（0 网络） ─────────────────────────────────────────
{
  const { assertFigureGeometry } = await mod('server/paperTools/figureGeometryAssert.js')
  const specs = [
    ['cube', { shape: 'cube' }],
    ['cuboid', { shape: 'cuboid' }],
    ['pyramid4 正方形底', { shape: 'pyramid4', base: { kind: 'square', side: 2 } }],
    ['pyramid4 菱形底', { shape: 'pyramid4', base: { kind: 'rhombus', side: 2, angleDeg: 60 } }],
    ['pyramid4 PA⊥底', { shape: 'pyramid4', apexAt: 'A', apexHeight: 2 }],
    ['pyramid3', { shape: 'pyramid3' }],
    ['prism3', { shape: 'prism3' }],
    ['prism4', { shape: 'prism4' }],
  ]
  const fails = []
  for (const [n, s] of specs) { const r = assertFigureGeometry(s); if (!r.ok) fails.push(`${n}:${r.checks.filter((c) => !c.ok).map((c) => c.code).join(',')}`) }
  rec('确定性几何断言：8 种标准体', fails.length === 0, fails.length ? fails.join(' | ') : '8/8 全绿')

  // 越界/非法 spec 应被断言或结构体检拦截
  const { failingChecks } = await mod('server/paperTools/figureGeometryAssert.js')
  const bad = failingChecks({ shape: 'pyramid4', base: { kind: 'square', side: 2 }, extraPoints: { E: { edge: ['P', 'C'], t: 0.5 } }, extraSegments: [['A', 'C']] })
  rec('几何断言能抓出被遮挡实线（FIGURE_HIDDEN_LINE_BAD）', bad.failures.some((f) => f.code === 'FIGURE_HIDDEN_LINE_BAD'), `failures=${bad.failures.map((f) => f.code).join(',')}`)

  const { validateSpec } = await mod('server/paperTools/figureSpecRedraw.js')
  const badSpecs = [
    ['未知几何体', { shape: 'hexahedron' }],
    ['apexAt 不在底顶点', { shape: 'pyramid4', base: { kind: 'square', side: 2 }, apexAt: 'Z' }],
    ['分点 t 越界', { shape: 'cube', extraPoints: { E: { edge: ['A', 'B'], t: 2 } } }],
    ['菱形底缺 side', { shape: 'pyramid4', base: { kind: 'rhombus', angleDeg: 60 } }],
  ]
  const missed = badSpecs.filter(([, s]) => validateSpec(s).length === 0).map(([n]) => n)
  rec('specRedraw.validateSpec 拦截非法结构（4 类）', missed.length === 0, missed.length ? '未拦截:' + missed.join(',') : '4/4 均被拦截')
}

// ── C. 并发闸门 / 墙钟（0 网络） ──────────────────────────────────────
{
  const { pipelineLimit, gateStats, makeDeadline } = await mod('server/agent/concurrencyGate.js')
  let active = 0, peak = 0
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  await Promise.all(Array.from({ length: 9 }, () => pipelineLimit(async () => {
    active += 1; peak = Math.max(peak, active); await sleep(120); active -= 1
  })))
  const st = gateStats()
  rec('并发闸门：9 并发峰值 ≤ max', peak <= st.max, `峰值=${peak} max=${st.max} pending=${st.pending}`)

  const d = makeDeadline(120, 'probe')
  await sleep(250)
  let aborted = false
  try { d.throwIfExpired() } catch (e) { aborted = e.code === 'WALL_CLOCK_BUDGET_EXCEEDED' }
  d.clear()
  rec('墙钟预算：超时抛 WALL_CLOCK_BUDGET_EXCEEDED', aborted && d.expired(), `aborted=${aborted} signalAborted=${d.signal.aborted}`)
}

// ── D. 记忆库复用前确定性复核（0 网络） ────────────────────────────────
{
  const { guardMemoryParams } = await mod('server/agent/memoryBank.js')
  const stem = '如图，在三棱锥 A-C-D 中，AC⊥CD，求二面角。'
  const bad = guardMemoryParams({ stem, params: { constraints: { vertices: { A: [0, 0, 0], B: [1, 0, 0], C: [1, 1, 0], D: [0, 1, 0] }, hinge: ['A', 'C'], moving_points: ['B'] } } })
  const good = guardMemoryParams({ stem, params: { constraints: { vertices: { A: [0, 0, 0], C: [1, 0, 0], D: [1, 1, 0] }, hinge: ['A', 'C'], moving_points: ['D'] } } })
  rec('记忆复核：拦截题干未出现的点 B', bad.ok === false, `ok=${bad.ok} reason=${bad.reason}`)
  rec('记忆复核：点集一致放行', good.ok === true, `ok=${good.ok} reason=${good.reason}`)
}

// ── E. 全局身份守卫（stub req/res，无 DB；验签失败在查询前返回） ─────────
{
  const { globalIdentityGuard } = await mod('server/teacher/identityMiddleware.js')
  const mkRes = () => {
    const r = { statusCode: 0, body: null, headersSent: false }
    r.status = (c) => { r.statusCode = c; return r }
    r.json = (b) => { r.body = b; return r }
    return r
  }
  const call = async (pathname, method = 'POST', { headers = {}, body = {} } = {}) => {
    const req = { originalUrl: pathname, url: pathname, method, headers, body, query: {} }
    const res = mkRes()
    let nextCalled = false
    await globalIdentityGuard(req, res, () => { nextCalled = true })
    return { nextCalled, status: res.statusCode, body: res.body, identity: req.identity, req }
  }

  const p1 = await call('/api/paper-tools/parse')
  rec('身份：未登录 POST /api/paper-tools/parse → 401', p1.status === 401 && !p1.nextCalled, JSON.stringify(p1.body))

  const p2 = await call('/api/paper-tools/parse', 'POST', { headers: { authorization: 'Bearer 伪造.token' } })
  rec('身份：伪造 Bearer → 401 INVALID_TOKEN', p2.status === 401 && p2.body?.code === 'INVALID_TOKEN', JSON.stringify(p2.body))

  const p3 = await call('/api/paper-tools/images-to-pdf', 'POST', { headers: { 'x-user-id': 'victim', 'x-teacher-id': 'victim' }, body: { userId: 'victim', teacherId: 'victim' } })
  const bodyOverwritten = p3.req.body.userId === undefined && p3.req.body.teacherId === undefined
  rec('身份：伪造 header/body userId 不能通过（无 Bearer 直接 401）', p3.status === 401 && !p3.nextCalled, `status=${p3.status} bodyKeys=${Object.keys(p3.req.body).join(',')}`)

  for (const [p, m] of [['/api/batch/worker', 'POST'], ['/api/debug-tasks', 'GET'], ['/api/ai/orchestrate', 'POST'], ['/api/decompose-process', 'POST'], ['/api/batch/health', 'GET'], ['/api/agent/artifacts/x.png', 'GET']]) {
    const r = await call(p, m)
    rec(`白名单：${m} ${p} 无身份直接放行`, r.nextCalled === true && !r.identity, `next=${r.nextCalled} identity=${String(r.identity)}`)
  }
}

const pass = results.filter((r) => r.pass).length
console.log(`\n===== 本地探针：${pass}/${results.length} =====`)
fs.writeFileSync(path.join(HERE, 'local_probe_result.json'), JSON.stringify({ at: new Date().toISOString(), pass, total: results.length, results }, null, 2), 'utf8')
process.exit(0)
