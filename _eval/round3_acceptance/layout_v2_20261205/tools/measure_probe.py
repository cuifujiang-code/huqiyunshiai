# -*- coding: utf-8 -*-
"""measure_probe.py —— 测量探针 PDF 的 h2 / 题号 / 题干首字符 / 回行坐标（PyMuPDF bbox，只读）。

使用 measure_common（rawdict char 级 bbox）：Chrome 会把 CSS margin 间距在文本层记成空格，
span bbox 会被空格拉偏；这里统一取「首个非空白字符」的 bbox。

输出 JSON：[{pdf, page, body_left_ink, h2, question_rows}]
"""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fitz  # noqa: E402

from measure_common import build_page, first_nonspace_char, line_of_span  # noqa: E402

LEFT_MARGIN_PT = 19.0 * 72 / 25.4
QNO_RE = re.compile(r'^\d{1,3}\.$')
CJK_RE = re.compile(r'^[\u4e00-\u9fff]')


def measure(pdf):
    doc = fitz.open(pdf)
    page = doc[0]
    lines, spans = build_page(page)
    H = page.rect.height
    body = [l for l in lines if 120 < l['bbox'][1] < H - 70]
    body_left = min((l['bbox'][0] for l in body), default=None)

    h2 = []
    for l in lines:
        if re.match(r'^[一二三四五六七八九十]+、', l['text'].strip()):
            h2.append({'text': l['text'].strip()[:28], 'x0': round(l['bbox'][0], 2), 'y0': round(l['bbox'][1], 2),
                       'size': round(l['size'], 2), 'form': 'h2' if l['size'] >= 12.3 else 'para'})

    rows = []
    for q in [s for s in spans if QNO_RE.match(s['text'].strip())]:
        line = line_of_span(q, lines)
        q_char, q_bbox = first_nonspace_char(q)
        stem_text, stem_x = None, None
        if line:
            cands = sorted([s for s in line['spans'] if s['bbox'][0] >= q['bbox'][2] - 0.5], key=lambda s: s['bbox'][0])
            for cand in cands:
                ch, cbox = first_nonspace_char(cand)
                if ch is not None:
                    stem_text, stem_x = ch, cbox[0]
                    break
        if stem_text is None:
            cands = sorted([s for s in spans if abs(s['bbox'][1] - q['bbox'][1]) < 1.2 and s['bbox'][0] > q['bbox'][2] - 0.5],
                           key=lambda s: s['bbox'][0])
            for cand in cands:
                ch, cbox = first_nonspace_char(cand)
                if ch is not None:
                    stem_text, stem_x = ch, cbox[0]
                    break
        wrapped = None
        if line:
            qy = line['bbox'][1]
            cand = [l for l in lines if qy + 10 < l['bbox'][1] < qy + 34 and 11.4 < l['size'] < 13.2
                    and CJK_RE.match(l['text'].strip())]
            if cand:
                wrapped = min(cand, key=lambda l: l['bbox'][1])
        rows.append({
            'qno': q['text'].strip(), 'qno_x0': round(q_bbox[0], 2) if q_bbox else round(q['bbox'][0], 2),
            'qno_y0': round(q['bbox'][1], 2),
            'stem_first': stem_text,
            'stem_x0': round(stem_x, 2) if stem_x is not None else None,
            'stem_dx_from_qno_x0': round(stem_x - q_bbox[0], 2) if (stem_x is not None and q_bbox) else None,
            'wrapped_text': wrapped['text'][:16] if wrapped else None,
            'wrapped_x0': round(wrapped['bbox'][0], 2) if wrapped else None,
        })
    res = {'pdf': pdf, 'page': [round(page.rect.width, 2), round(page.rect.height, 2)],
           'body_left_ink': round(body_left, 2) if body_left is not None else None,
           'body_left_19mm_pt': round(LEFT_MARGIN_PT, 2),
           'h2': h2, 'question_rows': rows}
    doc.close()
    return res


if __name__ == '__main__':
    out_path = sys.argv[1]
    pdfs = sys.argv[2:]
    data = [measure(p) for p in pdfs]
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    print('wrote', out_path)
