# -*- coding: utf-8 -*-
"""
考察意图标签分布报告
读取 _reports/agent/intent_store.json（全量分级清洗产物）
生成 HTML 报告：方法标签分布、深度分布、主脑裁决占比、学期分布、题库含金量评估
"""
import json, sys, html
from pathlib import Path
from collections import Counter
from datetime import datetime

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
ROOT = Path(r'E:/华祺云师AI')
STORE = ROOT / '_reports/agent/intent_store.json'
PROGRESS = ROOT / '_reports/agent/full_clean_progress.jsonl'
OUT = ROOT / '_reports/agent/意图标签分布报告.html'

records = []
if STORE.exists():
    d = json.loads(STORE.read_text(encoding='utf-8'))
    records = list(d.values()) if isinstance(d, dict) else d
if not records and PROGRESS.exists():
    records = [json.loads(l) for l in PROGRESS.read_text(encoding='utf-8').split('\n') if l.strip()]

n = len(records)
print(f'[report] {n} 条清洗记录')

CSS = """
body{font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;background:#f5f7fa;color:#1f2937;margin:0;padding:32px;line-height:1.7}
.wrap{max-width:1200px;margin:0 auto}
h1{font-size:26px;margin:0 0 6px}.sub{color:#6b7280;font-size:13px;margin-bottom:24px}
.cards{display:flex;gap:14px;margin-bottom:22px;flex-wrap:wrap}
.card{flex:1;min-width:140px;background:#fff;border-radius:12px;padding:16px;box-shadow:0 1px 3px #0001}
.card .v{font-size:25px;font-weight:700;color:#2563eb}.card .l{font-size:12px;color:#6b7280;margin-top:4px}
section{background:#fff;border-radius:12px;padding:20px;margin-bottom:20px;box-shadow:0 1px 3px #0001}
h2{font-size:17px;margin:0 0 14px;border-left:4px solid #2563eb;padding-left:10px}
table{width:100%;border-collapse:collapse;font-size:12.5px}
th{background:#f3f4f6;text-align:left;padding:8px 9px;color:#374151;font-weight:600}
td{padding:7px 9px;border-bottom:1px solid #f0f0f0;vertical-align:middle}
.bar{height:9px;border-radius:5px;background:#eef2f7;overflow:hidden;min-width:120px}
.bar>i{display:block;height:100%;background:linear-gradient(90deg,#3b82f6,#2563eb)}
.num{text-align:right;font-variant-numeric:tabular-nums}
.depth{display:inline-block;width:52px;text-align:center;border-radius:5px;padding:1px 0;font-weight:600;font-size:11px}
.d5{background:#fee2e2;color:#991b1b}.d4{background:#fed7aa;color:#9a3412}.d3{background:#fef3c7;color:#92400e}.d2{background:#dcfce7;color:#166534}
.note{font-size:12px;color:#9ca3af;margin-top:10px}
"""

def bar(pct, color='#2563eb'):
    return f"<div class='bar'><i style='width:{min(pct,100):.1f}%;background:{color}'></i></div>"

# 统计
methods = Counter((x.get('method') or '未标注') for x in records)
tiers = Counter((x.get('tier') or '?') for x in records)
depths = Counter(int(x.get('depth') or 0) for x in records)
brains = sum(1 for x in records if x.get('brain'))
semesters = Counter(f"{x.get('grade','?')}{x.get('term','?')}" for x in records)
sources = Counter((x.get('source') or '') for x in records)

# 方法标签分布表
maxc = max(methods.values()) if methods else 1
method_rows = ''
for m, c in methods.most_common(30):
    pct = c / max(n, 1) * 100
    method_rows += (f"<tr><td>{html.escape(m)}</td><td class='num'>{c:,}</td>"
                    f"<td class='num'>{pct:.1f}%</td><td>{bar(pct / maxc * 100)}</td></tr>")

