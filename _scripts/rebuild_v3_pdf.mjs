// rebuild_v3_pdf.mjs — 读 payload → 调 /images-to-pdf 出 A4 PDF
// 用法：PAYLOAD_PATH=... OUT_PDF=... node rebuild_v3_pdf.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = process.env.REPO_ROOT || path.resolve(process.cwd())
const payloadPath = process.env.PAYLOAD_PATH
const outPdf = process.env.OUT_PDF
if (!payloadPath || !outPdf) {
  console.error('need PAYLOAD_PATH / OUT_PDF')
  process.exit(2)
}
const payload = JSON.parse(readFileSync(payloadPath, 'utf8'))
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
  const req = { method: 'POST', originalUrl: url, url, headers: {}, identity: { id: 'rebuild-v3' }, body }
  const res = mockRes()
  await handler(req, res)
  return res
}
const layout = {
  paperSize: 'A4', columns: 1, pageNumbers: true, footerLabel: '数学试题',
  showSeal: false, answerSpace: 'none', titleColor: '#1a1a1a', accentColor: '#1a1a1a',
  fontSize: payload.fontSize || '五号',
}
const r = await call('/api/paper-tools/images-to-pdf', {
  structured: { title: payload.title, markdown: payload.markdown, figures: payload.figures || [], warnings: [] },
  title: payload.title, paperSize: 'A4', pageNumbers: true, layout,
})
if (!r.bin || !r.bin.length) {
  console.error('PDF FAIL', r.code, JSON.stringify(r.payload || {}).slice(0, 300))
  process.exit(1)
}
writeFileSync(outPdf, r.bin)
console.log('PDF', outPdf, r.bin.length)
process.exit(0)
