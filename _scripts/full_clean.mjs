/**
 * 全量题库分级清洗 · 25,300 题
 * ------------------------------------------------------------------
 * 策略（来自 227 题 A/B 实测结论）：
 *   常规题      : DeepSeek 生成 3 意图 + 豆包批判 → 本地取最深（主脑收益 -0.03，不介入）
 *   高难题      : DeepSeek 生成 + 豆包批判 → 主脑 brain-adjudicator 裁决（收益 +0.39）
 *   低置信题    : 豆包批判判 buzzwords>=2 或 missing>=1 → 主脑裁决
 *
 * 主脑裁决为本地规则，零 API 成本；烧钱点只在 DeepSeek(生成)+豆包(批判)。
 * 护栏：余额保护线 + 断点续传 + 高难题优先 + token 记账（沿用统一 usage.jsonl）。
 *
 * 运行：
 *   node _scripts/full_clean.mjs --smoke --limit=6       # 冒烟
 *   node _scripts/full_clean.mjs --concurrency=6         # 全量
 *   node _scripts/full_clean.mjs --min-balance=3         # 余额低于3元暂停
 *   node _scripts/full_clean.mjs --lean                  # 省钱：常规题跳过豆包批判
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

const arg = (k, d) => { const m = process.argv.find(a => a.startsWith(`--${k}=`)); return m ? m.split('=')[1] : d }
const CONC = Number(arg('concurrency', 6))
const MIN_BALANCE = Number(arg('min-balance', 3))
const LIMIT = Number(arg('limit', 0))
const LEAN = process.argv.includes('--lean')
const SMOKE = process.argv.includes('--smoke')

const QBANK = 'D:/华祺云师_考情卷库/_temp/_all_questions.json'
const PROGRESS = path.resolve(ROOT, '_reports/agent/full_clean_progress.jsonl')
const OUT = path.resolve(ROOT, '_reports/agent/intent_store.json')
const LOG = path.resolve(ROOT, '_reports/agent/full_clean.log')
const BALLOG = path.resolve(ROOT, '_reports/agent/full_clean_balance.jsonl')

const log = (s) => {
  const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${s}`
  console.log(line)
  fs.appendFileSync(LOG, line + '\n', 'utf8')
}

// ---- 分级正则（复用 ab500_prepare 口径）----
const RE_NEWDEF = /新定义|定义一种|定义新运算|牛顿列|不动点|稳定点|规定[:：]/
const RE_SOLID = /二面角|动点|法向量|翻折|折叠|空间向量|棱柱|棱锥|正方体|轨迹|点P|点M|截面/
const RE_DERIV = /导数|恒成立|极值点|零点个数|分离参数|f.{0,3}\(.x.\).*≥|求实数.{0,4}取值范围/
const HARD = new Set(['newdef', 'solid', 'deriv'])

function tierOf(s, kp = '') {
  const t = `${s || ''} ${kp || ''}`
  if (RE_NEWDEF.test(t)) return 'newdef'
  if (RE_SOLID.test(t)) return 'solid'
  if (RE_DERIV.test(t)) return 'deriv'
  return 'normal'
}

const GEN_SYS = `你是高中数学教研专家，擅长穿透题目表层、提炼真正的考察意图与思想方法。
只输出严格 JSON 数组，不要 markdown 代码块、不要解释。每道题输出恰好 3 个对象，字段：
{"intent":"这句话具体说明出题人想考什么（必须写清易错点/认知冲突，不许写'考查立体几何'这类章名）","method":"核心思想方法（一句话，可迁移到同类题，不超过16字）","depth":1到5的整数,"evidence":"题干中的哪个设计支撑这个判断"}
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

/** A 组：剔除豆支点名的套话，取最深的一条 */
function pickGroupA(generator, critic) {
  const list = Array.isArray(generator) ? generator : []
  const buzz = new Set((critic?.buzzwords || []).map(x => String(x)))
  const filtered = list.filter(g => g && !buzz.has(String(g.intent)) && !buzz.has(String(g.method)))
  const pool = filtered.length ? filtered : list
  const best = [...pool].sort((a, b) => (Number(b.depth) || 0) - (Number(a.depth) || 0))[0]
  let m = String(best?.method || '').trim()
  if (m.length > 16) m = '条件结构化转化'
  return { intent: best?.intent || '', method: m || '条件结构化转化', depth: Number(best?.depth) || 2, source: 'A:deepseek+critique' }
}

