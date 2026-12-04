#!/usr/bin/env node
/**
 * Agent 产物归档/清理（默认每天由 crontab 调用）
 * ------------------------------------------------------------------
 * · 根目录中 mtime 超过 --days（默认 30 天）的产物 → artifacts/agent/archive/YYYY-MM/
 * · archive 中超过 --purge-days（默认 90 天）的产物 → 永久删除
 * · --dry-run 只打印计划，不动文件
 * 用法：
 *   node scripts/archive_agent_artifacts.mjs --days=30 --purge-days=90
 *   node scripts/archive_agent_artifacts.mjs --dir=/tmp/agent_artifacts --dry-run
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const argv = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, ...rest] = a.replace(/^--/, '').split('=')
  return [k, rest.length ? rest.join('=') : true]
}))
const dir = String(argv.dir || process.env.AGENT_ARTIFACT_DIR || '/var/teacher-api/artifacts/agent')
const days = Math.max(1, Number(argv.days) || 30)
const purgeDays = Math.max(days + 1, Number(argv['purge-days']) || 90)
const dryRun = !!argv['dry-run']
const cutoff = Date.now() - days * 86400000
const purgeCutoff = Date.now() - purgeDays * 86400000

const fmt = (n) => `${(n / 1024).toFixed(1)}KB`

async function safeList(d) {
  try { return await fs.readdir(d, { withFileTypes: true }) } catch (e) {
    if (e?.code === 'ENOENT') return []
    throw e
  }
}

async function run() {
  let archived = 0, archivedBytes = 0, purged = 0, purgedBytes = 0

  // 1) 根目录：超过 30 天 → 按月归档
  const archiveRoot = path.join(dir, 'archive')
  for (const entry of await safeList(dir)) {
    if (!entry.isFile()) continue
    const file = path.join(dir, entry.name)
    const st = await fs.stat(file)
    if (st.mtimeMs >= cutoff) continue
    const month = new Date(st.mtimeMs).toISOString().slice(0, 7)
    const targetDir = path.join(archiveRoot, month)
    const target = path.join(targetDir, entry.name)
    if (dryRun) console.log(`[archive] ${entry.name} -> archive/${month}/ (${fmt(st.size)})`)
    else {
      await fs.mkdir(targetDir, { recursive: true })
      try { await fs.rename(file, target) } catch (e) {
        if (e?.code !== 'EXDEV') throw e
        await fs.copyFile(file, target)
        await fs.unlink(file)
      }
    }
    archived++
    archivedBytes += st.size
  }

  // 2) 归档区：超过 90 天 → 永久删除
  for (const monthEntry of await safeList(archiveRoot)) {
    if (!monthEntry.isDirectory()) continue
    const monthDir = path.join(archiveRoot, monthEntry.name)
    for (const entry of await safeList(monthDir)) {
      if (!entry.isFile()) continue
      const file = path.join(monthDir, entry.name)
      const st = await fs.stat(file)
      if (st.mtimeMs >= purgeCutoff) continue
      if (dryRun) console.log(`[purge] archive/${monthEntry.name}/${entry.name} (${fmt(st.size)})`)
      else await fs.unlink(file)
      purged++
      purgedBytes += st.size
    }
  }

  console.log(`[agent-artifacts] dir=${dir} days=${days} purgeDays=${purgeDays}${dryRun ? ' DRY_RUN' : ''}`)
  console.log(`[agent-artifacts] archived=${archived} (${fmt(archivedBytes)}) purged=${purged} (${fmt(purgedBytes)})`)
  return { archived, archivedBytes, purged, purgedBytes }
}

run().catch((e) => {
  console.error('[agent-artifacts] FAILED', e?.message || e)
  process.exitCode = 1
})
