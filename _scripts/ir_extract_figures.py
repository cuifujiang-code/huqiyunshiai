#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ir_extract_figures.py — 从源 docx 按题抽取图资产 → 回填 IR（role=stem|option|analysis）。

链路：docx（原卷）→ 段落顺序遍历 → 题号分段 → 段落内 a:blip 图片 → 过滤公式小图
     → 保存 assets/<qid>_fig_<role>_<n>.png（sha256/宽高）→ 回填 IR figures/assets。
用法：
  python _scripts/ir_extract_figures.py --docx <原卷.docx> --ir <questions_ir_xxx.json> [--out-assets <dir>]
  python _scripts/ir_extract_figures.py --docx <原卷.docx> --report-only     # 只统计每题的图数量
说明：源数据没有原始 docx / docx 无内嵌图时，IR 保留占位（不编造）。
"""
import argparse
import hashlib
import json
import os
import re
from io import BytesIO

from docx import Document
from PIL import Image

QNO_RE = re.compile(r'^\s*(\d{1,3})\s*[.．、]')
SECTION_ANS_RE = re.compile(r'答案|解析|详解|【答案】|【解析】')


def is_figure_image(blob):
    try:
        im = Image.open(BytesIO(blob))
        w, h = im.size
    except Exception:
        return False
    # 过滤公式/小图标：图至少一边 >=140px 且面积够
    return (w >= 140 and h >= 40) or (min(w, h) >= 60 and w * h >= 12000)


def iter_paragraph_images(doc):
    """yield (paragraph_index, text, [image_bytes], rel_ids)"""
    for idx, p in enumerate(doc.paragraphs):
        text = (p.text or '').strip()
        blips = p._p.xpath('.//a:blip/@r:embed')
        imgs = []
        for rid in blips:
            try:
                part = p.part.related_parts[rid]
                imgs.append(part.blob)
            except Exception:
                continue
        if text or imgs:
            yield idx, text, imgs


def extract(docx_path, out_dir, report_only=False):
    doc = Document(docx_path)
    os.makedirs(out_dir, exist_ok=True) if not report_only else None
    cur_no = 0
    in_answer = False
    per_q = {}
    rows = []
    for idx, text, imgs in iter_paragraph_images(doc):
        if SECTION_ANS_RE.search(text):
            in_answer = True
        m = QNO_RE.match(text)
        if m:
            cur_no = int(m.group(1))
            in_answer = False
            per_q.setdefault(cur_no, {'stem': [], 'option': [], 'analysis': [], 'imgs': []})
        elif cur_no and re.match(r'^[A-H]\s*[.．、]', text):
            per_q.setdefault(cur_no, {'stem': [], 'option': [], 'analysis': [], 'imgs': []})
        for blob in imgs:
            if not is_figure_image(blob):
                continue
            role = 'analysis' if in_answer else ('option' if re.match(r'^[A-H]\s*[.．、]', text) else 'stem')
            n = len(per_q.setdefault(cur_no, {'stem': [], 'option': [], 'analysis': [], 'imgs': []})[role])
            qid = f"q{cur_no:03d}"
            if not report_only:
                try:
                    fmt = (Image.open(BytesIO(blob)).format or 'PNG').lower()
                except Exception:
                    fmt = 'png'
                ext = 'jpg' if fmt in ('jpeg', 'jpg') else ('webp' if fmt == 'webp' else 'png')
                path = os.path.join(out_dir, f"{qid}_fig_{role}_{n + 1}.{ext}")
                open(path, 'wb').write(blob)
                per_q[cur_no][role].append(path)
            else:
                per_q[cur_no][role].append('(image)')
    for no in sorted(per_q):
        d = per_q[no]
        total = len(d['stem']) + len(d['option']) + len(d['analysis'])
        rows.append((no, len(d['stem']), len(d['option']), len(d['analysis']), total))
    return per_q, rows


def fill_ir(ir_path, per_q):
    irs = json.load(open(ir_path, encoding='utf-8'))
    base = os.path.dirname(os.path.abspath(ir_path))
    filled = 0
    for q in irs:
        no = int(q.get('no') or 0)
        d = per_q.get(no)
        if not d or not (d['stem'] or d['option'] or d['analysis']):
            continue
        figs, assets = [], []
        for role in ('stem', 'option', 'analysis'):
            for i, path in enumerate(d[role], 1):
                rel = os.path.relpath(path, base).replace('\\', '/')
                try:
                    w, h = Image.open(path).size
                except Exception:
                    w = h = None
                ext = os.path.splitext(path)[1].lower()
                mime = 'image/jpeg' if ext in ('.jpg', '.jpeg') else ('image/webp' if ext == '.webp' else 'image/png')
                fid = f"{q['id']}_fig_{role}_{i}"
                figs.append({'id': fid, 'role': role, 'src': rel, 'mime': mime, 'alt': '题图',
                             'width': w, 'height': h, 'origin': 'original', 'verified': True})
                assets.append({'id': f"{fid}_asset", 'kind': 'image', 'url': rel, 'path': rel,
                               'sha256': hashlib.sha256(open(path, 'rb').read()).hexdigest(),
                               'note': '从源 docx 按题抽取'})
        q['figures'] = figs
        q['assets'] = assets
        q['stem']['figures'] = [f['id'] for f in figs if f['role'] == 'stem']
        q['answer']['figures'] = [f['id'] for f in figs if f['role'] == 'analysis']
        q['analysis']['figures'] = [f['id'] for f in figs if f['role'] == 'analysis']
        q['meta']['has_figure'] = bool(figs)
        filled += 1
    json.dump(irs, open(ir_path, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    return filled


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--docx', required=True)
    ap.add_argument('--ir', default=None)
    ap.add_argument('--out-assets', default=None)
    ap.add_argument('--report-only', action='store_true')
    args = ap.parse_args()
    out_dir = args.out_assets or (os.path.join(os.path.dirname(os.path.abspath(args.ir)), 'assets') if args.ir else 'assets')
    per_q, rows = extract(args.docx, out_dir, args.report_only)
    n_q = len([r for r in rows if r[4] > 0])
    print(f"[extract] {os.path.basename(args.docx)}：有图题 {n_q}/{len(rows)}，图片合计 {sum(r[4] for r in rows)}")
    for r in rows:
        if r[4]:
            print(f"  第{r[0]}题 stem={r[1]} option={r[2]} analysis={r[3]}")
    if args.ir and not args.report_only:
        filled = fill_ir(args.ir, per_q)
        print(f"[extract] IR 回填 {filled} 题 → {args.ir}")


if __name__ == '__main__':
    main()
