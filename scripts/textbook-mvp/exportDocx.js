/**
 * Step 3 · Word 导出客户端（打 8803 report-docx 服务）
 *
 * 复用：server/office/report_docx_service.py 的 POST /export/docx
 *   Pandoc → Word 原生 OMML 公式（可双击编辑），中文字体/表格样式/封面目录全自动。
 * 若本地 8803 未启动，自动拉起 Python 服务并探活。
 */

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../..')
const SERVICE_PY = path.join(ROOT, 'server/office/report_docx_service.py')

function health(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 2000 }, (res) => {
      let body = ''
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ ok: res.statusCode === 200, body }))
    })
    req.on('error', () => resolve({ ok: false }))
    req.on('timeout', () => { req.destroy(); resolve({ ok: false }) })
  })
}

/** 确保 8803 在线；返回是否由本进程拉起 */
export async function ensureService(port = 8803, { startIfMissing = true } = {}) {
  if ((await health(port)).ok) return { started: false }
  if (!startIfMissing) throw new Error(`8803 report-docx 服务未启动，请先运行：python ${SERVICE_PY} --port ${port}`)
  if (!fs.existsSync(SERVICE_PY)) throw new Error(`找不到导出服务脚本：${SERVICE_PY}`)

  console.log(`[export] 8803 未启动，正在自动拉起 Python 服务…`)
  const child = spawn('python', [SERVICE_PY, '--port', String(port)], {
    cwd: path.dirname(SERVICE_PY),
    detached: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stderr.on('data', (d) => {
    const s = String(d).trim()
    if (s) console.log('  [8803]', s)
  })

  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 400))
    if ((await health(port)).ok) {
      console.log('[export] 8803 服务已就绪')
      return { started: true, child }
    }
  }
  child.kill()
  throw new Error('8803 服务启动超时（30 次探活失败），请检查 pandoc 与 Python 环境')
}

/** 调 /export/docx，返回 docx Buffer */
export function postExport({ markdown, filename, layout, port = 8803 }) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify({ markdown, filename, layout }), 'utf8')
    const req = http.request(
      {
        host: '127.0.0.1', port, path: '/export/docx', method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': payload.length },
        timeout: 120000,
      },
      (res) => {
        if (res.statusCode !== 200) {
          let err = ''
          res.on('data', (c) => (err += c))
          res.on('end', () => reject(new Error(`导出失败 HTTP ${res.statusCode}: ${err.slice(0, 500)}`)))
          return
        }
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => resolve(Buffer.concat(chunks)))
      },
    )
    req.on('error', reject)
    req.on('timeout', () => { req.destroy(); reject(new Error('导出超时（120s）')) })
    req.write(payload)
    req.end()
  })
}

/** 一键导出：markdown → docx 文件落盘 */
export async function exportToDocx({ markdown, filename, layout, outPath, port = 8803 }) {
  const svc = await ensureService(port)
  try {
    const buf = await postExport({ markdown, filename, layout, port })
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    fs.writeFileSync(outPath, buf)
    return { outPath, bytes: buf.length, serviceStarted: svc.started }
  } finally {
    if (svc.started && svc.child) {
      svc.child.kill()
      console.log('[export] 已关闭临时启动的 8803 服务')
    }
  }
}
