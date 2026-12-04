#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""在服务器端筛查：题目配图是否为真实白底图（排除 1.7KB 的黑底表情图）"""
import json
import re
import sys
import urllib.request

SRC = sys.argv[1] if len(sys.argv) > 1 else '/tmp/q5.json'
OUT = sys.argv[2] if len(sys.argv) > 2 else '/tmp/q5_real.json'

with open(SRC, encoding='utf-8') as f:
    qs = json.load(f) or []

real = []
for q in qs:
    urls = re.findall(r'<img[^>]+src=["\']([^"\']+)["\']', q.get('content') or '')
    if not urls:
        continue
    url = urls[0]
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'curl/8'})
        with urllib.request.urlopen(req, timeout=20) as r:
            data = r.read()
    except Exception as e:
        print('FETCH_FAIL', q['id'][:8], e)
        continue
    print('SIZE', len(data), q['id'][:8], url.split('/')[-1][:50])
    if len(data) >= 15000:
        real.append(q)

with open(OUT, 'w', encoding='utf-8') as f:
    json.dump(real[:6], f, ensure_ascii=False)

print('REAL_COUNT', len(real))
