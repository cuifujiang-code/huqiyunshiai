#!/usr/bin/env node
/**
 * 纠错语料 → JSONL 微调数据集打包器（每周一次）
 * ------------------------------------------------------------------
 * 数据源：user_corrections（GGB 重绘 / 公式修改 / 规划驳回与重推）
 * 输出：JSONL，每行一条 {instruction, input, output, metadata}
 *
 * 用法：
 *   node scripts/export_corrections_jsonl.mjs --out=/var/teacher-api/data/finetune
 *   node scripts/export_corrections_jsonl.mjs --days=7 --out=./_reports/finetune
 *   node scripts/export_corrections_jsonl.mjs --all --out=./_reports/finetune
 *
 * 幂等：已导出的记录带 exported_at，默认只打包未导出记录；--all 可强制全量重建。
 * 建议 crontab：0 3 * * 1 cd /var/teacher-api && node scripts/export_corrections_jsonl.mjs
 */
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'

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

const arg = (name, fallback) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.split('=').slice(1).join('=') : fallback
}
const forceAll = process.argv.includes('--all')
const outDir = path.resolve(arg('out', '/var/teacher-api/data/finetune'))
const days = Number(arg('days', '0')) || 0
const limit = Number(arg('limit', '5000')) || 5000

/** ISO 周标签，例如 2026-W49，便于按周归档 */
function isoWeek(d = new Date()) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  const day = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((t - yearStart) / 86400000 + 1) / 7)
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

const TEMPLATES = {
  formula_edit: {
    instruction: '你是 LaTeX 数学公式编辑专家。请根据用户的修改意图，把「修改前」的公式改写为「修改后」的正确形式，保持语义一致、符号规范。',
    inputKey: 'before_content', outputKey: 'after_content',
  },
  geometry_redraw: {
    instruction: '你是几何作图助手。请根据「修改前」的 GeoGebra 构造，输出用户最终采用的「修改后」构造，保持图形准确、卷面规范（无填充、遮挡棱虚线）。',
    inputKey: 'before_content', outputKey: 'after_content',
  },
  plan_reject: {
    instruction: '你是学涯规划质检员。阅读规划草案与家长驳回意见，指出草案不满足家长诉求的关键问题，并给出可执行的具体修改要求。',
    inputKey: 'before_content', outputKey: 'reason',
  },
  plan_regenerate: {
    instruction: '你是资深学涯规划师。请根据家长的修改意见，把「上一版规划」改写为「新版规划」，逐条回应意见，不得原样重复。',
    inputKey: 'before_content', outputKey: 'after_content',
  },
  question_fix: {
    instruction: '你是题库质检专家。请把「修改前」的题目内容按用户修正改写为「修改后」的标准形式，公式用 LaTeX、图形描述准确。',
    inputKey: 'before_content', outputKey: 'after_content',
  },
}

function toSample(row) {
  const tpl = TEMPLATES[row.action_type] || TEMPLATES.question_fix
  const inputParts = []
  if (row[tpl.inputKey]) inputParts.push(String(row[tpl.inputKey]))
  if (row.reason && tpl.outputKey !== 'reason') inputParts.push(`用户修改意见：${row.reason}`)
  return {
    id: row.id,
    instruction: tpl.instruction,
    input: inputParts.join('\n\n'),
    output: String(row[tpl.outputKey] || ''),
    metadata: {
      action_type: row.action_type,
      subject: row.subject,
      grade_level: row.grade_level,
      province: row.province,
      context_type: row.context_type,
      context_id: row.context_id,
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
      exported_week: isoWeek(),
    },
  }
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true })
  const store = await import('../server/teacher/userCorrectionStore.js')
  const rows = forceAll
    ? await store.listAll({ limit: 50000 })
    : await store.listUnexported({ limit, sinceDays: days })
  if (!rows.length) {
    console.log('[export] 没有待导出的纠错语料')
    console.log('[stats]', await store.stats())
    return
  }
  const valid = rows.filter((r) => {
    const s = toSample(r)
    return s.input.trim() && s.output.trim()
  })
  if (!valid.length) {
    console.log('[export] 语料均无有效输入/输出，已跳过')
    return
  }
  const file = path.join(outDir, `corrections_${isoWeek()}${forceAll ? '_full' : ''}.jsonl`)
  const body = valid.map((r) => JSON.stringify(toSample(r))).join('\n') + '\n'
  fs.writeFileSync(file, body, 'utf8')
  if (!forceAll) await store.markExported(valid.map((r) => r.id))
  const byAction = valid.reduce((acc, r) => {
    acc[r.action_type] = (acc[r.action_type] || 0) + 1
    return acc
  }, {})
  console.log('[export] DONE', { file, samples: valid.length, byAction, bytes: Buffer.byteLength(body) })
}

main().catch((e) => {
  console.error('[export] FATAL', e)
  process.exitCode = 1
}).finally(async () => {
  await pool.end()
})
