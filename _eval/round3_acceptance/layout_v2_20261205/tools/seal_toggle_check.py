# -*- coding: utf-8 -*-
"""seal_toggle_check.py — showSeal 开关证据：对比 showSeal=true/false 两份 PDF 的坐标与文本。"""
import json
import os
import sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fitz
from measure_common import build_page, first_nonspace_char

NEW = r"E:\华祺云师AI\_eval\round3_acceptance\layout_v2_20261205"
pairs = [
    ("showSeal=true", os.path.join(NEW, "v2", "probe", "probe_withhash.pdf")),
    ("showSeal=false", os.path.join(NEW, "v2", "probe", "probe_withhash_noseal.pdf")),
]
out = []
for tag, pdf in pairs:
    doc = fitz.open(pdf)
    page = doc[0]
    lines, spans = build_page(page)
    H = page.rect.height
    seal_chars = []
    for s in spans:
        w, h = s['bbox'][2] - s['bbox'][0], s['bbox'][3] - s['bbox'][1]
        ch, _ = first_nonspace_char(s)
        if ch and s['bbox'][1] < 130 and s['bbox'][0] < 75 and 4 <= w <= 11 and 6 <= h <= 13:
            seal_chars.append(ch)
    blanks = [s['text'] for s in spans if '姓名：' in s['text'] and '班级' in s['text']]
    body = [l for l in lines if 40 < l['bbox'][1] < H - 70]
    body_left = min((l['bbox'][0] for l in body), default=None)
    body_top = min((l['bbox'][1] for l in body), default=None)
    title = next((l for l in lines if '高三' in l['text']), None)
    out.append({
        "variant": tag, "pdf": pdf,
        "seal_vertical_chars": ''.join(seal_chars),
        "seal_vertical_count": len(seal_chars),
        "seal_blanks_present": bool(blanks),
        "has_seal_area_visual": bool(seal_chars) or bool(blanks),
        "body_left_ink": round(body_left, 2) if body_left else None,
        "body_top_ink": round(body_top, 2) if body_top else None,
        "title_y0": round(title['bbox'][1], 2) if title else None,
    })
with open(os.path.join(NEW, "probe", "seal_toggle_check.json"), "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, indent=1)
print(json.dumps(out, ensure_ascii=False, indent=1))
