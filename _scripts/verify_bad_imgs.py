#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""低并发复核坏图，纠正高并发限流误判"""
import json
import urllib.request
from concurrent.futures import ThreadPoolExecutor

SCAN = '/home/ubuntu/active_img_scan.json'
OUT = '/home/ubuntu/active_bad_verified.json'

data = json.load(open(SCAN, encoding='utf-8'))
srcs = sorted({im['src'] for q in data for im in q['badImgs'] if not im['isData']})
print('CANDIDATE_URLS', len(srcs), flush=True)


def check(u):
    try:
        req = urllib.request.Request(u, headers={'User-Agent': 'hq-verify/1.0'})
        with urllib.request.urlopen(req, timeout=20) as r:
            b = r.read()
        return (u, len(b))
    except Exception:
        return (u, 0)


with ThreadPoolExecutor(max_workers=4) as ex:
    res = list(ex.map(check, srcs))

dead = {u for u, n in res if n == 0}
alive = [u for u, n in res if n > 0]
print('ALIVE', len(alive), 'DEAD', len(dead), flush=True)

# 回落到题目：只要有一张真死链，该题就进删除名单
bad_qids = []
for q in data:
    for im in q['badImgs']:
        if im['isData'] or im['src'] in dead:
            bad_qids.append(q['id'])
            break

json.dump({'deadUrls': sorted(dead), 'badQids': bad_qids},
          open(OUT, 'w', encoding='utf-8'), ensure_ascii=False)
print('BAD_QIDS', len(bad_qids), flush=True)
