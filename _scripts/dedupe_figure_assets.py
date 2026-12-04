# -*- coding: utf-8 -*-
"""dedupe_figure_assets.py — 清理图资产重复（仅规范资产目录 assets18；demo/证据目录不动）。

按 sha256 去重，保留首次出现的规范副本；输出报告。
"""
import hashlib
import json
import os

ROOT = r"E:\华祺云师AI\_eval\round3_acceptance\ir\assets18"
REPORT = r"E:\华祺云师AI\_eval\round3_acceptance\DEDUPE_FIGURE_ASSETS_20261204.json"

seen, removed = {}, []
for f in sorted(os.listdir(ROOT)):
    if not f.lower().endswith((".png", ".jpg", ".jpeg", ".webp")):
        continue
    p = os.path.join(ROOT, f)
    sha = hashlib.sha256(open(p, "rb").read()).hexdigest()
    if sha in seen:
        removed.append(p)
        os.remove(p)
    else:
        seen[sha] = p

out = {"scope": ROOT, "unique": len(seen), "duplicates_removed": len(removed), "removed": removed}
json.dump(out, open(REPORT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
print(json.dumps(out, ensure_ascii=False))
