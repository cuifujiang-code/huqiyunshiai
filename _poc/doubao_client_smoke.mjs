/**
 * 豆包客户端接入冒烟：验证配置摘要 + Seedream 文生图封装
 * 用法：node _poc/doubao_client_smoke.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve('E:/华祺云师AI')
const envText = fs.readFileSync(path.join(root, '.env.local'), 'utf8')
for (const line of envText.split(/\r?\n/)) {
  const m = line.match(/^([A-Za-z0-9_]+)=(.*)$/)
  if (m) process.env[m[1]] = m[2].trim()
}

const client = await import(pathToFileURL(path.join(root, 'teacher-api/server/doubaoClient.js')).href)
console.log('[config]', JSON.stringify(client.getDoubaoConfigSummary()))

const result = await client.generateDoubaoImage(
  '白色背景，标准直角三角形 ABC，直角在 C，从 A 向 C 作红色辅助线，清晰教学示意图',
  { watermark: false },
)
console.log('[image]', JSON.stringify({
  model: result.model,
  size: result.size,
  outputFormat: result.outputFormat,
  urlHead: result.url.slice(0, 120) + '...',
  usage: result.usage,
}))
