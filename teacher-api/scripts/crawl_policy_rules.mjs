#!/usr/bin/env node
/**
 * 浙江高考政策与选科要求独立爬虫（官方源）
 * ------------------------------------------------------------------
 * 数据源：
 *   1. https://www.zjzs.net/col/col369/index.html  《2027年及以后普通高校招生专业选考科目要求》发布页
 *   2. https://www.zjzs.net/picture/0/0219/0provice.html  官方分省院校查询入口
 *   3. https://www.zjzs.net/picture/0/0219/<院校>.html  院校专业（类）选科要求表（GB18030）
 *   4. https://www.zjzs.net/art/2026/10/13/art_156_12677.html  2027年1月选考/学考时间节点
 *
 * 用法：
 *   node scripts/crawl_policy_rules.mjs             # 默认：浙江全部高校 + 常见目标院校
 *   node scripts/crawl_policy_rules.mjs --scope=all  # 全量（约 2500 所，耗时较长）
 *
 * 入库：policy_knowledge（按 content_hash 幂等 upsert）+ policy_crawl_log。
 */
import { createRequire } from 'node:module'
import crypto from 'node:crypto'

const require = createRequire(import.meta.url)
let pg
try { pg = require('pg') } catch { pg = require('../node_modules/pg') }
const { Pool } = pg

try {
  const dotenv = require('dotenv')
  for (const f of ['/var/teacher-api/.env.local', '/var/teacher-api/.env', '.env.local', '.env']) {
    try { dotenv.config({ path: f }) } catch { /* ignore */ }
  }
} catch { /* dotenv 可选 */ }

const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 4,
})

// --province=江苏 等用于给「接入对应省官方源」的抓取任务打标；
// 本脚本当前官方源为浙江考试院，默认浙江。通用规则统一标全国。
const DEFAULT_PROVINCE = process.argv.find((a) => a.startsWith('--province='))?.split('=')[1] || '浙江'

const BASE = 'https://www.zjzs.net'
const QUERY_BASE = `${BASE}/picture/0/0219`
const NOTICE_URL = `${BASE}/col/col369/index.html`
const PROVINCE_URL = `${QUERY_BASE}/0provice.html`
const TIMELINE_URL = `${BASE}/art/2026/10/13/art_156_12677.html`

const CURATED_SCHOOLS = [
  '北京大学', '清华大学', '复旦大学', '上海交通大学', '南京大学', '浙江大学',
  '中国科学技术大学', '华中科技大学', '同济大学', '北京航空航天大学',
  '东南大学', '四川大学', '西安交通大学', '武汉大学', '中山大学',
  '厦门大学', '华东师范大学', '北京师范大学', '浙江工业大学', '杭州电子科技大学',
  '宁波大学', '浙江师范大学', '杭州师范大学', '浙江中医药大学', '温州医科大学',
  '浙江理工大学', '浙江财经大学', '中国计量大学', '浙江海洋大学', '温州大学',
]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex')

async function fetchText(url, encoding = 'utf-8') {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; HuaqiPolicyBot/1.0)' },
    signal: AbortSignal.timeout(30000),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  return encoding === 'gb18030' ? new TextDecoder('gb18030').decode(buf) : buf.toString('utf8')
}

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

function parseRequiredSubjects(raw) {
  const s = String(raw || '')
  if (!s || /不提科目要求|不提科目/.test(s)) return []
  const head = s.split('(')[0].split('（')[0]
  return head.split(/[,，、]/).map((x) => x.trim()).filter((x) => /^(物理|化学|生物|历史|地理|思想政治|政治|技术)$/.test(x))
}

async function upsert(chunk) {
  // hash 含地区/学段/学科维度：同一条款在浙江与江苏是两条独立知识，不能互相覆盖
  const contentHash = hash([
    chunk.category, chunk.title, chunk.content,
    chunk.province || DEFAULT_PROVINCE, chunk.grade_level || '高中', chunk.subject || '不限',
  ].join('\u0001'))
  await pool.query(
    `INSERT INTO policy_knowledge
      (category,title,content,source_url,cohort,province,grade_level,subject,
       school,major,required_subjects,tags,metadata,content_hash)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::text[],$12::text[],$13::jsonb,$14)
     ON CONFLICT (content_hash) DO UPDATE SET
       content = EXCLUDED.content,
       required_subjects = EXCLUDED.required_subjects,
       grade_level = EXCLUDED.grade_level,
       subject = EXCLUDED.subject,
       crawled_at = now()`,
    [chunk.category, chunk.title, chunk.content, chunk.source_url || null,
      chunk.cohort || '2027+', chunk.province || DEFAULT_PROVINCE,
      chunk.grade_level || '高中', chunk.subject || '不限',
      chunk.school || null, chunk.major || null,
      chunk.required_subjects || [], chunk.tags || [], JSON.stringify(chunk.metadata || {}), contentHash],
  )
  return 1
}

