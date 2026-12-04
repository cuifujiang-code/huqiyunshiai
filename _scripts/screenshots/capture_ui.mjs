/**
 * 第三阶段「明亮教育平台」真实浏览器截图工具
 * - 本地静态服务 dist_stage4_light + 只读 Mock API（避免污染线上）
 * - Edge headless via CDP，注入教师会话后逐页截图
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

const ROOT = process.cwd()
const DIST = path.join(ROOT, 'dist_stage4_light')
const OUT = path.join(ROOT, '_reports', 'ui_shots_stage4_light')
const PORT = 4173
const CDP_PORT = 9333

fs.mkdirSync(OUT, { recursive: true })

const USER = {
  id: 'teacher-demo',
  phone: '13800000000',
  role: 'teacher',
  created_at: new Date().toISOString(),
  full_name: '演示教师',
}
const STUDENT_USER = {
  id: 'student-demo',
  phone: '13900000001',
  role: 'student',
  created_at: new Date().toISOString(),
  full_name: '演示学生',
}
const currentUser = (req) => String(req.headers.authorization || '').includes('student') ? STUDENT_USER : USER

const thumbSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="132" height="168"><rect width="132" height="168" fill="#ffffff"/><rect x="0" y="0" width="132" height="10" fill="#165DFF"/><g fill="#D8DEE9"><rect x="14" y="28" width="90" height="6" rx="3"/><rect x="14" y="44" width="104" height="5" rx="2.5"/><rect x="14" y="58" width="96" height="5" rx="2.5"/><rect x="14" y="72" width="104" height="5" rx="2.5"/><rect x="14" y="86" width="74" height="5" rx="2.5"/><rect x="14" y="112" width="60" height="34" fill="#E8F3FF" rx="4"/></g></svg>`
const thumbDataUrl = `data:image/svg+xml;base64,${Buffer.from(thumbSvg).toString('base64')}`

const SAMPLE_RESOURCES = [
  { id: 'r1', title: '2026 浙江高考数学一轮复习·函数与导数精编卷', fileType: 'PDF', fileSize: 2480000, price: 12, badge: '精编', uploaderName: '金华一中 · 王老师', uploaderSchool: '金华一中', subject: '数学', grade: '高三', tags: ['导数', '高考真题'], viewCount: 328, downloadCount: 91, createdAt: new Date().toISOString(), previewUrl: thumbDataUrl },
  { id: 'r2', title: '高二下学期立体几何单元测试（含详细解析）', fileType: 'DOCX', fileSize: 860000, price: 0, badge: 'AI 安全认证', auditStatus: 'pass', uploaderName: '杭州二中 · 李老师', uploaderSchool: '杭州二中', subject: '数学', grade: '高二', tags: ['立体几何'], viewCount: 214, downloadCount: 66, createdAt: new Date().toISOString(), previewUrl: thumbDataUrl },
  { id: 'r3', title: '名校联考压轴题汇编（2024—2026）', fileType: 'PPTX', fileSize: 5200000, price: 20, badge: '独家', uploaderName: '宁波镇海 · 陈老师', uploaderSchool: '镇海中学', subject: '数学', grade: '高三', tags: ['压轴题'], viewCount: 502, downloadCount: 140, createdAt: new Date(Date.now() - 3 * 86400000).toISOString(), previewUrl: thumbDataUrl },
  { id: 'r4', title: '高一必修二概率统计导学案', fileType: 'DOCX', fileSize: 640000, price: 6, badge: '', uploaderName: '温州中学 · 张老师', uploaderSchool: '温州中学', subject: '数学', grade: '高一', tags: ['概率统计'], viewCount: 129, downloadCount: 32, createdAt: new Date(Date.now() - 20 * 86400000).toISOString(), previewUrl: thumbDataUrl },
  { id: 'r5', title: '解析几何专题训练（教师版）', fileType: 'PDF', fileSize: 1900000, price: 9, badge: '精编', uploaderName: '嘉兴一中 · 刘老师', uploaderSchool: '嘉兴一中', subject: '数学', grade: '高二', tags: ['解析几何'], viewCount: 276, downloadCount: 74, createdAt: new Date().toISOString(), previewUrl: thumbDataUrl },
  { id: 'r6', title: '2025 浙江选考模拟卷精选 10 套', fileType: 'ZIP', fileSize: 18400000, price: 25, badge: '', uploaderName: '华祺教研', uploaderSchool: '华祺云师', subject: '数学', grade: '高三', tags: ['模拟卷'], viewCount: 891, downloadCount: 231, createdAt: new Date().toISOString(), previewUrl: thumbDataUrl },
]

const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.mjs': 'text/javascript; charset=utf-8',
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`)
  const send = (obj, code = 200) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(obj))
  }

  if (url.pathname === '/api/auth/session') {
    const u = currentUser(req)
    return send({ data: { session: { access_token: u.role === 'student' ? 'mock-student-token' : 'mock-local-token', user: u, expires_in: 2592000 } } })
  }
  if (url.pathname === '/api/auth/me') return send({ data: { user: currentUser(req) } })
  if (url.pathname === '/api/auth/health') return send({ success: true })
  if (url.pathname === '/api/membership/status') {
    const membership = {
      membershipType: 'free', subscriptionStart: null, expiresAt: null,
      examGenerationsUsed: 0, diagnosisUsed: 0, perUseDiagnosisCredits: 0,
      hasUsedFreeDiagnosis: false, lastUsageResetMonth: '2026-11',
    }
    return send({ success: true, data: { status: {
      userId: USER.id, role: 'teacher', membershipType: 'free',
      subscriptionStart: null, expiresAt: null, isPaid: false,
      statusLabel: '免费版', membership,
      quota: { exam: { allowed: true, remaining: 3, limit: 3 }, diagnosis: { allowed: true, remaining: 1, limit: 1 } },
      source: 'local-postgresql', fetchedAt: new Date().toISOString(),
    } } })
  }
  if (url.pathname === '/api/resources') {
    return send({ success: true, items: SAMPLE_RESOURCES, total: SAMPLE_RESOURCES.length, page: 1, pageSize: 12 })
  }
  if (url.pathname === '/api/student/knowledge-radar') {
    return send({
      success: true, subject: '数学', totalMistakes: 37,
      dimensions: [
        { label: '函数与导数', score: 62, wrongCount: 9, avgLostRate: 0.38 },
        { label: '三角函数', score: 74, wrongCount: 4, avgLostRate: 0.21 },
        { label: '数列', score: 55, wrongCount: 11, avgLostRate: 0.45 },
        { label: '立体几何', score: 81, wrongCount: 3, avgLostRate: 0.16 },
        { label: '解析几何', score: 49, wrongCount: 8, avgLostRate: 0.51 },
        { label: '概率统计', score: 77, wrongCount: 2, avgLostRate: 0.12 },
      ],
    })
  }
  const analyticsHit = decodeURIComponent(url.pathname + url.search).includes('analytics/dashboard')
  if (analyticsHit) {
    return send({
      success: true,
      subject: '数学',
      total_questions: 1286,
      knowledge_heatmap: [
        { knowledge_point: '函数与导数', avg_error_rate: 0.58, question_count: 86, total_attempts: 412 },
        { knowledge_point: '立体几何', avg_error_rate: 0.44, question_count: 64, total_attempts: 288 },
        { knowledge_point: '解析几何', avg_error_rate: 0.36, question_count: 72, total_attempts: 301 },
        { knowledge_point: '概率统计', avg_error_rate: 0.22, question_count: 51, total_attempts: 196 },
        { knowledge_point: '数列', avg_error_rate: 0.18, question_count: 48, total_attempts: 173 },
        { knowledge_point: '三角函数', avg_error_rate: 0.12, question_count: 39, total_attempts: 144 },
      ],
      high_error_questions: [
        { id: 'q1', grade: '高三', question_type: '解答题', difficulty: '较难', error_rate: 0.72, avg_score_rate: 0.31, total_attempts: 88, knowledge_point: '导数与不等式', content_preview: '已知函数 $f(x)=x\\ln x-ax$，若 $f(x)\\geq 0$ 恒成立，求实数 $a$ 的取值范围。' },
        { id: 'q2', grade: '高二', question_type: '解答题', difficulty: '中等', error_rate: 0.51, avg_score_rate: 0.49, total_attempts: 64, knowledge_point: '空间向量', content_preview: '在正方体 $ABCD-A_1B_1C_1D_1$ 中，求异面直线 $AC_1$ 与 $BD$ 所成角。' },
      ],
    })
  }
  if (url.pathname.startsWith('/api/')) {
    // 其余接口统一返回安全空数据，保证页面 shell 正常渲染
    return send({ success: true, data: {}, items: [], total: 0, rows: [], list: [] })
  }

  let rel = decodeURIComponent(url.pathname)
  if (rel === '/' || rel.endsWith('/')) rel += 'index.html'
  const file = path.join(DIST, rel)
  if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    const fallback = path.join(DIST, 'index.html')
    res.writeHead(200, { 'Content-Type': mime['.html'] })
    return res.end(fs.readFileSync(fallback))
  }
  res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' })
  res.end(fs.readFileSync(file))
})

await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve))

const edgePath = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const profile = path.join(os.tmpdir(), `hq-edge-stage4-${Date.now()}`)
const edge = spawn(edgePath, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--hide-scrollbars', '--window-size=1440,1000',
  `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`,
  'about:blank',
], { stdio: 'ignore' })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function cdpTargets() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${CDP_PORT}/json`)
      const arr = await res.json()
      const page = arr.find((t) => t.type === 'page')
      if (page) return page
    } catch { /* 等待浏览器就绪 */ }
    await sleep(250)
  }
  throw new Error('Edge CDP 启动失败')
}

