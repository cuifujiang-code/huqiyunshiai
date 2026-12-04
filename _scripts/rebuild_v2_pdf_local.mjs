// rebuild_v2_pdf_local.mjs — 本地跑 /api/paper-tools/images-to-pdf（照片重建卷只排版，不需 GGB）
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = path.resolve(process.cwd(), '..')
const OUT = path.join(REPO, '_eval', 'round3_acceptance', 'rebuild_v2_20261204')
const payload = JSON.parse(readFileSync(path.join(OUT, 'payload.json'), 'utf8'))
const { default: handler } = await import(pathToFileURL(path.join(REPO, 'teacher-api', 'api', 'paper-tools', 'index.js')).href)

function mockRes() {
  return {
    headers: {}, code: 200, payload: null, bin: null,
    setHeader(k, v) { this.headers[k] = v; return this },
    status(c) { this.code = c; return this },
    json(o) { this.payload = o; return this },
    send(b) { this.bin = b; return this },
    get headersSent() { return !!this.payload || !!this.bin },
  }
}
async function call(url, body) {
  const req = { method: 'POST', originalUrl: url, url, headers: {}, identity: { id: 'rebuild-v2' }, body }
  const res = mockRes()
  await handler(req, res)
  return res
}
const layout = {
  paperSize: 'A4', columns: 1, pageNumbers: true, footerLabel: '数学试题',
  showSeal: false, answerSpace: 'none', titleColor: '#1a1a1a', accentColor: '#1a1a1a', fontSize: '五号',
}
const r = await call('/api/paper-tools/images-to-pdf', {
  structured: { title: payload.title, markdown: payload.markdown, figures: payload.figures, warnings: [] },
  title: payload.title, paperSize: 'A4', pageNumbers: true, layout,
})
console.log('HTTP', r.code, 'bin', r.bin?.length || 0, 'payload', JSON.stringify(r.payload || {}).slice(0, 300))
if (r.bin && r.bin.length) writeFileSync(path.join(OUT, 'rebuild_v2.pdf'), r.bin)
process.exit(0)
