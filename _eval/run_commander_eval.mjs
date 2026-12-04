/**
 * 用「总指挥官」重跑黄金测试集
 * ------------------------------------------------------------------
 * 每题按环节调用 /api/agent/commander/run（走 server 进程，看板实时可见）
 * 指挥官内部：执行 → QA → 失败 → Fixer → 再 QA（最多 3 次）
 *
 * 用法：
 *   node run_commander_eval.mjs              # 全部 10 题
 *   node run_commander_eval.mjs g02 g04 g05  # 指定题
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_ROOT = fs.existsSync('/var/teacher-api') ? '/var/teacher-api' : path.resolve(HERE, '..', 'teacher-api')

const { createSession } = await import(`file://${APP_ROOT}/server/authLocal.js`)
const TOKEN = await createSession('a0000000-0000-4000-8000-000000009999')
// 202 异步接单后需要管理员令牌轮询任务详情
const ADMIN = await createSession('a0000000-0000-4000-8000-000000000088')
const BASE = 'https://huqiyunshiai.online'

const questions = JSON.parse(fs.readFileSync(path.join(HERE, 'golden_dataset', 'questions.json'), 'utf8'))
const only = process.argv.slice(2)
const targets = only.length ? questions.filter((q) => only.includes(q.case_id)) : questions

async function waitTask(taskId, timeoutMs = 300000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/admin/commander/task/${taskId}`, {
        headers: { Authorization: `Bearer ${ADMIN}` },
        signal: AbortSignal.timeout(20000),
      })
      const j = await r.json()
      if (!j.success) return { success: false, status: 'poll_error', error: j.message, taskId }
      const t = j.task
      if (t.status !== 'running') {
        return { success: t.status === 'success', status: t.status, taskId,
          attempt: t.attempt, autoFixCount: t.autoFixCount,
          product: t.product || null, qa: t.qa || null, error: t.error || '' }
      }
    } catch { /* 网络抖动继续轮询 */ }
    await new Promise((r) => setTimeout(r, 2000))
  }
  return { success: false, status: 'poll_timeout', error: '轮询超时', taskId }
}

async function callCommander(body, timeoutMs = 300000) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const r = await fetch(BASE + '/api/agent/commander/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    const j = await r.json()
    // 202 = 已入队，轮询任务详情拿到终态
    if (r.status === 202 && j.taskId) return await waitTask(j.taskId, timeoutMs)
    return j
  } finally { clearTimeout(timer) }
}

async function fetchDataUrl(url) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(20000) })
    if (!r.ok) return null
    const buf = Buffer.from(await r.arrayBuffer())
    return { dataUrl: `data:${r.headers.get('content-type') || 'image/png'};base64,${buf.toString('base64')}`, buf }
  } catch { return null }
}

