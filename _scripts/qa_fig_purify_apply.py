#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""按 v2 扫描结果移除坏图（保留题干），输出待更新 CSV 与纯图题隔离名单"""
import csv
import json
import re

SRC = '/home/ubuntu/fig_input.json'
SCAN = '/home/ubuntu/fig_scan_v2.json'
OUT_CSV = '/home/ubuntu/fig_purified.csv'
OUT_PURE = '/home/ubuntu/fig_pure_ids.json'

IMG_TAG_RE = re.compile(r'<img\b[^>]*>', re.I)
SRC_RE = re.compile(r'\bsrc=["\']([^"\']+)["\']', re.I)

rows = {r['id']: r.get('content') or '' for r in json.load(open(SRC, encoding='utf-8'))}
scan = json.load(open(SCAN, encoding='utf-8'))

updated = 0
removed_imgs = 0
pure_ids = []

with open(OUT_CSV, 'w', encoding='utf-8', newline='') as f:
    w = csv.writer(f)
    for item in scan:
        qid = item['id']
        content = rows.get(qid)
        if content is None:
            continue
        bad = item['badImgs']

        def drop(mt):
            tag = mt.group(0)
            m = SRC_RE.search(tag)
            if not m:
                return tag
            src = m.group(1)
            for b in bad:
                bs = b['src']
                if b['isData']:
                    # data: 图在扫描结果里被截断到 120 字符，用前缀匹配
                    if src.startswith(bs) or src[:120] == bs:
                        return ''
                else:
                    if src == bs:
                        return ''
            return tag

        new_content = IMG_TAG_RE.sub(drop, content)
        new_content = re.sub(r'\n{3,}', '\n\n', new_content).strip()
        if new_content != content:
            w.writerow([qid, new_content])
            updated += 1
            removed_imgs += content.count('<img') - new_content.count('<img')

        core = re.sub(r'<img\b[^>]*>', '', new_content)
        core = re.sub(r'<[^>]+>', '', core)
        core = re.sub(r'\s+', '', core)
        if item['coreLen'] < 10 and len(core) < 10:
            pure_ids.append(qid)

json.dump(pure_ids, open(OUT_PURE, 'w', encoding='utf-8'), ensure_ascii=False)
print(f'UPDATED_ROWS={updated}')
print(f'REMOVED_IMGS={removed_imgs}')
print(f'PURE_IDS={len(pure_ids)}')
