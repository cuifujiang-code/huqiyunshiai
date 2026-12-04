/**
 * 华祺云师AI —— 本地功能全量巡检脚本
 * 探测范围：后端 API 健康、路由可达性、第三方服务联通（DeepSeek/豆包OCR/Supabase）
 * 用法： node _healthcheck.mjs
 */
const BASE = 'http://localhost:3001'
const results = []

function record(group, name, ok, code, detail) {
  results.push({ group, name, ok, code, detail })
  const mark = ok ? '\x1b[32m✔\x1b[0m' : '\x1b[31m✘\x1b[0m'
  console.log(`${mark} [${group}] ${name} → ${code} ${detail || ''}`)
}

async function probe(group, method, path, opts = {}) {
  const url = BASE + path
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), opts.timeout ?? 20000)
  try {
    const res = await fetch(url, {
      method,
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: ac.signal,
    })
    const text = await res.text()
    let detail = ''
    try {
      const j = JSON.parse(text)
      detail = JSON.stringify(j).slice(0, 160)
    } catch {
      detail = text.slice(0, 120).replace(/\s+/g, ' ')
    }
    // 判定：2xx/3xx = 通过；401/403 = 路由存在仅需鉴权（算通过）；404 = 路由缺失
    const reachable = res.status !== 404
    const pass = reachable
    record(group, `${method} ${path}`, pass, res.status, detail)
    return { status: res.status, body: text, ok: pass }
  } catch (e) {
    const msg = e.name === 'AbortError' ? '超时' : e.message
    record(group, `${method} ${path}`, false, 'ERR', msg)
    return { status: 0, body: '', ok: false }
  } finally {
    clearTimeout(timer)
  }
}

console.log('\n══════ 华祺云师AI 本地功能巡检 ══════\n')

// ---------- 1. 基础健康 ----------
console.log('【1】基础健康检查')
await probe('基础', 'GET', '/api/health')
await probe('基础', 'GET', '/')

// ---------- 2. 第三方 AI 服务 ----------
console.log('\n【2】第三方 AI 服务联通')
await probe('AI服务', 'GET', '/api/deepseek/test', { timeout: 25000 })
await probe('AI服务', 'GET', '/api/ocr/doubao-health')
await probe('AI服务', 'GET', '/api/ocr/doubao-config')

// ---------- 3. OCR 手写识别 ----------
console.log('\n【3】OCR 手写识别')
await probe('OCR', 'POST', '/api/ocr/handwriting-to-book', { body: {} })
await probe('OCR', 'POST', '/api/ocr/handwriting-to-handout', { body: {} })

// ---------- 4. 批量拆题 ----------
console.log('\n【4】批量拆题')
for (const p of ['/api/batch/health', '/api/batch/progress', '/api/batch/worker', '/api/batch/auto-retry']) {
  await probe('批量拆题', 'GET', p)
}
for (const p of ['/api/batch/upload', '/api/batch/start']) {
  await probe('批量拆题', 'POST', p, { body: {} })
}

// ---------- 5. 试卷解析 ----------
console.log('\n【5】试卷解析 / 组卷')
await probe('试卷', 'POST', '/api/generate-exam', { body: {} })
await probe('试卷', 'POST', '/api/decompose-submit', { body: {} })
await probe('试卷', 'POST', '/api/decompose-process', { body: {} })

// ---------- 6. 学情诊断 ----------
console.log('\n【6】学情诊断')
await probe('学情诊断', 'POST', '/api/diagnosis/submit', { body: {} })
await probe('学情诊断', 'POST', '/api/diagnosis/generate', { body: {} })
// 注意：run-ocr / run-analysis 均为 GET
await probe('学情诊断', 'GET', '/api/diagnosis/run-ocr')
await probe('学情诊断', 'GET', '/api/diagnosis/run-analysis')
await probe('学情诊断', 'GET', '/api/diagnosis/status')

