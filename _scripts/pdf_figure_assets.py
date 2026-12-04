#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""pdf_figure_assets.py — PDF/照片来源题目：按题裁图 → assets → IR（图资产入库）。

用法：
  python _scripts/pdf_figure_assets.py --pdf <paper.pdf> --ir <ir.json> --out-assets <dir> --report <json>

逻辑：
  - 逐页取文字块定位题号（^\s*(\d{1,2})[.、．]），取页面图片及其 bbox；
  - 图片按 bbox 归属：取图片上方最近的题号（无上方题号则取下方最近题号）；
  - 裁出图片区域（300dpi）→ assets/<qid>_fig_n.png，sha256/宽高/mime 入库；
  - 回填 IR figures[]/assets[]；输出覆盖率（有图题中拿到真实图的比例）。
"""
import argparse
import hashlib
import json
import os
import re

import fitz

QNO = re.compile(r'^\s*(\d{1,2})\s*[.．、]')


def page_question_positions(page):
    """返回 [(no, y0)]，按页内 y 排序。"""
    items = []
    for b in page.get_text("blocks"):
        x0, y0, x1, y1, text = b[:5]
        m = QNO.match((text or "").strip())
        if m:
            items.append((int(m.group(1)), float(y0)))
    items.sort(key=lambda x: x[1])
    return items


def assign_question(items, img_top):
    above = [it for it in items if it[1] <= img_top]
    if above:
        return above[-1][0]
    below = [it for it in items if it[1] > img_top]
    return below[0][0] if below else None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--pdf', required=True)
    ap.add_argument('--ir', required=True)
    ap.add_argument('--out-assets', required=True)
    ap.add_argument('--report', required=True)
    ap.add_argument('--dpi', type=int, default=300)
    ap.add_argument('--assign-order', action='store_true', default=False,
                    help='按 IR 中图题的图数顺序依次对应 PDF 图片（适用于 PDF 由同一 IR 生成）')
    args = ap.parse_args()
    os.makedirs(args.out_assets, exist_ok=True)
    ir = json.load(open(args.ir, encoding='utf-8'))
    by_no = {q['no']: q for q in ir}
    expected = {q['no'] for q in ir if (q.get('meta') or {}).get('has_figure') or (q.get('figures') or [])}
    doc = fitz.open(args.pdf)
    assigned = {}
    seq = {}
    # 预先收集所有图片（按阅读顺序）与其页码/rect
    all_imgs = []
    for pno, page in enumerate(doc):
        items = page_question_positions(page)
        for im in page.get_images(full=True):
            xref = im[0]
            try:
                rects = page.get_image_rects(xref)
            except Exception:
                continue
            if rects:
                all_imgs.append((pno, page, xref, rects[0]))
    order_plan = []
    if args.assign_order:
        # 按 IR 顺序展开图题与每题的图数
        for q in sorted(ir, key=lambda x: int(x['no'])):
            n = len(q.get('figures') or [])
            order_plan.extend([int(q['no'])] * n)
    for idx, (pno, page, xref, rect) in enumerate(all_imgs):
        if args.assign_order:
            if idx >= len(order_plan):
                break
            no = order_plan[idx]
        else:
            items = page_question_positions(page)
            no = assign_question(items, rect.y0)
        if no is None or no not in by_no:
            continue
        q = by_no[no]
        seq[no] = seq.get(no, 0) + 1
        pix = page.get_pixmap(clip=rect, dpi=args.dpi)
        ext = 'png'
        fname = f"q{no:03d}_fig_stem_{seq[no]}.{ext}"
        path = os.path.join(args.out_assets, fname)
        pix.save(path)
        blob = open(path, 'rb').read()
        qid = q['id']
        fid = f"{qid}_fig_stem_{seq[no]}"
        rel = os.path.relpath(path, os.path.dirname(args.ir)).replace('\\', '/')
        fig = {'id': fid, 'role': 'stem', 'src': rel, 'mime': 'image/png',
               'width': pix.width, 'height': pix.height, 'origin': 'pdf-crop',
               'verified': True, 'source_pdf': os.path.basename(args.pdf), 'source_page': pno + 1}
        q.setdefault('figures', []).append(fig)
        q.setdefault('assets', []).append({'id': fid + '_asset', 'kind': 'image', 'url': rel,
                                           'path': rel, 'sha256': hashlib.sha256(blob).hexdigest(),
                                           'note': '从 PDF 按题裁图入库'})
        q.setdefault('meta', {})['has_figure'] = True
        assigned.setdefault(no, []).append(fname)
    # 旧循环体不再使用（保留占位以免变量未定义）
    for pno, page in enumerate([]):
        items = page_question_positions(page)
        for im in page.get_images(full=True):
            xref = im[0]
            try:
                info = doc.extract_image(xref)
                rects = page.get_image_rects(xref)
            except Exception:
                continue
            if not rects:
                continue
            rect = rects[0]
            no = assign_question(items, rect.y0)
            if no is None or no not in by_no:
                continue
            q = by_no[no]
            seq[no] = seq.get(no, 0) + 1
            pix = page.get_pixmap(clip=rect, dpi=args.dpi)
            ext = 'png'
            fname = f"q{no:03d}_fig_stem_{seq[no]}.{ext}"
            path = os.path.join(args.out_assets, fname)
            pix.save(path)
            blob = open(path, 'rb').read()
            qid = q['id']
            fid = f"{qid}_fig_stem_{seq[no]}"
            rel = os.path.relpath(path, os.path.dirname(args.ir)).replace('\\', '/')
            fig = {'id': fid, 'role': 'stem', 'src': rel, 'mime': 'image/png',
                   'width': pix.width, 'height': pix.height, 'origin': 'pdf-crop',
                   'verified': True, 'source_pdf': os.path.basename(args.pdf), 'source_page': pno + 1}
            q.setdefault('figures', []).append(fig)
            q.setdefault('assets', []).append({'id': fid + '_asset', 'kind': 'image', 'url': rel,
                                               'path': rel, 'sha256': hashlib.sha256(blob).hexdigest(),
                                               'note': '从 PDF 按题裁图入库'})
            q.setdefault('meta', {})['has_figure'] = True
            assigned.setdefault(no, []).append(fname)
    got = set(assigned)
    coverage = (len(got & expected) / len(expected) * 100) if expected else 0.0
    report = {'pdf': os.path.basename(args.pdf), 'ir': os.path.basename(args.ir),
              'expected_figure_questions': sorted(expected), 'got_figure_questions': sorted(got),
              'assets': {str(k): v for k, v in sorted(assigned.items())},
              'coverage_percent': round(coverage, 1),
              'acceptance_80pct': coverage >= 80.0, 'total_assets': sum(len(v) for v in assigned.values())}
    json.dump(report, open(args.report, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    json.dump(ir, open(args.ir, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(json.dumps(report, ensure_ascii=False))


if __name__ == '__main__':
    main()
