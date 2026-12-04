/**
 * 试卷导出为真 .docx（公式为 Word 原生 OMML，可双击编辑）
 *
 * 架构：Node → 本机 Python 导出服务（127.0.0.1:8802）→ LaTeX→MathML→OMML→docx
 * 为什么不让 Node 直接生成：OMML 转换链（latex2mathml / mathml2omml / python-docx）
 * 在 Python 侧最成熟，Node 侧没有等价实现。
 */
import http from 'node:http'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const PY_HOST = process.env.EXAM_EXPORT_HOST || '127.0.0.1'
const PY_PORT = Number(process.env.EXAM_EXPORT_PORT || 8802)
const TIMEOUT_MS = Number(process.env.EXAM_EXPORT_TIMEOUT_MS || 120000)
/** Python 导出服务目录（与 exam_export.py 同目录） */
const PY_DIR = process.env.EXAM_EXPORT_DIR || '/var/teacher-api/_export'

/**
 * 通过 HTTP 调用 Python 导出服务
 * @returns {{buffer: Buffer, formulaCount: number}}
 */
export async function exportExamDocx(payload) {
  const body = JSON.stringify(payload)
  const result = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: PY_HOST,
        port: PY_PORT,
        path: '/export/docx',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': Buffer.byteLength(body),
        },
        timeout: TIMEOUT_MS,
      },
      (res) => {
        const chunks = []
        res.on('data', (d) => chunks.push(d))
        res.on('end', () => {
          const buf = Buffer.concat(chunks)
          const ct = res.headers['content-type'] || ''
          if (!ct.includes('wordprocessingml')) {
            let msg = '导出服务返回异常'
            try {
              const j = JSON.parse(buf.toString('utf8'))
              msg = j.error || j.message || msg
            } catch {
              msg = buf.toString('utf8').slice(0, 300)
            }
            reject(new Error(msg))
            return
          }
          resolve({
            buffer: buf,
            formulaCount: Number(res.headers['x-formula-count'] || 0),
          })
        })
      },
    )
    req.on('timeout', () => req.destroy(new Error('导出超时')))
    req.on('error', (err) => reject(new Error(`无法连接导出服务(${PY_HOST}:${PY_PORT})：${err.message}`)))
    req.write(body)
    req.end()
  })
  return result
}

/**
 * 兜底：直接调 Python 脚本（HTTP 服务不可用时）
 */
export async function exportExamDocxByScript(payload) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'exam_export_'))
  const inFile = path.join(tmpDir, 'in.json')
  const outFile = path.join(tmpDir, 'out.docx')
  await fs.writeFile(inFile, JSON.stringify(payload), 'utf8')

  await new Promise((resolve, reject) => {
    const py = spawn('python3', [path.join(PY_DIR, 'exam_export.py'), inFile, outFile], {
      cwd: PY_DIR,
      timeout: TIMEOUT_MS,
    })
    let err = ''
    py.stderr.on('data', (d) => { err += d.toString() })
    py.on('error', reject)
    py.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.slice(0, 300) || `退出码 ${code}`))))
  })

  const buffer = await fs.readFile(outFile)
  await fs.rm(tmpDir, { recursive: true, force: true })
  return { buffer, formulaCount: 0 }
}