async function logCrawl(url, category, chunks, status, error) {
  try {
    await pool.query(
      `INSERT INTO policy_crawl_log(source_url,category,chunks,status,error) VALUES($1,$2,$3,$4,$5)`,
      [url, category, chunks, status, error ? String(error).slice(0, 500) : null],
    )
  } catch { /* 日志失败不影响主流程 */ }
}

async function crawlNotices() {
  let total = 0
  for (const [url, category, title, tags] of [
    [NOTICE_URL, 'rule', '2027年及以后普通高校招生专业选考科目要求（官方发布说明）', ['2027', '选科要求', '硬约束', '浙江', '不提科目要求', '物理', '化学']],
    [TIMELINE_URL, 'timeline', '2027年1月浙江选考与学考报名及考试时间节点', ['2027', '时间节点', '选考', '学考', '报名']],
  ]) {
    try {
      const text = stripHtml(await fetchText(url))
      if (text.length < 80) throw new Error('页面内容过短，疑似抓取失败')
      total += await upsert({
        category, title, content: text.slice(0, 8000), source_url: url,
        province: DEFAULT_PROVINCE, grade_level: '高中', subject: '不限',
        tags, metadata: { official: true },
      })
      await logCrawl(url, category, 1, 'ok')
    } catch (e) {
      console.warn(`[crawl] 政策页抓取失败 ${url}:`, e.message)
      await logCrawl(url, category, 0, 'failed', e.message)
    }
  }
  return total
}

/**
 * 抓取维度二：全科通用选科限制（跨校、跨专业的规则条款）
 * 从官方发布页抽句，统一标记 province='全国' / grade_level='高中'，
 * subject 取句中涉及的科目组合，供任何学科、任何省份的规划共同遵守。
 */
async function crawlGeneralRules() {
  let total = 0
  // 先清旧通用规则：抽句规则会迭代，残留过期条款会污染规划 Prompt
  await pool.query(`DELETE FROM policy_knowledge WHERE category = 'general_rule'`)
  try {
    const text = stripHtml(await fetchText(NOTICE_URL))
    const sentences = [...new Set(
      text.split(/[。；;]/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 12 && s.length <= 300
          && /选考科目|不提科目|物理|化学|科目要求/.test(s)
          && !/附件|下载|zip|PDF|打印|上一篇|下一篇|版权|浏览/.test(s)),
    )].slice(0, 12)
    for (const s of sentences) {
      const subject = /物理/.test(s) && /化学/.test(s) ? '物理+化学'
        : /物理/.test(s) ? '物理' : /化学/.test(s) ? '化学' : '不限'
      total += await upsert({
        category: 'general_rule',
        title: `通用选科规则：${s.slice(0, 42)}`,
        content: s,
        source_url: NOTICE_URL,
        province: '全国', grade_level: '高中', subject,
        tags: ['通用', '全国', '选科', subject],
        metadata: { official: true, scope: 'all_provinces', all_subjects: true },
      })
    }
    await logCrawl(NOTICE_URL, 'general_rule', total, 'ok')
  } catch (e) {
    console.warn('[crawl] 通用选科规则抓取失败:', e.message)
    await logCrawl(NOTICE_URL, 'general_rule', 0, 'failed', e.message)
  }
  return total
}

/**
 * 抓取维度三：基于官方专业表的「全科通用选科限制」结构化聚合。
 * 不做主观推断，只统计真实入库数据：哪些科目组合覆盖了多少专业。
 */
async function aggregateGeneralRequirements() {
  const grouped = await pool.query(
    `SELECT required_subjects, count(*)::int AS n
     FROM policy_knowledge WHERE category = 'major_requirement' AND grade_level = '高中'
     GROUP BY required_subjects ORDER BY n DESC LIMIT 20`,
  )
  const all = (await pool.query(
    `SELECT count(*)::int AS n FROM policy_knowledge WHERE category = 'major_requirement'`,
  )).rows[0]?.n || 0
  let total = 0
  for (const r of grouped.rows) {
    const key = (r.required_subjects || []).join('+') || '不限'
    const pct = all ? Math.round((r.n * 100) / all) : 0
    const content = key === '不限'
      ? `在已入库的 ${all} 条高校专业选科要求中，${r.n} 个专业（${pct}%）不提科目要求，任意选科组合均可报考（仍须满足体检与单科要求）。`
      : `在已入库的 ${all} 条高校专业选科要求中，${r.n} 个专业（${pct}%）要求选考 ${key}。报考该组专业必须同时选考所列科目，属跨校跨专业的通用限制，与文理分科无关。`
    total += await upsert({
      category: 'general_requirement',
      title: `全科通用选科限制：${key}（覆盖 ${r.n}/${all} 个专业）`,
      content,
      source_url: NOTICE_URL,
      province: '全国', grade_level: '高中', subject: key,
      required_subjects: r.required_subjects || [],
      tags: ['通用选科限制', '全国', key],
      metadata: { sample_count: r.n, total: all, ratio: pct, derived_from: 'official_major_requirements' },
    })
  }
  return total
}

