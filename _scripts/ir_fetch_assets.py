#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ir_fetch_assets.py — 组卷前把 IR 里的图资产下载到本地，回填 path/sha256。

用法：python _scripts/ir_fetch_assets.py --ir <questions_ir_xxx.json>
输出：同目录 assets/<figid>.<ext>；IR 中 figure.src 改为 assets/... 相对路径；assets[] 回填 path+sha256。
下载失败：figure.src="" 且 placeholder=true（渲染时显示占位），不静默丢图。
"""
import argparse
import hashlib
import json
import os
import re
import urllib.request

EXT_RE = re.compile(r'\.(png|jpe?g|webp|gif)(?:\?|$)', re.I)


def download(url, dest_dir, fid):
    os.makedirs(dest_dir, exist_ok=True)
    m = EXT_RE.search(url)
    ext = (m.group(1).lower() if m else 'png')
    dest = os.path.join(dest_dir, f"{fid}.{ext}")
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 huqi-clean'})
    with urllib.request.urlopen(req, timeout=30) as r:
        data = r.read()
    open(dest, 'wb').write(data)
    return dest, hashlib.sha256(data).hexdigest(), len(data)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ir', required=True)
    args = ap.parse_args()
    path = args.ir
    base = os.path.dirname(os.path.abspath(path))
    assets_dir = os.path.join(base, 'assets')
    irs = json.load(open(path, encoding='utf-8'))
    ok = fail = placeholder = 0
    for q in irs:
        by_id = {f['id']: f for f in q.get('figures') or []}
        for f in q.get('figures') or []:
            src = f.get('src') or ''
            if f.get('placeholder'):
                placeholder += 1
                continue
            if not src.startswith('http'):
                continue
            try:
                dest, sha, size = download(src, assets_dir, f['id'])
                rel = os.path.relpath(dest, base).replace('\\', '/')
                f['path'] = rel
                f['src'] = rel
                f['sha256'] = sha
                f['verified'] = True
                for a in q.get('assets') or []:
                    if a.get('id', '').startswith(f['id']) or a.get('url') == src:
                        a['path'] = rel
                        a['sha256'] = sha
                        a['url'] = rel
                        a['note'] = f"已下载 {size} bytes"
                ok += 1
            except Exception as e:  # noqa: BLE001
                f['src'] = ''
                f['placeholder'] = True
                f['note'] = f"下载失败：{str(e)[:80]}"
                fail += 1
    json.dump(irs, open(path, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(f"[assets] downloaded={ok} failed={fail} placeholders={placeholder} → {assets_dir}")


if __name__ == '__main__':
    main()
