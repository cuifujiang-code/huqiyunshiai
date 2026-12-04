#!/usr/bin/env python3
# 线上 robustDecomposer.js 合规补丁：接入统一守卫模块（不改动服务器版独有依赖）
from pathlib import Path

PATH = Path('/var/teacher-api/server/batch/robustDecomposer.js')
s = PATH.read_text(encoding='utf-8')

anchor = "import { createServiceRoleClient, getSupabaseAdmin } from '../supabaseAdmin.js'\n"
if "questionComplianceGuard.js" not in s:
    assert anchor in s, 'import anchor not found'
    s = s.replace(anchor, anchor + "import { filterCompliantRows } from './questionComplianceGuard.js'\n", 1)

old = """  // 斩草除根：图片没存下来 / 公式损坏 / 死链的半成品题，一律不允许入库（纯内联，无新依赖）
  const isUnusableRow = (row) => {
    const s = String(row.content || '')
    return /\\[图片[:：]?\\d+\\]/.test(s)
      || /\\[图片占位符\\]/.test(s)
      || /【公式待补】/.test(s)
      || /mvcdpeddwugpenvsegim\\.supabase\\.co/i.test(s)
  }
  const beforeReject = rows.length
  const cleanRows = rows.filter((row) => !isUnusableRow(row))
  const rejected = beforeReject - cleanRows.length
  if (rejected > 0) console.warn('[robustDecomposer] 已拦截半成品题，禁止入库', { batchId, itemId, rejected })
  if (cleanRows.length === 0) {
    console.warn('[robustDecomposer] 全部题目均为半成品被拦截，跳过入库', { batchId, itemId })
    return 0
  }
  rows.length = 0
  rows.push(...cleanRows)
"""

new = """  // 合规底线：三字段含 supabase / 非本站外链图片 / 半成品题，一律不允许入库（统一守卫，命中即报警）
  const guarded = filterCompliantRows(rows, { entry: 'robustDecomposer', batchId, itemId })
  const rejected = guarded.rejected
  if (guarded.rows.length === 0) {
    console.warn('[robustDecomposer] 全部题目均为半成品被拦截，跳过入库', { batchId, itemId })
    return 0
  }
  rows.length = 0
  rows.push(...guarded.rows)
"""

if old in s:
    s = s.replace(old, new, 1)
    print('REPLACED_OLD_INLINE_BLOCK')
elif 'const guarded = filterCompliantRows(rows, { entry:' in s:
    print('ALREADY_PATCHED')
else:
    raise SystemExit('PATCH_ANCHOR_NOT_FOUND')

PATH.write_text(s, encoding='utf-8')
print('GUARD_IMPORT=' + str('questionComplianceGuard.js' in s))
print('NO_LEGACY_DOMAIN_ONLY=' + str('mvcdpeddwugpenvsegim\\.supabase\\.co' not in s))
