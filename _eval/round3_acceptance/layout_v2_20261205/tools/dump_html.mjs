#!/usr/bin/env node
/**
 * dump_html.mjs —— 用当前 examLayoutEngine 把已保存的 parse 结果渲染成 HTML，便于核对 class/缩进归属。
 * 用法（cwd=teacher-api）：
 *   node --env-file=../.env --env-file=../.env.local \
 *     ../_eval/round3_acceptance/layout_v2_20261205/tools/dump_html.mjs \
 *     --parsed=../_eval/round3_acceptance/layout_v2_20261205/parsed/18_real.parsed.json \
 *     --out=../_eval/round3_acceptance/layout_v2_20261205/_smoke/18_real.html
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const NEW = path.resolve(HERE, '..')
const REPO = path.resolve(NEW, '..', '..', '..')
const API_ROOT = path.join(REPO, 'teacher-api')

const arg = (k, d) => { const hit = process.argv.find((a) => a.startsWith(`--${k}=`)); return hit ? hit.slice(k.length + 3) : d }
const parsedPath = path.resolve(arg('parsed', path.join(NEW, 'parsed', '18_real.parsed.json')))
const outPath = path.resolve(arg('out', path.join(NEW, '_smoke', 'dump.html')))

const engine = await import(pathToFileURL(path.join(API_ROOT, 'server', 'paperTools', 'examLayoutEngine.js')).href)
const parsed = JSON.parse(readFileSync(parsedPath, 'utf8'))
const layout = { paperSize: 'A4', pageNumbers: true, answerSpace: 38 }
const bodyHtml = engine.markdownToExamBodyHtml(parsed.markdown, parsed.figures || [], layout)
const html = engine.buildExamHtml(bodyHtml, parsed.title, layout)
writeFileSync(outPath, html, 'utf8')
// 只打印 body 结构（去掉 katex css 噪声）
const start = html.indexOf('<body>')
console.log(html.slice(start, start + 6000))
console.log('--- written', outPath)