let balFailStreak = 0  // 余额查询连续失败次数（保守暂停，避免余额未知时裸奔烧钱）
const MAX_BAL_FAIL = 5 // 连续 5 次（≈5 分钟）查不到余额即优雅暂停
async function getBalance() {
  const key = process.env.DEEPSEEK_API_KEY
  if (!key) return null
  try {
    const r = await fetch('https://api.deepseek.com/user/balance', {
      headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(12000),
    })
    if (!r.ok) { balFailStreak++; return null }
    const j = await r.json()
    const c = (j.balance_infos || []).find(x => /cny|rmb/i.test(x.currency || '')) || j.balance_infos?.[0]
    const val = c ? Number(c.total_balance) : null
    if (val == null || !Number.isFinite(val)) { balFailStreak++; return null }
    balFailStreak = 0
    return val
  } catch { balFailStreak++; return null }
}

// ---- 读题库 ----
const rawBank = JSON.parse(fs.readFileSync(QBANK, 'utf-8'))
let questions = rawBank
  .map(q => ({
    id: q.md5,
    content: String(q.s || '').slice(0, 1600),
    knowledge_point: String(q.kp || ''),
    grade: q.g || '', term: q.t || '',
    tier: tierOf(q.s, q.kp),
  }))
  .filter(q => q.content.length >= 40)

// 高难题优先：即使余额不足，核心难题先清洗完
questions.sort((a, b) => (HARD.has(b.tier) ? 1 : 0) - (HARD.has(a.tier) ? 1 : 0))
if (LIMIT) questions = questions.slice(0, LIMIT)
if (SMOKE) {
  const pick = { newdef: 1, solid: 1, deriv: 1, normal: 3 }
  const seen = {}
  questions = questions.filter(q => { const n = seen[q.tier] = (seen[q.tier] || 0) + 1; return n <= (pick[q.tier] || 0) })
}

// ---- 断点续传 ----
const done = new Set()
if (fs.existsSync(PROGRESS)) {
  for (const line of fs.readFileSync(PROGRESS, 'utf-8').split('\n')) {
    if (!line.trim()) continue
    try { const r = JSON.parse(line); if (r.ok) done.add(r.id) } catch {}
  }
}
const pending = questions.filter(q => !done.has(q.id))

log(`[FC] total=${questions.length} done=${done.size} pending=${pending.length} conc=${CONC} lean=${LEAN} minBal=${MIN_BALANCE}`)
const tierStat = {}
for (const q of questions) tierStat[q.tier] = (tierStat[q.tier] || 0) + 1
log(`[FC] tier 分布: ${JSON.stringify(tierStat)}`)

// ---- 余额缓存（60s 查一次，避免打 API）----
let lastBalCheck = 0, cachedBal = await getBalance()
lastBalCheck = Date.now()
if (cachedBal != null) fs.appendFileSync(BALLOG, JSON.stringify({ ts: new Date().toISOString(), balance: cachedBal }) + '\n')
log(`[FC] 起始余额 ${cachedBal == null ? '未知' : cachedBal + ' 元'}`)

async function balance() {
  const now = Date.now()
  // 接近保护线（<保护线+5元）时强制每次实时查，避免 60s 缓存窗口内超花
  const nearLine = cachedBal != null && cachedBal < MIN_BALANCE + 5
  if (nearLine || now - lastBalCheck > 60000 || cachedBal == null) {
    cachedBal = await getBalance()
    lastBalCheck = now
    if (cachedBal != null) fs.appendFileSync(BALLOG, JSON.stringify({ ts: new Date().toISOString(), balance: cachedBal }) + '\n')
  }
  return cachedBal
}

/** 快照：把 progress 合并成 intent_store.json 供 business-bridge 直接消费 */
function snapshot() {
  const byId = new Map()
  if (fs.existsSync(PROGRESS)) {
    for (const line of fs.readFileSync(PROGRESS, 'utf-8').split('\n')) {
      if (!line.trim()) continue
      try { const r = JSON.parse(line); if (r.ok) byId.set(r.id, r) } catch {}
    }
  }
  fs.writeFileSync(OUT, JSON.stringify(Object.fromEntries(byId), null, 0), 'utf8')
  return byId.size
}

