#!/usr/bin/env node
/**
 * local_render.mjs —— 本地复现「图片 → /parse → /images-to-pdf → PDF」链路（不依赖线上）。
 *
 * 用法（工作目录必须是 teacher-api，以加载 ../.env 与 ../.env.local）：
 *   node --env-file=../.env --env-file=../.env.local \
 *     ../_eval/round3_acceptance/layout_v2_20261205/tools/local_render.mjs \
 *     --mode=parse-render --tag=v1 --cases=high_clean,high_dirty,low_res,18_real
 *
 * 产物：
 *   <NEW>/parsed/<case>.parsed.json         （parse 结果，含 figure dataUrl；v1/v2 共用同一份，保证只比版式）
 *   <NEW>/<tag>/<case>.pdf                   （images-to-pdf 产物）
 *   <NEW>/<tag>/<case>_render_meta.json      （HTTP 码 / stats / warnings / figure source）
 *
 * 说明：express 挂载 api/paper-tools/index.js 的 handler；handler 由 req.originalUrl 路由。
 */
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const NEW = path.resolve(HERE, '..')
const REPO = path.resolve(NEW, '..', '..', '..')
const API_ROOT = path.join(REPO, 'teacher-api')
const FIXTURES = path.join(REPO, '_eval', 'round3_fixtures')
const PARSED_DIR = path.join(NEW, 'parsed')

const require = createRequire(path.join(API_ROOT, 'package.json'))
const express = require('express')

function parseArgs(argv) {
  const out = { mode: 'parse-render', tag: 'v2', cases: 'high_clean,high_dirty,low_res,18_real', parsed: PARSED_DIR, out: '', stripHash: '0' }
  for (const a of argv.slice(2)) {
    const m = a.match(/^--([^=]+)=(.*)$/)
    if (m) out[m[1]] = m[2]
  }
  out.cases = String(out.cases).split(',').map((s) => s.trim()).filter(Boolean)
  out.out = out.out || path.join(NEW, out.tag)
  return out
}

const args = parseArgs(process.argv)
mkdirSync(args.parsed, { recursive: true })
mkdirSync(args.out, { recursive: true })

// —— express 挂 handler（与生产同源）——
const { default: handler } = await import(pathToFileURL(path.join(API_ROOT, 'api', 'paper-tools', 'index.js')).href)
const app = express()
app.use(express.json({ limit: '180mb' }))
app.use((req, _res, next) => { req.identity = { id: 'layout-v2-local' }; next() })
app.use((req, res, next) => { Promise.resolve(handler(req, res)).catch(next) })
app.use((err, _req, res, _next) => res.status(500).json({ success: false, message: String(err?.stack || err).slice(0, 4000) }))
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
const PORT = server.address().port
console.log(`[local_render] express listening 127.0.0.1:${PORT}  mode=${args.mode} tag=${args.tag}`)

