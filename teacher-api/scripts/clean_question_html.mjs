#!/usr/bin/env node
/**
 * 题库裸 HTML 一次性地狱级清洗（2026-12-01）
 *
 * 清理范围：teacher_question_bank.content / options / analysis
 *  - 剥离 <p></p> / <div> / <span> 等裸标签
 *  - 截断、无 src、格式混乱的 <img> 统一重建为合法自闭合富文本：
 *      <img src="..." alt="..." class="question-figure" loading="lazy" />
 *  - 选项自带 "A. " 前缀在落库层同步剥掉（渲染层仍保留兜底，不会重复画字母）
 *
 * 用法：
 *   node scripts/clean_question_html.mjs            # 只统计，不写库
 *   node scripts/clean_question_html.mjs --apply    # 真实写库
 *   node scripts/clean_question_html.mjs --apply --limit 100
 */
import pg from 'pg'

const { Pool } = pg
const pool = new Pool({
  host: process.env.PG_HOST || '127.0.0.1',
  port: Number(process.env.PG_PORT) || 5432,
  database: process.env.PG_DATABASE || 'teacherapi',
  user: process.env.PG_USER || 'teacherapi',
  password: process.env.PG_PASSWORD || 'huqiyunshiai_db_2024',
  max: 4,
  idleTimeoutMillis: 30000,
})

const APPLY = process.argv.includes('--apply')
const limitIdx = process.argv.indexOf('--limit')
const LIMIT = limitIdx >= 0 ? Number(process.argv[limitIdx + 1]) || 0 : 0

const DIRTY_RE = /<\/?(?:p|div|span|section|article|ul|ol|li|h[1-6]|strong|em|b|i|u|a)\b|<img/i
const IMG_RE = /<img\b[^>]*>/gi
const STRIP_TAG_RE = /<\/?(?:p|div|span|section|article|ul|ol|li|h[1-6]|strong|em|b|i|u|a)\b[^>]*>/gi
const OPTION_PREFIX_RE = /^[A-Ha-h]\s*[.．、,，)）:：]\s*/

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i'))
  return m?.[1] ?? ''
}
function esc(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
function canonicalImg(tag) {
  const src = attr(tag, 'src').trim()
  if (!src) return ''
  return `<img src="${esc(src)}" alt="${esc(attr(tag, 'alt').trim())}" class="question-figure" loading="lazy" />`
}

/** 清洗单个富文本字段 */
export function cleanRichText(raw) {
  let s = String(raw ?? '')
  if (!s) return ''
  // 先修结尾截断的 <img（即使缺失 '>' 也尽量抢救 src）
  s = s.replace(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*$/gi, (_all, src) =>
    canonicalImg(`<img src="${src}" />`),
  )
  s = s.replace(IMG_RE, canonicalImg)
  s = s.replace(STRIP_TAG_RE, '')
  s = s.replace(/<br\s*\/?>/gi, '\n').replace(/<hr\s*\/?>/gi, '\n')
  // 真正无 src 的残片直接清掉
  s = s.replace(/<img\b[^>]*$/gi, '')
  return s
}

/** 清洗选项数组（兼容 JSONB array / object / string） */
export function cleanOptions(value) {
  let arr = []
  if (Array.isArray(value)) arr = value.map((x) => String(x ?? ''))
  else if (value && typeof value === 'object') arr = Object.values(value).map((x) => String(x ?? ''))
  else if (typeof value === 'string' && value.trim()) arr = value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
  return arr
    .map((x) => cleanRichText(x).replace(OPTION_PREFIX_RE, '').trim())
    .filter(Boolean)
}

function optionsToDb(options, original) {
  // 原字段是字符串时仍写回字符串，保持历史兼容；数组/对象一律收敛为数组
  if (typeof original === 'string') return cleanOptions(original).join('\n')
  return cleanOptions(options)
}

async function main() {
  console.log(`[clean_question_html] 模式=${APPLY ? 'APPLY 写库' : 'DRY-RUN 仅统计'}`)

  const dirty = `'<img|<p|<div|<span|</p|</div|</span|<br|<section|<ul|<ol|<li|<h1|<h2|<h3|<h4|<h5|<h6|<strong|<em|<b>|<i>|<u>|<a '`
  const where = `content ~ ${dirty}
     OR options::text ~ ${dirty}
     OR analysis ~ ${dirty}`
  const sql = `SELECT id, content, options, analysis FROM teacher_question_bank WHERE ${where}${
    LIMIT ? ` LIMIT ${Number(LIMIT)}` : ''
  }`

  const started = Date.now()
  const { rows } = await pool.query(sql)
  console.log(`[clean_question_html] 命中脏题 ${rows.length} 条，读取耗时 ${Date.now() - started}ms`)

  let changed = 0
  let pRemoved = 0
  let imgRebuilt = 0
  let optionPrefixRemoved = 0
  let updated = 0

  for (const row of rows) {
    const content = cleanRichText(row.content)
    const analysis = cleanRichText(row.analysis)
    const options = optionsToDb(row.options, row.options)

    const beforeOpts = Array.isArray(row.options)
      ? row.options
      : typeof row.options === 'string'
        ? row.options.split(/\r?\n/)
        : []
    if (beforeOpts.some((x) => OPTION_PREFIX_RE.test(String(x).trim()))) optionPrefixRemoved += 1

    if (content === row.content && analysis === row.analysis && JSON.stringify(options) === JSON.stringify(row.options)) continue
    changed += 1
    pRemoved += (String(row.content).match(/<\/?p\b/gi) || []).length + (String(row.analysis).match(/<\/?p\b/gi) || []).length
    imgRebuilt += (String(row.content).match(/<img\b/gi) || []).length + (String(row.analysis).match(/<img\b/gi) || []).length

    if (APPLY) {
      await pool.query(
        `UPDATE teacher_question_bank SET content=$1, options=$2::jsonb, analysis=$3, updated_at=now() WHERE id=$4`,
        [content, JSON.stringify(options), analysis, row.id],
      )
      updated += 1
    }

    if (changed <= 5) {
      console.log(`  样本 ${row.id}: ${String(row.content).slice(0, 90).replace(/\n/g, ' ')} ...`)
    }
  }

  console.log(`[clean_question_html] 需清洗 ${changed} 条 | p标签 ${pRemoved} 个 | img重建 ${imgRebuilt} 个 | 选项前缀题 ${optionPrefixRemoved} 条`)
  if (APPLY) console.log(`[clean_question_html] 已写库 ${updated} 条`)
  else console.log('[clean_question_html] 未写库；确认无误后加 --apply 执行')

  await pool.end()
}

main().catch(async (err) => {
  console.error('[clean_question_html] 失败:', err)
  try { await pool.end() } catch { /* ignore */ }
  process.exitCode = 1
})