const rows = []
for (const q of targets) {
  console.log(`\n──── ${q.case_id} [${q.category}] ${q.note}`)
  const row = { case_id: q.case_id, category: q.category, parse: null, layout: null, draw: null }

  // ① 解析
  try {
    const pr = await callCommander({
      agentType: 'parse', caseId: q.case_id,
      payload: { ocrText: q.ocr_text, answer: q.answer, caseId: q.case_id },
      expected: { required_options: q.expect.required_options, require_summary: true },
    })
    row.parse = { ok: pr.success === true, status: pr.status, attempt: pr.taskId ? undefined : undefined, qa: pr.qa?.verdict }
    // 从 tasks 拿 attempt 信息（指挥官内部已记录）
    console.log(`  解析: ${pr.success ? 'PASS' : pr.status} · QA=${pr.qa?.verdict || '-'}`)
    if (pr.product?.markdown) row._markdown = pr.product.markdown
    if (pr.product?.summary) row._summary = pr.product.summary
  } catch (e) {
    row.parse = { ok: false, status: 'error', err: String(e?.message || e).slice(0, 80) }
    console.log('  解析: ERROR', e?.message)
  }

  // ② 排版
  const md = row._markdown || `# 试卷名称：评测卷\n\n## 三、解答题\n1. ${String(q.ocr_text).slice(0, 300)}`
  try {
    const lr = await callCommander({
      agentType: 'layout', caseId: q.case_id,
      payload: { markdown: md, layout: { columns: 1, answerSpace: 'medium' } },
      expected: { require_answer_space: q.expect.require_answer_space },
    })
    row.layout = { ok: lr.success === true, status: lr.status, qa: lr.qa?.verdict }
    console.log(`  排版: ${lr.success ? 'PASS' : lr.status} · QA=${lr.qa?.verdict || '-'}`)
  } catch (e) {
    row.layout = { ok: false, status: 'error', err: String(e?.message || e).slice(0, 80) }
    console.log('  排版: ERROR', e?.message)
  }

  // ③ 绘图
  if (q.has_figure && !q.force_missing_figure && q.figure_src) {
    const got = await fetchDataUrl(q.figure_src)
    if (!got) {
      row.draw = { ok: false, status: 'download_fail' }
      console.log('  绘图: 原图下载失败')
    } else {
      const tmpIn = `/tmp/${q.case_id}_input.png`
      fs.writeFileSync(tmpIn, got.buf)
      try {
        const dr = await callCommander({
          agentType: 'draw', caseId: q.case_id,
          payload: { mode: 'cv', subjectImage: got.dataUrl, inputPath: tmpIn, stem: q.ocr_text.slice(0, 300) },
          expected: {},
        })
        row.draw = { ok: dr.success === true, status: dr.status, qa: dr.qa?.verdict, mode: dr.product?.mode }
        console.log(`  绘图(CV): ${dr.success ? 'PASS' : dr.status} · QA=${dr.qa?.verdict || '-'}`)
      } catch (e) {
        row.draw = { ok: false, status: 'error', err: String(e?.message || e).slice(0, 80) }
        console.log('  绘图: ERROR', e?.message)
      }
    }
  } else if (q.category === 'fold') {
    try {
      const dr = await callCommander({
        agentType: 'draw', caseId: q.case_id,
        payload: { mode: 'ggb', stem: q.ocr_text.slice(0, 300) },
        expected: {},
      })
      row.draw = { ok: dr.success === true, status: dr.status, qa: dr.qa?.verdict, mode: dr.product?.mode }
      console.log(`  绘图(GGB): ${dr.success ? 'PASS' : dr.status} · QA=${dr.qa?.verdict || '-'} · mode=${dr.product?.mode || '-'}`)
    } catch (e) {
      row.draw = { ok: false, status: 'error', err: String(e?.message || e).slice(0, 80) }
      console.log('  绘图: ERROR', e?.message)
    }
  } else {
    row.draw = { ok: null, status: 'skip' }
    console.log('  绘图: —— 跳过')
  }

  rows.push(row)
}

// 汇总
const count = (k) => {
  const valid = rows.filter((r) => r[k] && r[k].ok !== null && r[k].status !== 'skip')
  return { pass: valid.filter((r) => r[k].ok).length, total: valid.length }
}
const parseC = count('parse'), layoutC = count('layout'), drawC = count('draw')
const overall = rows.filter((r) => r.parse?.ok && r.layout?.ok && (r.draw?.ok === null || r.draw?.ok)).length

console.log('\n' + '='.repeat(70))
console.log('case  category        解析   绘图    排版')
for (const r of rows) {
  const f = (v) => v?.ok === null ? ' — ' : v?.ok === false ? 'FAIL' : 'PASS'
  console.log(`${r.case_id}  ${String(r.category).padEnd(14)}  ${f(r.parse).padEnd(5)} ${f(r.draw).padEnd(6)} ${f(r.layout)}`)
}
console.log('-'.repeat(70))
console.log(`解析：${parseC.pass}/${parseC.total}   绘图：${drawC.pass}/${drawC.total}   排版：${layoutC.pass}/${layoutC.total}`)
console.log(`全环节通过：${overall}/${rows.length}`)

const out = { at: new Date().toISOString(), mode: 'commander', rows, summary: { parse: parseC, layout: layoutC, draw: drawC, overall, total: rows.length } }
fs.writeFileSync(path.join(HERE, 'golden_dataset', 'last_commander_eval.json'), JSON.stringify(out, null, 2), 'utf8')
console.log('已写入 last_commander_eval.json')
