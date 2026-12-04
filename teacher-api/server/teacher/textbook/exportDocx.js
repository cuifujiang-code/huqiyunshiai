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
const ROOT = path.resolve(HERE, '../../../..') // 本地=E:/华祺云师AI，服务器=/var（搬迁后上溯 4 级）
// 双目录结构：本地服务在 <ROOT>/server/office/，服务器在 <ROOT>/teacher-api/server/office/
// 取实际存在的路径；都不存在时保留本地候选用于错误提示
const SERVICE_PY_CANDIDATES = [
  path.join(ROOT, 'server/office/report_docx_service.py'),
  path.join(ROOT, 'teacher-api/server/office/report_docx_service.py'),
]
const SERVICE_PY = SERVICE_PY_CANDIDATES.find((p) => fs.existsSync(p)) || SERVICE_PY_CANDIDATES[0]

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

/**
 * 【统一兜底】把 Markdown 里的图片网络 URL（/api/... 或 http(s)://...）精准替换为服务器本地绝对路径。
 *
 * 背景：pandoc 在 8803 服务的临时目录里执行，遇到 `![配图](/api/textbook-assets/image1.png)`
 * 会当成磁盘路径去读 → `pandoc: /api/textbook-assets/image1.png: does not exist`，导致整份讲义导出失败。
 * 无论 markdown 来自无损路径、AI 老路径还是 Agent 工具，导出前都必须过这一层。
 *
 * 查找顺序：taskId 专属目录 → assetDir → storageRoot/assets → 环境变量多根 → 生产默认根。
 * 找不到的图不静默丢弃：替换为醒目的"配图缺失"提示行，并汇总到 missing 返回给调用方。
 */
export function resolveMarkdownImages(markdown, opts = {}) {
  const {
    assetDir = '',
    storageRoot = '',
    extraRoots = [],
    envRoots = process.env.TEXTBOOK_ASSET_ROOTS || '',
  } = opts
  const roots = []
  const push = (p) => { if (p && !roots.includes(p)) roots.push(p) }
  push(assetDir)
  if (storageRoot) push(path.join(storageRoot, 'assets'))
  for (const r of String(envRoots).split(path.delimiter).filter(Boolean)) push(r)
  for (const r of extraRoots) push(r)
  // 生产默认根（服务器）
  push('/var/teacher-api/storage/textbook/assets')
  push('/var/teacher-api/storage/agent-tasks/assets')
  push('/var/teacher-api/artifacts/agent')
  // 本地开发根
  push(path.resolve(HERE, '../../../../_poc/lossless_rebuild/assets'))

  const missing = []
  const IMG = /!\[([^\]]*)\]\((\S+?)\)/g
  const out = String(markdown || '').replace(IMG, (whole, alt, url0) => {
    const url = String(url0 || '').trim()
    // 已是本地绝对路径 / 相对路径 / data URI：原样保留
    if (!/^\/api\//i.test(url) && !/^https?:\/\//i.test(url)) return whole
    const clean = url.split(/[?#]/)[0]
    let name = ''
    try { name = path.basename(decodeURIComponent(clean)) } catch { name = path.basename(clean) }
    if (!name) return whole
    const taskMatch = clean.match(/^\/api\/textbook\/assets\/([^/]+)\//)
    const candidates = []
    if (taskMatch && storageRoot) candidates.push(path.join(storageRoot, 'assets', taskMatch[1], name))
    for (const r of roots) candidates.push(path.join(r, name))
    let found = ''
    for (const c of candidates) {
      try { if (fs.existsSync(c) && fs.statSync(c).size > 0) { found = c; break } } catch {}
    }
    if (!found) {
      missing.push(url)
      return `> ⚠️ 配图缺失：${name}（原图未随文档导入，已跳过）`
    }
    return `![${alt}](${found})`
  })
  return { markdown: out, missing, roots }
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

/** 一键导出：markdown → docx 文件落盘（图片 URL 统一替换为本地绝对路径） */
export async function exportToDocx({ markdown, filename, layout, outPath, port = 8803, assetDir = '', storageRoot = '' }) {
  const resolved = resolveMarkdownImages(markdown, { assetDir, storageRoot })
  if (resolved.missing.length) {
    console.warn(`[export] 有 ${resolved.missing.length} 张图片无法定位本地文件，已替换为缺失提示：`, resolved.missing.slice(0, 5))
  }
  const svc = await ensureService(port)
  try {
    const buf = await postExport({ markdown: resolved.markdown, filename, layout, port })
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    fs.writeFileSync(outPath, buf)
    return { outPath, bytes: buf.length, serviceStarted: svc.started, missingImages: resolved.missing }
  } finally {
    if (svc.started && svc.child) {
      svc.child.kill()
      console.log('[export] 已关闭临时启动的 8803 服务')
    }
  }
}
