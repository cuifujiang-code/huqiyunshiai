# -*- coding: utf-8 -*-
"""crop_pdf.py — 局部放大渲染（密封线区 / 图注区），用于人工目检。只读 PDF。"""
import os, sys
import fitz

pdf, out, name = sys.argv[1], sys.argv[2], sys.argv[3]
mode = sys.argv[4] if len(sys.argv) > 4 else "seal"
doc = fitz.open(pdf); page = doc[0]
if mode == "seal":
    clip = fitz.Rect(35, 30, 400, 150)
else:
    clip = fitz.Rect(200, 230, 400, 380)  # 图注/脚注区
page.get_pixmap(dpi=300, clip=clip).save(os.path.join(out, f"{name}_{mode}_zoom.png"))
print("saved", os.path.join(out, f"{name}_{mode}_zoom.png"))
