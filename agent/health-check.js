/**
 * Data Agent · 自动运维巡检
 *
 * 1) API 额度：DeepSeek 余额接口；豆包无公开余额接口 → 连通性 + 错误码告警（可配 DOUBAO_BALANCE_URL）
 * 2) 数据异常：题库未分类 / 脏数据比例，超阈值红字告警
 * 3) 黑匣子：每次巡检、每次红字告警都写 agent_action.log
 *
 * 运行：
 *   node agent/health-check.js            # 人读输出（红字告警）
 *   node agent/health-check.js --json     # 机器读 JSON
 * 阈值环境变量：
 *   ROUTER_BALANCE_MIN_CNY=10             # DeepSeek 余额下限（元）
 *   HEALTH_MAX_UNCLASSIFIED_RATIO=0.10    # 未分类题上限
 *   HEALTH_MAX_DIRTY_RATIO=0.05           # 脏数据题上限
 */
import dotenv from 'dotenv'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
dotenv.config({ path: path.resolve(HERE, '..', '.env.local'), override: true })
dotenv.config({ path: path.resolve(HERE, '..', '.env') })
dotenv.config()

const { validateDoubaoConnection, getDoubaoConfigSummary } = await import('../server/doubaoClient.js')
const { logAction } = await import('./agent-action-log.js')

const MIN_BALANCE = Number(process.env.ROUTER_BALANCE_MIN_CNY || 10)
const MAX_UNCLASSIFIED = Number(process.env.HEALTH_MAX_UNCLASSIFIED_RATIO || 0.10)
const MAX_DIRTY = Number(process.env.HEALTH_MAX_DIRTY_RATIO || 0.05)

const RED = process.stdout.isTTY || process.env.FORCE_COLOR ? '\x1b[31m' : ''
const YELLOW = process.stdout.isTTY || process.env.FORCE_COLOR ? '\x1b[33m' : ''
const GREEN = process.stdout.isTTY || process.env.FORCE_COLOR ? '\x1b[32m' : ''
const RESET = RED ? '\x1b[0m' : ''

function mark(level, text) {
  if (level === 'RED') return `${RED}🔴 ${text}${RESET}`
  if (level === 'YELLOW') return `${YELLOW}🟡 ${text}${RESET}`
  if (level === 'GREEN') return `${GREEN}🟢 ${text}${RESET}`
  return text
}

/** ---------- 1. API 额度 ---------- */
async function checkDeepSeekBalance() {
  const key = process.env.DEEPSEEK_API_KEY
  if (!key) return { name: 'DeepSeek 余额', level: 'RED', value: null, detail: 'DEEPSEEK_API_KEY 未配置' }
  const base = (process.env.DEEPSEEK_API_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, '')
  try {
    const r = await fetch(`${base}/user/balance`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(12000),
    })
    if (!r.ok) return { name: 'DeepSeek 余额', level: 'RED', value: null,
                        detail: `余额接口 HTTP ${r.status}` }
    const j = await r.json()
    const infos = j.balance_infos || []
    const cny = infos.find(x => /cny|rmb|人民币/i.test(x.currency || '')) || infos[0]
    const amount = Number(cny?.total_balance ?? NaN)
    if (!Number.isFinite(amount)) {
      return { name: 'DeepSeek 余额', level: 'YELLOW', value: null,
               detail: '余额接口返回格式未知：' + JSON.stringify(j).slice(0, 160) }
    }
    return {
      name: 'DeepSeek 余额', value: amount,
      level: amount < MIN_BALANCE ? 'RED' : (amount < MIN_BALANCE * 2 ? 'YELLOW' : 'GREEN'),
      detail: `${amount.toFixed(2)} 元（阈值 ${MIN_BALANCE} 元）${infos.map(x => x.currency).join('/')}`,
    }
  } catch (e) {
    return { name: 'DeepSeek 余额', level: 'YELLOW', value: null,
             detail: `余额接口不可达：${e?.message || e}` }
  }
}

async function checkDoubao() {
  const cfg = getDoubaoConfigSummary()
  if (!cfg.hasApiKey) return { name: '豆包额度/连通', level: 'RED', value: null, detail: 'DOUBAO_API_KEY 未配置' }
  // 有内部余额接口时优先查真实余额
  if (process.env.DOUBAO_BALANCE_URL) {
    try {
      const r = await fetch(process.env.DOUBAO_BALANCE_URL, {
        headers: { Authorization: `Bearer ${process.env.DOUBAO_API_KEY}` },
        signal: AbortSignal.timeout(12000),
      })
      const j = await r.json()
      const amount = Number(j.balance ?? j.data?.balance ?? j.total_balance ?? NaN)
      if (Number.isFinite(amount)) {
        return { name: '豆包额度/连通', value: amount,
                 level: amount < MIN_BALANCE ? 'RED' : 'GREEN',
                 detail: `${amount.toFixed(2)} 元（内部余额接口）` }
      }
    } catch (e) {
      return { name: '豆包额度/连通', level: 'YELLOW', value: null,
               detail: `内部余额接口失败：${e?.message || e}` }
    }
  }
  try {
    const ok = await validateDoubaoConnection()
    return { name: '豆包额度/连通',
             level: ok ? 'YELLOW' : 'RED', value: null,
             detail: ok
               ? `鉴权通过（模型 ${cfg.textModel}）；方舟无公开余额接口，仅能做连通性监控`
               : `鉴权失败：${JSON.stringify(ok).slice(0, 180)}` }
  } catch (e) {
    return { name: '豆包额度/连通', level: 'RED', value: null, detail: `鉴权异常：${e?.message || e}` }
  }
}