async function processOne(q) {
  const rec = { id: q.id, tier: q.tier, kp: q.knowledge_point, grade: q.grade, term: q.term,
                stem: q.content.slice(0, 90), ok: false, error: null, brain: false }
  let gen = null, critic = null
  try {
    const rawGen = await callDeepSeekAI(GEN_SYS, `题目：\n${q.content}\n\n请输出 3 个考察意图。`, {
      maxTokens: 1400, temperature: 0.2, label: 'FC-Gen',
    })
    gen = parseJson(rawGen)
  } catch (e) { rec.error = 'gen:' + String(e?.message || e).slice(0, 120) }

  // 豆包批判：高难题必做；常规题 lean 模式跳过（省钱）
  const doCritic = HARD.has(q.tier) || !LEAN
  if (gen && doCritic) {
    try {
      const rawCritic = await callDoubaoAI(CRITIC_SYS,
        `题目：\n${q.content}\n\n生成器给出的 3 个考察意图：\n${JSON.stringify(gen, null, 2)}\n\n请严格批判。`,
        { maxTokens: 1000, temperature: 0.1, label: 'FC-Critic' })
      critic = parseJson(rawCritic)
    } catch (e) { rec.error = (rec.error || '') + ' critic:' + String(e?.message || e).slice(0, 120) }
  }

  // 低置信判定
  const buzzCnt = (critic?.buzzwords || []).length
  const missCnt = (critic?.missing || []).length
  const lowConf = !!critic && (buzzCnt >= 2 || missCnt >= 1)

  // 分级决策：高难 or 低置信 → 主脑裁决
  let final
  if (HARD.has(q.tier) || lowConf) {
    final = adjudicate({ stem: q.content, generator: gen, critic, tier: q.tier })
    rec.brain = true
    rec.brainReason = HARD.has(q.tier) ? 'hard-tier' : (lowConf ? 'low-confidence' : '')
  } else {
    final = pickGroupA(gen, critic)
  }
  rec.intent = final?.intent || ''
  rec.method = final?.method || ''
  rec.depth = Number(final?.depth) || 0
  rec.source = final?.source || ''
  rec.genBuzz = gen ? buzzRate(gen) : 1
  rec.ok = !!(rec.method && rec.intent)
  return rec
}

// ---- 并发池 + 余额保护 ----
let cursor = 0, wrote = 0, brainCnt = 0, apiCalls = 0, apiFails = 0, paused = false, pauseReason = ''
const t0 = Date.now()
async function worker() {
  while (cursor < pending.length && !paused) {
    const bal = await balance()
    // 优雅暂停判定：① 余额明确低于保护线 ② 连续查不到余额（避免裸奔烧钱）
    if (bal != null && bal < MIN_BALANCE) {
      paused = true
      pauseReason = `余额 ${bal} 元 < 保护线 ${MIN_BALANCE} 元`
      log(`[PAUSE] ${pauseReason}，暂停（断点已保存，充值后重跑同一命令即可续传）`)
      break
    }
    if (bal == null && balFailStreak >= MAX_BAL_FAIL) {
      paused = true
      pauseReason = `余额查询连续 ${balFailStreak} 次失败（余额未知，保守暂停）`
      log(`[PAUSE] ${pauseReason}，断点已保存，稍后重跑同一命令即可续传`)
      break
    }
    const q = pending[cursor++]
    const rec = await processOne(q)
    apiCalls += (rec.error?.includes('gen:') ? 1 : 0) + (rec.error?.includes('critic:') ? 1 : 0) + (rec.ok ? (HARD.has(q.tier) || !LEAN ? 2 : 1) : 0)
    if (rec.error) apiFails++
    if (rec.brain) brainCnt++
    fs.appendFileSync(PROGRESS, JSON.stringify(rec) + '\n', 'utf8')
    wrote++
    if (wrote % 50 === 0) {
      const stored = snapshot()
      const el = ((Date.now() - t0) / 1000).toFixed(0)
      log(`[FC] ${wrote}/${pending.length} | tier=${q.tier} brain=${brainCnt} | api≈${apiCalls} fails=${apiFails} | 余额=${bal == null ? '?' : bal} | ${el}s | store=${stored}`)
    }
  }
}
// 优雅退出：收到终止信号时置 paused，让在途题写完后自然收尾 + 强制 snapshot
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    if (!paused) { paused = true; pauseReason = `收到 ${sig} 信号（优雅退出）`; log(`[SIGNAL] ${pauseReason}`) }
  })
}

await Promise.all(Array.from({ length: Math.min(CONC, pending.length || 1) }, () => worker()))

// 无论正常结束/余额暂停/信号退出，都强制落盘 intent_store（幂等，只保留 ok 记录）
const stored = snapshot()
const balEnd = await getBalance()
log(`[DONE] 本轮新增 ${wrote} 题，主脑裁决 ${brainCnt} 题，累计入库 ${stored}，余额 ${cachedBal} → ${balEnd}`)
log(`[DONE] 用时 ${((Date.now() - t0) / 1000).toFixed(0)}s，api≈${apiCalls}，失败 ${apiFails}，暂停=${paused}${pauseReason ? '（' + pauseReason + '）' : ''}`)
if (paused) log(`[DONE] 断点已保存：full_clean_progress.jsonl + intent_store.json（${stored} 题），重跑同一命令自动续传`)
logAction({
  actor: 'full-clean', action: 'tiered-clean', decision: paused ? 'PAUSED' : 'DONE',
  reason: `全量分级清洗：本轮${wrote}题，主脑${brainCnt}题，余额${cachedBal}→${balEnd}${pauseReason ? '；' + pauseReason : ''}`,
  details: { wrote, brainCnt, stored, apiCalls, apiFails, paused, pauseReason, minBalance: MIN_BALANCE, lean: LEAN },
})