async function postJson(url, body) {
  const r = await fetch(`http://127.0.0.1:${PORT}${url}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(25 * 60 * 1000),
  })
  const ct = r.headers.get('content-type') || ''
  if (!ct.includes('application/json')) {
    const buf = Buffer.from(await r.arrayBuffer())
    return { status: r.status, contentType: ct, buffer: buf, headers: Object.fromEntries(r.headers.entries()) }
  }
  const json = await r.json().catch(() => null)
  return { status: r.status, contentType: ct, json, headers: Object.fromEntries(r.headers.entries()) }
}

function slimParsed(parsed) {
  return {
    title: parsed.title,
    markdownChars: String(parsed.markdown || '').length,
    pages: parsed.pages,
    stats: parsed.stats,
    warnings: parsed.warnings,
    figures: (parsed.figures || []).map((f) => ({ id: f.id, source: f.source, hasImg: !!f.dataUrl, width: f.width, height: f.height, note: f.note })),
  }
}

const summary = []
for (const c of args.cases) {
  const imgPath = path.join(FIXTURES, `${c}.png`)
  const parsedPath = path.join(args.parsed, `${c}.parsed.json`)
  const t0 = Date.now()
  let parsed = null

  // 1) parse（除非显式 --mode=render 复用已有 parsed JSON）
  if (args.mode !== 'render') {
    const b64 = readFileSync(imgPath).toString('base64')
    console.log(`[local_render] ${c} -> POST /api/paper-tools/parse (${(b64.length / 1024 / 1024).toFixed(1)}MB base64)`)
    const pr = await postJson('/api/paper-tools/parse', { images: [{ base64: b64, name: `${c}.png` }], figureMode: 'auto' })
    if (pr.status !== 200 || !pr.json?.success) {
      console.error(`[local_render] ${c} parse FAIL http=${pr.status} ${JSON.stringify(pr.json).slice(0, 1200)}`)
      summary.push({ case: c, parseHttp: pr.status, ok: false })
      continue
    }
    parsed = pr.json
    writeFileSync(parsedPath, JSON.stringify(parsed, null, 1), 'utf8')
    console.log(`[local_render] ${c} parse ok ${Date.now() - t0}ms figures=${(parsed.figures || []).length}`)
  } else {
    parsed = JSON.parse(readFileSync(parsedPath, 'utf8'))
    console.log(`[local_render] ${c} reuse parsed ${parsedPath}`)
  }

  writeFileSync(path.join(args.out, `${c}_parse_meta.json`), JSON.stringify(slimParsed(parsed), null, 1), 'utf8')

  // 2) images-to-pdf（结构化复用；参数与 v1 验收脚本一致：A4/pageNumbers/answerSpace:38）
  let markdown = parsed.markdown
  if (String(args.stripHash) === '1') {
    // 复现 v1 线上证据的 OCR 形态：大题标题漏掉 "## " 前缀（用于验证 v2 标题兜底）
    markdown = markdown.replace(/^## /gm, '')
  }
  const structured = { title: parsed.title, markdown, figures: parsed.figures, warnings: parsed.warnings }
  console.log(`[local_render] ${c} -> POST /api/paper-tools/images-to-pdf`)
  const pr2 = await postJson('/api/paper-tools/images-to-pdf', {
    structured, title: parsed.title, paperSize: 'A4', pageNumbers: true,
    layout: { paperSize: 'A4', pageNumbers: true, answerSpace: 38 },
  })
  const ok = pr2.status === 200 && pr2.buffer && pr2.buffer.length > 1000 && pr2.buffer.slice(0, 4).toString() === '%PDF'
  const pdfPath = path.join(args.out, `${c}.pdf`)
  if (ok) writeFileSync(pdfPath, pr2.buffer)
  const meta = {
    case: c, tag: args.tag, parseHttp: 200, pdfHttp: pr2.status, pdfOk: ok, pdfBytes: pr2.buffer?.length || 0,
    totalMs: Date.now() - t0,
    stats: parsed.stats, warnings: parsed.warnings,
    figures: (parsed.figures || []).map((f) => ({ id: f.id, source: f.source, hasImg: !!f.dataUrl, footnote: f.footnote })),
    error: ok ? undefined : JSON.stringify(pr2.json || '').slice(0, 800),
  }
  writeFileSync(path.join(args.out, `${c}_render_meta.json`), JSON.stringify(meta, null, 1), 'utf8')
  console.log(`[local_render] ${c} pdf ok=${ok} bytes=${meta.pdfBytes} total=${meta.totalMs}ms`)
  summary.push({ case: c, ...meta })
}

server.close()
writeFileSync(path.join(args.out, '_summary.json'), JSON.stringify({ at: new Date().toISOString(), tag: args.tag, mode: args.mode, cases: summary }, null, 1), 'utf8')
console.log(`[local_render] done -> ${args.out}`)
process.exit(summary.every((s) => s.pdfOk) ? 0 : 1)