# 深度分布
depth_rows = ''
for d in sorted(depths, reverse=True):
    if not d: continue
    c = depths[d]
    cls = {5:'d5',4:'d4',3:'d3'}.get(d, 'd2')
    depth_rows += f"<tr><td><span class='depth {cls}'>{d} 星</span></td><td class='num'>{c:,}</td><td class='num'>{c/max(n,1)*100:.1f}%</td></tr>"

tier_rows = ''.join(f"<tr><td>{html.escape(t)}</td><td class='num'>{c:,}</td><td class='num'>{c/max(n,1)*100:.1f}%</td></tr>" for t, c in tiers.most_common())
sem_rows = ''.join(f"<tr><td>{html.escape(s)}</td><td class='num'>{c:,}</td></tr>" for s, c in semesters.most_common())

# 含金量指标
deep_cnt = sum(c for d, c in depths.items() if d >= 4)
brain_pct = brains / max(n, 1) * 100
deep_pct = deep_cnt / max(n, 1) * 100
top_method, top_cnt = (methods.most_common(1) or [('—', 0)])[0]

html_doc = f"""<!DOCTYPE html><html lang='zh-CN'><head><meta charset='utf-8'>
<title>考察意图标签分布报告</title><style>{CSS}</style></head><body><div class='wrap'>
<h1>题库考察意图标签分布报告</h1>
<div class='sub'>全量分级清洗产物 · 主脑裁决方法论固化 · 生成于 {datetime.now():%Y-%m-%d %H:%M}</div>
<div class='cards'>
<div class='card'><div class='v'>{n:,}</div><div class='l'>已清洗题目</div></div>
<div class='card'><div class='v'>{len(methods)}</div><div class='l'>不同方法标签</div></div>
<div class='card'><div class='v'>{brain_pct:.0f}%</div><div class='l'>主脑裁决占比</div></div>
<div class='card'><div class='v'>{deep_pct:.0f}%</div><div class='l'>4星及以上深度题</div></div>
</div>

<section><h2>一、题库含金量速判</h2>
<p>已清洗 <b>{n:,}</b> 道题，共沉淀 <b>{len(methods)}</b> 种可迁移的思想方法标签。
其中 <b>{deep_pct:.0f}%</b> 的题被判定为 4 星及以上深度结构题，<b>{brain_pct:.0f}%</b> 经主脑裁决器注入深层考察意图。
高频方法 TOP1 为 <b>{html.escape(top_method)}</b>（{top_cnt:,} 次）。</p>
<p class='note'>标签由 DeepSeek 生成、豆包批判、主脑裁决三级链路产出。主脑裁决为本地规则库，零 API 成本；只对高难题/低置信题介入，常规题保留生成+批判的浅层标签。</p>
</section>

<section><h2>二、方法标签分布 TOP30（含金量核心）</h2>
<table><tr><th style='width:40%'>思想方法标签</th><th class='num'>出现次数</th><th class='num'>占比</th><th style='width:30%'>分布</th></tr>{method_rows}</table>
</section>

<section><h2>三、意图深度分布</h2>
<table><tr><th>深度</th><th class='num'>题数</th><th class='num'>占比</th></tr>{depth_rows}</table>
<p class='note'>深度 5 = 主脑识别出的母结构（母不等式同构、折轴截面半圆、叉积面积化归等）；深度 1-2 = 常规概念/运算题。</p>
</section>

<section><h2>四、难度分层分布</h2>
<table><tr><th>层级</th><th class='num'>题数</th><th class='num'>占比</th></tr>{tier_rows}</table></section>

<section><h2>五、学期分布</h2>
<table><tr><th>学期</th><th class='num'>题数</th></tr>{sem_rows}</table></section>
</div></body></html>"""

OUT.write_text(html_doc, encoding='utf-8')
print(f'[report] -> {OUT}')
print(f'[report] TOP方法: {methods.most_common(5)}')