function parseUniversityIndex(html) {
  const out = []
  const re = /(?:'|\")?(name)(?:'|\")?\s*:\s*'([^']+)'\s*,\s*(?:'|\")?(url)(?:'|\")?\s*:\s*'([^']+)'/g
  let m
  while ((m = re.exec(html))) out.push({ name: m[2], url: m[4] })
  return out
}

async function crawlMajorRequirements(scope) {
  const indexHtml = await fetchText(PROVINCE_URL)
  const all = parseUniversityIndex(indexHtml)
  const zhejiangMatch = indexHtml.match(/'zhejiang'\s*:\s*\[([\s\S]*?)\]\s*,/)
  const zhejiang = zhejiangMatch ? parseUniversityIndex(zhejiangMatch[1]) : []

  let targets
  if (scope === 'all') {
    targets = all
  } else {
    const picked = new Map()
    for (const u of zhejiang) picked.set(u.name, u)
    for (const name of CURATED_SCHOOLS) {
      const u = all.find((x) => x.name === name)
      if (u) picked.set(u.name, u)
    }
    targets = [...picked.values()]
  }
  console.log(`[crawl] 目标院校 ${targets.length} 所（浙江 ${zhejiang.length} 所）`)

  let total = 0
  let okSchools = 0
  for (let i = 0; i < targets.length; i++) {
    const u = targets[i]
    const url = `${QUERY_BASE}/${encodeURIComponent(u.url)}`
    try {
      // 官方院校页是 GB18030 编码
      const html = await fetchText(url, 'gb18030')
      let rows = 0
      const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi
      let tm
      while ((tm = trRe.exec(html))) {
        const tds = [...tm[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((x) => stripHtml(x[1]))
        if (tds.length < 3) continue
        const [level, major, requirement] = tds
        if (!major || (level !== '本科' && level !== '高职专科')) continue
        const required = parseRequiredSubjects(requirement)
        total += await upsert({
          category: 'major_requirement',
          title: `${u.name} · ${major}（${level}）`,
          content: `${u.name} ${major}：${requirement}。适用于2027年及以后参加${DEFAULT_PROVINCE}高考的考生。`,
          source_url: url, school: u.name, major,
          province: DEFAULT_PROVINCE, grade_level: '高中',
          subject: required.length ? required.join('+') : '不限',
          required_subjects: required,
          tags: ['2027', u.name, major, ...required, required.length ? '有科目要求' : '不提科目要求'],
          metadata: { level, raw_requirement: requirement, province: DEFAULT_PROVINCE },
        })
        rows++
      }
      if (rows) okSchools++
      await logCrawl(url, 'major_requirement', rows, 'ok')
    } catch (e) {
      console.warn(`[crawl] ${u.name} 抓取失败:`, e.message)
      await logCrawl(url, 'major_requirement', 0, 'failed', e.message)
    }
    if (i % 10 === 9) console.log(`[crawl] 进度 ${i + 1}/${targets.length}，已入库 ${total} 条`)
    await sleep(80) // 温和限速，避免给官方站点压力
  }
  console.log(`[crawl] 成功院校 ${okSchools}/${targets.length}，专业条目 ${total}`)
  return total
}

const scope = process.argv.find((a) => a.startsWith('--scope='))?.split('=')[1] || 'curated'
const started = Date.now()
try {
  const noticeCount = await crawlNotices()
  const generalRuleCount = await crawlGeneralRules()
  const onlyGeneral = process.argv.includes('--only-general')
  const majorCount = onlyGeneral ? 0 : await crawlMajorRequirements(scope)
  const generalReqCount = await aggregateGeneralRequirements()
  const counts = await pool.query(
    `SELECT category, count(*)::int AS n FROM policy_knowledge GROUP BY category ORDER BY category`,
  )
  const dims = await pool.query(
    `SELECT province, grade_level, count(*)::int AS n FROM policy_knowledge GROUP BY province, grade_level ORDER BY n DESC`,
  )
  console.log('[crawl] DONE', {
    seconds: Math.round((Date.now() - started) / 1000),
    province: DEFAULT_PROVINCE,
    noticeCount, generalRuleCount, majorCount, generalReqCount,
    db: counts.rows, dimensions: dims.rows,
  })
} catch (e) {
  console.error('[crawl] FATAL', e)
  process.exitCode = 1
} finally {
  await pool.end()
}
