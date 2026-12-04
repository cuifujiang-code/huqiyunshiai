/**
 * 合规验证：后端无任何云端 Supabase 依赖
 * 1) 静态扫描：源码无 SDK import / 云端 URL / 密钥读取
 * 2) 运行时：适配器恒为 local，客户端由本地 PG 兼容层提供
 * 3) 存储：上传落在本地磁盘，返回境内域名 /storage/ URL
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = path.resolve(process.argv[2] || '.')
let pass = 0
let fail = 0
const ok = (cond, name, extra = '') => {
  if (cond) { pass++; console.log('  ✅', name) }
  else { fail++; console.log('  ❌', name, extra) }
}

console.log('=== 1. 静态扫描：后端源码云端依赖 ===')
const scanRoots = ['server', 'teacher-api/api', 'teacher-api/server']
const files = []
const walk = (dir) => {
  if (!fs.existsSync(dir)) return
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(full)
    else if (ent.name.endsWith('.js')) files.push(full)
  }
}
scanRoots.forEach((r) => walk(path.join(ROOT, r)))

const banned = [
  "from '@supabase/supabase-js'",
  'createClient(url',
  'https://mvcdpeddwugpenvsegim.supabase.co',
  'process.env.SUPABASE_SERVICE_ROLE_KEY',
  'process.env.VITE_SUPABASE_URL',
  'process.env.SUPABASE_URL',
]
const hits = []
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8')
  for (const token of banned) {
    if (text.includes(token)) hits.push(path.relative(ROOT, f) + ' :: ' + token)
  }
}
ok(hits.length === 0, `${files.length} 个后端 JS 文件零云端依赖`, hits.slice(0, 5).join(' | '))
for (const h of hits.slice(0, 10)) console.log('     -', h)

console.log('=== 2. 运行时：适配器恒本地 ===')
const adapterUrl = pathToFileURL(path.join(ROOT, 'teacher-api/server/supabaseAdmin.js')).href + '?t=' + Date.now()
const adapter = await import(adapterUrl)
ok(adapter.useLocalBackend() === true, 'useLocalBackend() 恒为 true（无 DB_BACKEND 回退）')
ok(adapter.getSupabaseUrl().startsWith('postgresql://127.0.0.1:5432'), 'getSupabaseUrl 只返回本地 PG 串')
ok(adapter.getServiceRoleKey() === 'local_pg_service_role', 'getServiceRoleKey 不含云端密钥')
ok(adapter.isSupabaseAdminConfigured() === true, '配置检查恒通过（不依赖云端环境变量）')
const client = adapter.getSupabaseAdmin()
ok(Boolean(client && typeof client.from === 'function'), '客户端来自本地 PG 兼容层')

console.log('=== 3. 上传落在本地磁盘，URL 为境内域名 ===')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hq-storage-'))
process.env.LOCAL_STORAGE_ROOT = tmp
process.env.PUBLIC_BASE_URL = 'https://huqiyunshiai.online'
const storageUrl = pathToFileURL(path.join(ROOT, 'teacher-api/server/storageLocal.js')).href + '?t=' + Date.now()
const storage = await import(storageUrl)
const req = { headers: { host: 'huqiyunshiai.online' }, protocol: 'https' }
const urls = [
  await storage.uploadQuestionImage('T1', Buffer.from('fakepng'), 'image/png', 'q1.png', req),
  await storage.uploadPaperFile('U1', 'paper.pdf', Buffer.from('%PDF-1.4'), 'application/pdf', req),
  await storage.uploadBatchImage('B1', 0, Buffer.from('img'), 'image/png', 'image', req),
]
for (const u of urls) {
  ok(String(u).startsWith('https://huqiyunshiai.online/storage/'), '返回本地 /storage/ URL', String(u))
}
const allFiles = []
const walkFiles = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name)
    if (e.isDirectory()) walkFiles(p)
    else allFiles.push(p)
  }
}
walkFiles(tmp)
ok(allFiles.length >= 3, `上传文件落盘 ${allFiles.length} 个`)
ok(allFiles.every((f) => !f.includes('supabase')), '磁盘路径无 supabase 目录')
fs.rmSync(tmp, { recursive: true, force: true })

console.log('=== 4. 前端无云端 SDK ===')
const feFiles = []
walk(path.join(ROOT, 'src'))
for (const f of files.concat(feFiles)) { /* noop: keep linter calm */ }
const srcFiles = []
const walkSrc = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkSrc(p)
    else if (/\.(ts|tsx)$/.test(e.name)) srcFiles.push(p)
  }
}
walkSrc(path.join(ROOT, 'src'))
const feHits = srcFiles.filter((f) => {
  const t = fs.readFileSync(f, 'utf8')
  return t.includes("from '@supabase/supabase-js'") || t.includes('VITE_SUPABASE_URL') || t.includes('supabase.co/storage')
})
ok(feHits.length === 0, `${srcFiles.length} 个前端文件无云端 SDK/URL`, feHits.slice(0, 3).join(', '))

console.log(`\n===== 结果：${pass} 通过 / ${fail} 失败 =====`)
process.exit(fail ? 1 : 0)
