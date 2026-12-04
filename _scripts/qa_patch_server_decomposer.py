#!/usr/bin/env python3
"""在服务器原始 robustDecomposer.js 上做最小内联补丁：入库前拦截半成品题。无新 import。"""
P = '/var/teacher-api/server/batch/robustDecomposer.js'

OLD = """  const rows = questions.map((q, i) => normalizeBankInsertRow(q, batchId, teacherId, itemId, i, taskMeta))
  console.log('[robustDecomposer] 准备入库', {
"""

NEW = """  const rows = questions.map((q, i) => normalizeBankInsertRow(q, batchId, teacherId, itemId, i, taskMeta))
  // 斩草除根：图片没存下来 / 公式损坏 / 死链的半成品题，一律不允许入库（纯内联，无新依赖）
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
  console.log('[robustDecomposer] 准备入库', {
"""

def main():
    s = open(P, encoding='utf-8').read()
    if '斩草除根' in s:
        print('ALREADY_PATCHED'); return
    if OLD not in s:
        raise SystemExit('PATTERN_NOT_FOUND')
    s = s.replace(OLD, NEW, 1)
    open(P, 'w', encoding='utf-8').write(s)
    print('PATCHED')

if __name__ == '__main__':
    main()
