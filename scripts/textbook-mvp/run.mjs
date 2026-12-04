#!/usr/bin/env node
/**
 * 教辅书自动生成 · MVP CLI
 *
 * 用法：
 *   node scripts/textbook-mvp/run.mjs <讲义.md> [--out <输出目录>] [--with-exercise-answers]
 *   npm run textbook:mvp -- <讲义.md>
 *
 * 流程：Step1 解析清洗 → Step2 AI 结构化 → Step3 Word 导出
 * 输出：<输出目录>/<书名>.json  +  <书名>.md  +  <书名>.docx
 */

import fs from 'node:fs'
import path from 'node:path'
import dotenv from 'dotenv'
import { fileURLToPath } from 'node:url'
import { parseManuscript, toAiOutline } from './parseManuscript.js'
import { structureWithAI } from './structureWithAI.js'
import { docToFullMarkdown, docToLayout } from './docToMarkdown.js'
import { exportToDocx } from './exportDocx.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')

// 加载环境变量（与 server.js 一致的顺序）
dotenv.config({ path: path.join(ROOT, '.env.local'), override: true })
dotenv.config({ path: path.join(ROOT, '.env'), override: true })
dotenv.config()

function parseArgs(argv) {
  const file = argv.find((a) => !a.startsWith('--'))
  const outIdx = argv.indexOf('--out')
  const out = outIdx >= 0 ? argv[outIdx + 1] : path.join(HERE, 'out')
  return { file, out, withAnswers: argv.includes('--with-exercise-answers') }
}

function safeName(s) {
  return String(s || '教辅讲义').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60)
}

async function main() {
  const { file, out, withAnswers } = parseArgs(process.argv.slice(2))
  if (!file) {
    console.log(`\n用法: node scripts/textbook-mvp/run.mjs <讲义.md> [--out <目录>] [--with-exercise-answers]\n`)
    console.log(`示例: node scripts/textbook-mvp/run.mjs scripts/textbook-mvp/samples/导数专题讲义.md\n`)
    process.exit(1)
  }
  const abs = path.resolve(file)
  if (!fs.existsSync(abs)) { console.error(`✗ 文件不存在: ${abs}`); process.exit(1) }
  const raw = fs.readFileSync(abs, 'utf8')
  const fileName = path.basename(abs)

  console.log('═'.repeat(64))
  console.log(`教辅书自动生成 MVP  |  ${fileName}`)
  console.log('═'.repeat(64))

  // ── Step 1 ──
  console.log('\n[Step 1/3] 解析与清洗 Markdown…')
  const parsed = parseManuscript(raw, fileName)
  const outline = toAiOutline(parsed)
  console.log(`  ✓ 识别 ${parsed.stats.chapters} 章 / ${parsed.stats.blocks} 个语义段 / ${parsed.stats.chars} 字`)
  console.log(`  ✓ 书名: ${parsed.meta.title}  |  年级: ${parsed.meta.grade}  |  学科: ${parsed.meta.subject}`)
  if (outline.truncated) console.warn('  ⚠ 原文超长已截断至 60000 字')

  // ── Step 2 ──
  console.log('\n[Step 2/3] AI 结构化提取（Pass B）…')
  const { doc, debug } = await structureWithAI(parsed)
  console.log(`  ✓ 结构化完成: provider=${debug.provider} 解析层级=${debug.parseLevel} 尝试=${debug.attempts}次`)
  const exCount = (doc.exercises || []).length
  const qCount = (doc.chapters || []).reduce((n, c) =>
    n + c.sections.reduce((m, s) => m + s.topics.reduce((k, t) =>
      k + (t.blocks || []).filter((b) => b.type === 'example').length, 0), 0), 0)
  console.log(`  ✓ 输出 ${doc.chapters.length} 章 / ${qCount} 道例题 / ${exCount} 道课后练习`)

  // ── Step 3 ──
  console.log('\n[Step 3/3] 序列化 Markdown + 导出 Word…')
  const md = docToFullMarkdown(doc, { withExerciseAnswers: withAnswers })
  const layout = docToLayout(doc)
  const fullMd = [
    '---',
    `title: ${doc.meta.title}`,
    `grade: ${doc.meta.grade}`,
    '---',
    '',
    md,
  ].join('\n')
  const res = await exportToDocx({
    markdown: fullMd,
    filename: `${safeName(doc.meta.title)}.docx`,
    layout,
    outPath: path.join(out, `${safeName(doc.meta.title)}.docx`),
  })
  console.log(`  ✓ Word 已生成: ${res.outPath} (${(res.bytes / 1024).toFixed(1)} KB)`)

  // ── 落盘 JSON + MD（便于核对） ──
  fs.mkdirSync(out, { recursive: true })
  const jsonPath = path.join(out, `${safeName(doc.meta.title)}.json`)
  const mdPath = path.join(out, `${safeName(doc.meta.title)}.md`)
  fs.writeFileSync(jsonPath, JSON.stringify(doc, null, 2), 'utf8')
  fs.writeFileSync(mdPath, fullMd, 'utf8')
  console.log(`  ✓ JSON: ${jsonPath}`)
  console.log(`  ✓ 中间 Markdown: ${mdPath}`)

  // ── 终端展示 JSON ──
  console.log('\n' + '═'.repeat(64))
  console.log('TextbookDoc JSON（前 4000 字符）')
  console.log('═'.repeat(64))
  console.log(JSON.stringify(doc, null, 2).slice(0, 4000))
  console.log('\n✅ MVP 全流程跑通。')
}

main().catch((e) => {
  console.error('\n✗ 失败:', e.message)
  if (process.env.DEBUG) console.error(e.stack)
  process.exit(1)
})
