#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""全库带图题逐图精确扫描（只读）

输出每道题的每一张图判定，供后续「移除坏图 / 隔离纯图题」使用。
判定：SIZE(<10KB) / SHAPE(边长<50 或 长短边比>8) / DARK(黑底>50%) / FETCH(失败)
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
OUT = sys.argv[2] if len(sys.argv) > 2 else '/home/ubuntu/fig_scan_v2.json'

IMG_TAG_RE = re.compile(r'<img\b[^>]*>', re.I)
SRC_RE = re.compile(r'\bsrc=["\']([^"\']+)["\']', re.I)
ALT_RE = re.compile(r'\balt=["\']([^"\']*)["\']', re.I)
MIN_BYTES = 10 * 1024
cache = {}


def fetch(url):
    if url in cache:
        return cache[url]
    try:
        if url.startswith('data:image/'):
            raw = base64.b64decode(url.split(',', 1)[1])
        else:
            req = urllib.request.Request(url, headers={'User-Agent': 'hq-scan/2.0'})
            with urllib.request.urlopen(req, timeout=12) as r:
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
    except Exception:
        info = {'ok': False, 'bytes': 0, 'w': 0, 'h': 0, 'dark': 0.0}
    cache[url] = info
    return info


def judge(i):
    if not i.get('ok'):
        return ['FETCH']
    out = []
    if i['bytes'] < MIN_BYTES:
        out.append('SIZE')
    w, h = i.get('w') or 0, i.get('h') or 0
    if w and h and (w < 50 or h < 50 or max(w, h) / max(1, min(w, h)) > 8):
        out.append('SHAPE')
    if i.get('dark', 0) > 0.5:
        out.append('DARK')
    return out


def main():
    rows = json.load(open(SRC, encoding='utf-8')) or []
    urls = set()
    for r in rows:
        for tag in IMG_TAG_RE.findall(r.get('content') or ''):
            m = SRC_RE.search(tag)
            if m:
                urls.add(m.group(1))
    print('QUESTIONS', len(rows), 'URLS', len(urls), flush=True)
    with ThreadPoolExecutor(max_workers=48) as ex:
        list(ex.map(fetch, urls))

    out = []
    for r in rows:
        content = r.get('content') or ''
        tags = IMG_TAG_RE.findall(content)
        bad = []
        good = 0
        for tag in tags:
            m = SRC_RE.search(tag)
            if not m:
                continue
            u = m.group(1)
            info = fetch(u)
            reasons = judge(info)
            if reasons:
                bad.append({
                    'src': u if not u.startswith('data:') else u[:120],
                    'isData': u.startswith('data:'),
                    'bytes': info.get('bytes'),
                    'w': info.get('w'),
                    'h': info.get('h'),
                    'dark': round(info.get('dark', 0), 2),
                    'reasons': reasons,
                    'alt': (ALT_RE.search(tag).group(1) if ALT_RE.search(tag) else ''),
                })
            else:
                good += 1
        if bad:
            core = re.sub(r'<img\b[^>]*>', '', content)
            core = re.sub(r'<[^>]+>', '', core)
            core = re.sub(r'\s+', '', core)
            out.append({
                'id': r['id'],
                'badImgs': bad,
                'goodImgs': good,
                'coreLen': len(core),
                'coreHead': core[:40],
            })

    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False)

    total_bad_imgs = sum(len(x['badImgs']) for x in out)
    only_bad = sum(1 for x in out if x['goodImgs'] == 0)
    pure_img = sum(1 for x in out if x['goodImgs'] == 0 and x['coreLen'] < 10)
    summary = {
        'questions': len(rows),
        'bad_questions': len(out),
        'bad_images': total_bad_imgs,
        'only_bad_images': only_bad,
        'pure_image_questions': pure_img,
        'keep_text_remove_img': len(out) - pure_img,
    }
    print('SUMMARY', json.dumps(summary, ensure_ascii=False), flush=True)


if __name__ == '__main__':
    main()
