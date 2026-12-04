/**
 * 500 题 A/B 测试 · 考察意图标签质量对比
 * ------------------------------------------------------------------
 * A 组：DeepSeek 生成 3 意图 + 豆包批判 → 采用「通过批判」的生成标签（剔除套话后最深的一条）
 * B 组：在 A 组基础上，再经主脑裁决器 brain-adjudicator 裁决 → 唯一最终意图
 *
 * 每题固定 2 次 API 调用（生成 + 批判），两组共享，成本不翻倍。
 * 并发可控（默认 4），断点续传（逐题写 ab500_progress.jsonl）。
 *
 * 运行：node _scripts/ab500_run.mjs [--limit=500] [--concurrency=4]
 */
import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'

const ROOT = process.cwd()
dotenv.config({ path: path.resolve(ROOT, '.env.local'), override: true })
dotenv.config()

const { callDeepSeekAI } = await import('../server/deepseekClient.js')
const { callDoubaoAI } = await import('../server/doubaoClient.js')
const { adjudicate, buzzRate } = await import('../agent/brain-adjudicator.js')
const { logAction } = await import('../agent/agent-action-log.js')

const arg = (k, d) => {
  const m = process.argv.find(a => a.startsWith(`--${k}=`))
  return m ? m.split('=')[1] : d
}
const LIMIT = Number(arg('limit', 500))
const CONC = Number(arg('concurrency', 4))

const QS = JSON.parse(fs.readFileSync(path.resolve(ROOT, '_reports/agent/ab500_questions.json'), 'utf-8'))
const questions = QS.slice(0, LIMIT)
const PROGRESS = path.resolve(ROOT, '_reports/agent/ab500_progress.jsonl')
const OUT = path.resolve(ROOT, '_reports/agent/ab500_results.json')

// 断点：已完成的 id（带 error 的残缺记录排除出 done，重启时重试）
const done = new Set()
if (fs.existsSync(PROGRESS)) {
  for (const line of fs.readFileSync(PROGRESS, 'utf-8').split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      if (!r.error && r.generator) done.add(r.id)
    } catch {}
  }
}

const GEN_SYS = `你是高中数学教研专家，擅长穿透题目表层、提炼真正的考察意图与思想方法。
只输出严格 JSON 数组，不要 markdown 代码块、不要解释。每道题输出恰好 3 个对象，字段：
{"intent":"这句话具体说明出题人想考什么（必须写清易错点/认知冲突，不许写'考查立体几何'这类章名）","method":"核心思想方法（一句话，可迁移到同类题）","depth":1到5的整数,"evidence":"题干中的哪个设计支撑这个判断"}
要求：三个意图必须分层——(1)概念/定义层 (2)方法/转化层 (3)陷阱/素养层；禁止套话；不要复述解题步骤。`

const CRITIC_SYS = `你是极其苛刻的高中数学命题审稿人。你的任务不是夸奖，而是找出"假大空"标签。
只输出严格 JSON 对象，不要 markdown 代码块、不要解释。字段：
{"buzzwords":["被判定为套话的标签原文"],"why":["一句话说明为什么它放到任何一道同章节题上都成立、因而无效"],"missing":["生成器漏掉的、这道题独有的深层意图"],"verdict":"一句话总评"}
判断标准：如果删掉题目-specific 信息后标签仍成立，就是套话；如果只写章名/通用能力词（逻辑推理、数学运算、建模），一律判为套话。`

function parseJson(raw) {
  let s = String(raw || '').trim()
  s = s.replace(/^```(?:json)?/i, '').replace(/```\s*$/, '').trim()
  const m = s.match(/[\[{][\s\S]*[\]}]/)
  if (!m) return null
  try { return JSON.parse(m[0]) } catch { return null }
}

/** A 组：从生成标签中剔除豆支点名的套话，取最深的一条 */
function pickGroupA(generator, critic) {
  const list = Array.isArray(generator) ? generator : []
  const buzz = new Set((critic?.buzzwords || []).map(x => String(x)))
  const filtered = list.filter(g => g && !buzz.has(String(g.intent)) && !buzz.has(String(g.method)))
  const pool = filtered.length ? filtered : list
  const best = [...pool].sort((a, b) => (Number(b.depth) || 0) - (Number(a.depth) || 0))[0]
  return {
    intent: best?.intent || '',
    method: best?.method || '',
    depth: Number(best?.depth) || 2,
    source: 'A:deepseek+critique',
  }
}

