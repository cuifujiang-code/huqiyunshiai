#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""线上 robustDecomposer 接入黑底内嵌图剥离（保留服务器独有依赖）"""
from pathlib import Path

P = Path('/var/teacher-api/server/batch/robustDecomposer.js')
s = P.read_text(encoding='utf-8')

if 'stripDarkInlineImages' in s:
    print('ALREADY_PATCHED')
    raise SystemExit(0)

old_import = "import { filterCompliantRows } from './questionComplianceGuard.js'"
new_import = "import { filterCompliantRows, stripDarkInlineImages } from './questionComplianceGuard.js'"
assert old_import in s, 'import anchor missing'
s = s.replace(old_import, new_import, 1)

old_call = "  const guarded = filterCompliantRows(rows, { entry: 'robustDecomposer', batchId, itemId })"
new_call = ("  const darkCleaned = await stripDarkInlineImages(rows, { entry: 'robustDecomposer', batchId, itemId })\n"
            "  const guarded = filterCompliantRows(darkCleaned, { entry: 'robustDecomposer', batchId, itemId })")
assert old_call in s, 'call anchor missing'
s = s.replace(old_call, new_call, 1)

P.write_text(s, encoding='utf-8')
print('PATCHED')