/** ---------- 2. 题库数据异常 ---------- */
async function checkBank() {
  const hasPG = Boolean(process.env.PG_HOST || process.env.DATABASE_URL)
  if (!hasPG) {
    // 本地开发没有 PG：用本地索引做弱校验，明确标注「弱口径」
    const p = path.resolve(HERE, '..', 'server', 'data', 'question-knowledge-map.json')
    try {
      const rows = JSON.parse(fs.readFileSync(p, 'utf-8'))
      const total = Array.isArray(rows) ? rows.length : 0
      // 本地索引字段叫 kpName / kpId（与 DB 的 knowledge_point 不同）
      const unclassified = Array.isArray(rows)
        ? rows.filter(r => !(r.kpName || r.kpId) || ['未分类', '未知', '综合'].includes(String(r.kpName || ''))).length : 0
      const ratio = total ? unclassified / total : 0
      return { name: '题库未分类率（弱口径）', value: ratio,
               level: ratio > MAX_UNCLASSIFIED ? 'RED' : 'GREEN',
               detail: `本地索引 ${total} 条，未分类 ${unclassified} 条（${(ratio * 100).toFixed(1)}%）；未配置 PG_*，未做脏数据全量扫描` }
    } catch (e) {
      return { name: '题库未分类率', level: 'YELLOW', value: null, detail: `本地索引读取失败：${e?.message || e}` }
    }
  }
  let pg
  try { pg = (await import('pg')).default } catch (e) {
    return { name: '题库数据异常', level: 'YELLOW', value: null, detail: `pg 模块不可用：${e?.message || e}` }
  }
  const pool = new pg.Pool({
    host: process.env.PG_HOST || '127.0.0.1',
    port: Number(process.env.PG_PORT) || 5432,
    database: process.env.PG_DATABASE || 'teacherapi',
    user: process.env.PG_USER || 'teacherapi',
    password: process.env.PG_PASSWORD || '',
    max: 2, connectionTimeoutMillis: 5000,
  })
  try {
    const { rows } = await pool.query(`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE knowledge_point IS NULL OR knowledge_point IN ('','未分类','未知','综合'))::int AS unclassified,
             count(*) FILTER (WHERE content IS NULL OR length(trim(content)) < 8
                                   OR content ~ '【详解】|【分析】|评分标准|参考答案')::int AS dirty
        FROM teacher_question_bank`)
    const r = rows[0] || {}
    const total = Number(r.total || 0)
    const u = total ? Number(r.unclassified || 0) / total : 0
    const d = total ? Number(r.dirty || 0) / total : 0
    const level = u > MAX_UNCLASSIFIED || d > MAX_DIRTY || total === 0 ? 'RED' : 'GREEN'
    return { name: '题库数据异常', value: Number((u + d).toFixed(4)), level,
             detail: `总 ${total} 题｜未分类 ${(u * 100).toFixed(2)}%（阈值 ${(MAX_UNCLASSIFIED * 100).toFixed(0)}%）｜脏数据 ${(d * 100).toFixed(2)}%（阈值 ${(MAX_DIRTY * 100).toFixed(0)}%）` }
  } catch (e) {
    return { name: '题库数据异常', level: 'RED', value: null, detail: `DB 查询失败：${e?.message || e}` }
  } finally {
    await pool.end().catch(() => {})
  }
}

/** ---------- 主流程 ---------- */
async function main() {
  const results = []
  results.push(await checkDeepSeekBalance())
  results.push(await checkDoubao())
  results.push(await checkBank())

  const reds = results.filter(r => r.level === 'RED')
  const yellows = results.filter(r => r.level === 'YELLOW')
  for (const r of results) {
    console.log(`${mark(r.level, r.name)}  ${r.detail}`)
    if (r.level === 'RED') {
      logAction({ actor: 'data-agent', action: 'health-check-alert', decision: 'RED_ALERT',
                  reason: r.detail, details: { check: r.name, value: r.value }, level: 'ERROR' })
    }
  }
  logAction({ actor: 'data-agent', action: 'health-check', decision: reds.length ? 'RED' : (yellows.length ? 'YELLOW' : 'GREEN'),
              reason: reds.length ? `${reds.length} 项红字告警` : '巡检完成',
              details: { red: reds.map(r => r.name), yellow: yellows.map(r => r.name), total: results.length } })

  const payload = { ts: new Date().toISOString(), results, summary: { red: reds.length, yellow: yellows.length } }
  const out = path.resolve(HERE, 'health-latest.json')
  fs.writeFileSync(out, JSON.stringify(payload, null, 2), 'utf-8')

  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(payload, null, 2))
  } else {
    console.log(`\n巡检结论：${reds.length ? mark('RED', `${reds.length} 项红字告警`) : mark('GREEN', '无红字告警')}`
      + (yellows.length ? `；${yellows.length} 项需关注` : ''))
    console.log(`明细已写入 ${out}；黑匣子 agent_action.log 已追加。`)
  }
  process.exitCode = reds.length ? 1 : 0
}

main().catch(e => {
  logAction({ actor: 'data-agent', action: 'health-check', decision: 'CRASH',
              reason: e?.message || String(e), level: 'ERROR' })
  console.error('[health-check] FATAL', e)
  process.exitCode = 2
})
