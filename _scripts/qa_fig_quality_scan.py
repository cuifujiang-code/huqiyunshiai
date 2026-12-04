#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全库带图题图片质量只读扫描（不写库）

判定：
  SIZE  —— 图片字节数 < 10KB（图标/表情/坏图）
  SHAPE —— 宽或高 < 50px，或长边/短边 > 8（极度畸形）
  DARK  —— 黑底像素占比 > 50%（黑底表情图）
  FETCH —— 下载/解码失败
"""
import base64
import io
import json
import re
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor

from PIL import Image

SRC = sys.argv[1] if len(sys.argv) > 1 else '/home/ubuntu/fig_input.json'
OUT = sys.argv[2] if len(sys.argv) > 2 else '/home/ubuntu/fig_scan_result.json'

IMG_RE = re.compile(r'<img[^>]+src=["\']([^"\']+)["\']', re.I)
MIN_BYTES = 10 * 1024
cache = {}


def fetch(url):
    if url in cache:
        return cache[url]
    try:
        if url.startswith('data:image/'):
            raw = base64.b64decode(url.split(',', 1)[1])
        else:
            req = urllib.request.Request(url, headers={'User-Agent': 'hq-scan/1.0'})
            with urllib.request.urlopen(req, timeout=20) as r:
                raw = r.read()
        info = {'bytes': len(raw), 'w': 0, 'h': 0, 'dark': 0.0, 'ok': True}
        try:
            im = Image.open(io.BytesIO(raw))
            im.load()
            info['w'], info['h'] = im.size
            small = im.convert('RGB').resize((48, 48))
            px = list(small.getdata())
            dark = sum(1 for r, g, b in px if r < 40 and g < 40 and b < 40)
            info['dark'] = dark / max(1, len(px))
        except Exception:
            info['ok'] = False
        cache[url] = info
    except Exception:
        cache[url] = {'ok': False, 'bytes': 0, 'w': 0, 'h': 0, 'dark': 0.0}
    return cache[url]


def judge(info):
    reasons = []
    if not info.get('ok'):
        return ['FETCH']
    if info['bytes'] < MIN_BYTES:
        reasons.append('SIZE')
    w, h = info.get('w') or 0, info.get('h') or 0
    if w and h:
        long_side, short_side = max(w, h), max(1, min(w, h))
        if w < 50 or h < 50 or long_side / short_side > 8:
            reasons.append('SHAPE')
    if info.get('dark', 0) > 0.5:
        reasons.append('DARK')
    return reasons


def main():
    with open(SRC, encoding='utf-8') as f:
        rows = json.load(f) or []
    print('QUESTIONS', len(rows), flush=True)

    urls = set()
    for r in rows:
        for u in IMG_RE.findall(r.get('content') or ''):
            urls.add(u)
    print('UNIQUE_URLS', len(urls), flush=True)

    done = 0
    with ThreadPoolExecutor(max_workers=32) as ex:
        list(ex.map(fetch, urls))

    results = {}
    for r in rows:
        qid = r.get('id')
        us = IMG_RE.findall(r.get('content') or '')
        reasons = []
        detail = []
        for u in us:
            info = fetch(u)
            rs = judge(info)
            detail.append({'u': u[:90], 'b': info.get('bytes'), 'w': info.get('w'),
                           'h': info.get('h'), 'dark': round(info.get('dark', 0), 2),
                           'r': rs})
            for x in rs:
                if x not in reasons:
                    reasons.append(x)
        if reasons:
            results[qid] = {'reasons': reasons, 'imgs': detail[:3]}

    summary = {}
    for v in results.values():
        for x in v['reasons']:
            summary[x] = summary.get(x, 0) + 1
    summary['BAD_TOTAL'] = len(results)
    summary['GOOD_TOTAL'] = len(rows) - len(results)
    summary['ALL_TOTAL'] = len(rows)
    summary['UNIQUE_URLS'] = len(urls)

    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump({'summary': summary, 'bad': results}, f, ensure_ascii=False)

    print('SUMMARY', json.dumps(summary, ensure_ascii=False), flush=True)
    print('OUT', OUT, flush=True)


if __name__ == '__main__':
    main()
