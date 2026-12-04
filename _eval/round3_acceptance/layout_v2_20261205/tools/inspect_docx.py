# -*- coding: utf-8 -*-
"""概览 reference-paper.docx 的页面/字体/缩进/密封线元素（只读）。"""
import json
import sys

import docx
from docx.shared import Emu

P = r'E:\华祺云师AI\_eval\refs\reference-paper.docx'


def mm(v):
    if v is None:
        return None
    return round(Emu(v).mm, 2) if isinstance(v, int) else round(v.mm, 2)


def pt(v):
    if v is None:
        return None
    return round(Emu(v).pt, 2) if isinstance(v, int) else round(v.pt, 2)


d = docx.Document(P)
out = {'sections': []}
for s in d.sections:
    out['sections'].append({
        'page_mm': [mm(s.page_width), mm(s.page_height)],
        'margins_mm': {'top': mm(s.top_margin), 'bottom': mm(s.bottom_margin),
                       'left': mm(s.left_margin), 'right': mm(s.right_margin)},
        'header_dist_mm': mm(s.header_distance), 'footer_dist_mm': mm(s.footer_distance),
    })

paras = []
for i, para in enumerate(d.paragraphs):
    pf = para.paragraph_format
    run0 = para.runs[0] if para.runs else None
    paras.append({
        'i': i, 'text': para.text, 'style': para.style.name,
        'align': str(pf.alignment),
        'first_line_indent_pt': pt(pf.first_line_indent),
        'left_indent_pt': pt(pf.left_indent),
        'space_before_pt': pt(pf.space_before),
        'space_after_pt': pt(pf.space_after),
        'line_spacing': pf.line_spacing,
        'font_pt': pt(run0.font.size) if run0 else None,
        'font_name': (run0.font.name if run0 else None),
        'bold': bool(run0.bold) if run0 else None,
    })
out['paragraphs'] = paras

# 文本框/竖排：检查 document.xml 中的 drawing/textbox/vml
from docx.oxml.ns import qn
body = d.element.body
xml = body.xml
out['has_textbox'] = ('w:txbxContent' in xml) or ('v:textbox' in xml)
out['has_pict'] = 'w:pict' in xml
out['has_vml_shapetype'] = 'v:shapetype' in xml

# 表格
out['tables'] = []
for t in d.tables:
    rows = []
    for r in t.rows:
        rows.append([c.text.strip()[:40] for c in r.cells])
    out['tables'].append(rows)

print(json.dumps(out, ensure_ascii=False, indent=1))
