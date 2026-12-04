/**
 * figureAgentTools.js —— Agent Tool 与 CV 图题能力之间的适配层
 * ------------------------------------------------------------------
 * 默认调用 Python cv_figure_tools.py；解释器路径由 CV_PYTHON 指定。
 * 生产环境应预装 opencv-python-headless / numpy / pillow；失败时抛可读错误。
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const SCRIPT = path.resolve(__dirname, '../paperTools/cv_figure_tools.py')
const PY = process.env.CV_PYTHON || (process.platform === 'win32' ? 'python' : 'python3')

export function runCvFigureTool(command, payload = {}) {
  const input = JSON.stringify({ command, ...payload })
  const r = spawnSync(PY, [SCRIPT], {
    input,
    encoding: 'utf8',
    maxBuffer: 48 * 1024 * 1024,
    timeout: 180000,
  })
  if (r.error) throw new Error(`CV 工具启动失败：${r.error.message}`)
  const out = String(r.stdout || '').trim()
  let data
  try { data = JSON.parse(out) } catch {
    throw new Error(`CV 工具返回非 JSON：${out.slice(0, 200) || String(r.stderr || '').slice(0, 200)}`)
  }
  if (data.ok !== true) throw new Error(data.error || `CV 工具失败（exit ${r.status}）`)
  return data
}

export default { runCvFigureTool }