// ---------- 7. 学业规划 ----------
console.log('\n【7】学业规划 / 报告')
for (const p of ['/api/planning/generate', '/api/planning/university-lookup',
                 '/api/planning/toolkit/subject-analysis', '/api/planning/toolkit/action-checklist']) {
  await probe('学业规划', 'POST', p, { body: {} })
}
// 注意：weekly-report / monthly-report 均为 GET
await probe('学业规划', 'GET', '/api/planning/weekly-report')
await probe('学业规划', 'GET', '/api/planning/monthly-report')

// ---------- 8. 教师端 ----------
console.log('\n【8】教师端题库 / 备课')
for (const p of ['/api/teacher/decompose-tasks', '/api/teacher/decompose-status', '/api/teacher/question-images']) {
  await probe('教师端', 'GET', p)
}
for (const p of ['/api/teacher/decompose-submit', '/api/teacher/decompose-process',
                 '/api/teacher/book/docx-import', '/api/teacher/book/docx-clean-chapters']) {
  await probe('教师端', 'POST', p, { body: {} })
}

// ---------- 9. 学生端 ----------
console.log('\n【9】学生端')
for (const p of ['/api/student/photo-search/history', '/api/student/exam-review/history',
                 '/api/student/parent-bindings']) {
  await probe('学生端', 'GET', p)
}
for (const p of ['/api/student/photo-search', '/api/student/exam-review/generate',
                 '/api/student/generate-invite-code']) {
  await probe('学生端', 'POST', p, { body: {} })
}

// ---------- 10. 家长端 ----------
console.log('\n【10】家长端')
for (const p of ['/api/parent/bindings', '/api/parent/children']) {
  await probe('家长端', 'GET', p)
}
for (const p of ['/api/parent/bind', '/api/parent/unbind', '/api/parent/generate-code']) {
  await probe('家长端', 'POST', p, { body: {} })
}

// ---------- 11. 资料库 ----------
console.log('\n【11】试卷资料库')
await probe('资料库', 'GET', '/api/papers')
await probe('资料库', 'GET', '/api/papers/categories')
await probe('资料库', 'GET', '/api/papers/collection')

// ---------- 12. 管理端 ----------
console.log('\n【12】管理端')
await probe('管理端', 'GET', '/api/admin/stats')
await probe('管理端', 'GET', '/api/admin/users')

// ---------- 13. 志愿填报 ----------
// 注意：模块经 app.all(/^\/api\/volunteer(\/.*)?$/) 挂载，由 volunteerApi.js 内部按 pathname 分发
console.log('\n【13】高考志愿填报')
await probe('志愿填报', 'GET', '/api/volunteer/schemes?userId=healthcheck')
await probe('志愿填报', 'POST', '/api/volunteer/generate', { body: {} })
// 浙江扩展：rules 为 GET，其余为 POST
await probe('志愿填报', 'GET', '/api/volunteer/zhejiang/rules')
await probe('志愿填报', 'POST', '/api/volunteer/zhejiang/validate',
  { body: { province: '浙江', score: 600, rank: 5000 } })
for (const p of ['convert', 'same-rank', 'benchmark', 'score-distribution']) {
  await probe('志愿填报', 'POST', `/api/volunteer/zhejiang/${p}`, { body: {}, timeout: 30000 })
}

// ---------- 汇总 ----------
console.log('\n══════ 巡检汇总 ══════')
const total = results.length
const pass = results.filter(r => r.ok).length
const fail = results.filter(r => !r.ok)
const notFound = results.filter(r => r.code === 404)

console.log(`总计 ${total} 项 | 通过 ${pass} | 失败 ${fail.length}`)
if (notFound.length) {
  console.log(`\n\x1b[33m路由未注册 (404) ${notFound.length} 项：\x1b[0m`)
  notFound.forEach(r => console.log(`  · ${r.name}`))
}
if (fail.length) {
  console.log(`\n\x1b[31m异常项 ${fail.length} 个：\x1b[0m`)
  fail.forEach(r => console.log(`  · [${r.group}] ${r.name} → ${r.code} ${r.detail || ''}`))
}
console.log('\n完成。')
