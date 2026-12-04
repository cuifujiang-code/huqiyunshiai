/**
 * 后台 Worker 独立进程入口：先加载 .env.local，再启动并发 Worker。
 * PM2: pm2 start server/agent/agentWorkerBoot.js --name agent-worker
 */
import fs from 'node:fs'
import path from 'node:path'

// 加载顺序：.env（DeepSeek / 视觉接入点等基础配置）→ .env.local（本环境覆盖）。
// 铁律：只填尚未定义的变量，避免覆盖 PM2 显式注入的环境。
function loadEnvFile(file, label) {
  try {
    const text = fs.readFileSync(file, 'utf8')
    for (const line of text.split(/\r?\n/)) {
      const s = line.trim()
      if (!s || s.startsWith('#') || !s.includes('=')) continue
      const i = s.indexOf('=')
      const key = s.slice(0, i).trim()
      let value = s.slice(i + 1).trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      if (key && process.env[key] === undefined) process.env[key] = value
    }
    console.log('[worker-boot] env loaded:', label)
  } catch (e) {
    console.warn(`[worker-boot] ${label} 未加载:`, e?.message || e)
  }
}

const cwd = process.cwd()
loadEnvFile(path.join(cwd, '.env'), '.env')
loadEnvFile(process.env.AGENT_ENV_FILE || path.join(cwd, '.env.local'), '.env.local')

const mod = await import('./agentWorker.js')
await mod.startWorker({
  concurrency: Number(process.env.AGENT_WORKER_CONCURRENCY) || 3,
  pollMs: Number(process.env.AGENT_WORKER_POLL_MS) || 700,
})