async function getBalance() {
  const key = process.env.DEEPSEEK_API_KEY
  if (!key) return null
  try {
    const r = await fetch('https://api.deepseek.com/user/balance', {
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10000),
    })
    if (!r.ok) return null
    const j = await r.json()
    const cny = (j.balance_infos || []).find(x => /cny|rmb/i.test(x.currency || '')) || j.balance_infos?.[0]
    return cny ? Number(cny.total_balance) : null
  } catch { return null }
}

let apiCalls = 0, apiFails = 0
const results = []
const t0 = Date.now()
const balBefore = await getBalance()

async function processOne(q) {
  const rec = { ...q, generator: null, critic: null, groupA: null, groupB: null, error: null }
  try {
    const rawGen = await callDeepSeekAI(GEN_SYS, `题目：\n${q.content}\n\n请输出 3 个考察意图。`, {
      maxTokens: 1600, temperature: 0.2, label: 'AB-Gen',
    })
    apiCalls++
    rec.generator = parseJson(rawGen)
  } catch (e) { apiFails++; rec.error = 'gen:' + (e?.message || e) }
  if (rec.generator) {
    try {
      const rawCritic = await callDoubaoAI(CRITIC_SYS,
        `题目：\n${q.content}\n\n生成器给出的 3 个考察意图：\n${JSON.stringify(rec.generator, null, 2)}\n\n请严格批判。`,
        { maxTokens: 1200, temperature: 0.1, label: 'AB-Critic' })
      apiCalls++
      rec.critic = parseJson(rawCritic)
    } catch (e) { apiFails++; rec.error = (rec.error || '') + ' critic:' + (e?.message || e) }
  }
  rec.groupA = pickGroupA(rec.generator, rec.critic)
  rec.groupB = adjudicate({ stem: q.content, generator: rec.generator, critic: rec.critic, tier: q.tier })
  rec.buzzA = buzzRate(rec.generator)
  return rec
}

// 简单并发池
const pending = questions.filter(q => !done.has(q.id))
console.log(`[AB500] total=${questions.length} done=${done.size} pending=${pending.length} conc=${CONC}`)
let idx = 0
async function worker() {
  while (idx < pending.length) {
    const q = pending[idx++]
    const rec = await processOne(q)
    results.push(rec)
    fs.appendFileSync(PROGRESS, JSON.stringify(rec) + '\n', 'utf-8')
    const n = results.length + done.size
    if (n % 25 === 0) console.log(`[AB500] ${n}/${questions.length} apiCalls=${apiCalls} fails=${apiFails}`)
  }
}
await Promise.all(Array.from({ length: Math.min(CONC, pending.length || 1) }, () => worker()))

const balAfter = await getBalance()

// 合并断点结果：同一 id 保留成功的版本（后写覆盖），跳过残缺记录
const byId = new Map()
if (fs.existsSync(PROGRESS)) {
  for (const line of fs.readFileSync(PROGRESS, 'utf-8').split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      const prev = byId.get(r.id)
      // 成功版本优先；同样成功则取后写
      if (!prev || (prev.error && !r.error) || (!prev.error && !r.error)) {
        if (!r.error || !prev) byId.set(r.id, r)
      }
    } catch {}
  }
}
const all = [...byId.values()]

const report = {
  ts: new Date().toISOString(),
  total: questions.length,
  apiCalls, apiFails,
  elapsedSec: Math.round((Date.now() - t0) / 1000),
  balance: { before: balBefore, after: balAfter, spent: (balBefore != null && balAfter != null) ? +(balBefore - balAfter).toFixed(4) : null },
  results: all,
}
fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf-8')

logAction({ actor: 'ab500', action: 'ab-test', decision: 'DONE',
  reason: `500题A/B测试完成，API调用${apiCalls}次，失败${apiFails}次`,
  details: { total: report.total, apiCalls, apiFails, spent: report.balance.spent, elapsedSec: report.elapsedSec } })

console.log(`\n[DONE] ${OUT}`)
console.log(`apiCalls=${apiCalls} fails=${apiFails} elapsed=${report.elapsedSec}s balance ${balBefore}→${balAfter} spent=${report.balance.spent}`)