const target = await cdpTargets()
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
let msgId = 0
const pending = new Map()
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  }
}
function cmd(method, params = {}) {
  const id = ++msgId
  return new Promise((resolve) => {
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })
}

await cmd('Page.enable')
await cmd('Runtime.enable')
const authScript = await cmd('Page.addScriptToEvaluateOnNewDocument', {
  source: `
    localStorage.setItem('huaqi.auth.token', 'mock-local-token');
    localStorage.setItem('huaqi.auth.user', ${JSON.stringify(JSON.stringify(USER))});
  `,
})

const PAGES = [
  { name: '01_首页', url: '/' },
  { name: '02_教研资源库', url: '/teacher/resources' },
  { name: '03_学情看板', url: '/teacher/analytics' },
  { name: '04_教辅书工坊', url: '/teacher/book-builder' },
  { name: '05_我的空间', url: '/teacher/my-space' },
]

for (const p of PAGES) {
  await cmd('Page.navigate', { url: `http://127.0.0.1:${PORT}${p.url}` })
  await sleep(2600)
  const shot = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  if (shot.result?.data) {
    fs.writeFileSync(path.join(OUT, `${p.name}.png`), Buffer.from(shot.result.data, 'base64'))
    console.log('CAPTURED', p.name)
  } else {
    console.error('FAILED', p.name, JSON.stringify(shot.error || shot.result))
  }
}

// 追加：学生学情看板（青紫渐变雷达图）
if (authScript.result?.identifier) {
  await cmd('Page.removeScriptToEvaluateOnNewDocument', { identifier: authScript.result.identifier })
}
await cmd('Runtime.evaluate', {
  expression: `localStorage.setItem('huaqi.auth.token','mock-student-token');localStorage.setItem('huaqi.auth.user',${JSON.stringify(JSON.stringify(STUDENT_USER))});`,
})
await cmd('Page.navigate', { url: `http://127.0.0.1:${PORT}/student/dashboard` })
await sleep(2800)
const studentShot = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
if (studentShot.result?.data) {
  fs.writeFileSync(path.join(OUT, '06_学生学情看板雷达.png'), Buffer.from(studentShot.result.data, 'base64'))
  console.log('CAPTURED', '06_学生学情看板雷达')
}

ws.close()
edge.kill()
server.close()
console.log('OUT_DIR', OUT)
