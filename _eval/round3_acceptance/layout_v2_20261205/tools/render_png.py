# -*- coding: utf-8 -*-
"""render_png.py — PyMuPDF 渲染 PDF 首页 PNG（150dpi 全页 + 局部放大）。只读 PDF。"""
import os, sys, json
import fitz

def render(pdf_path, out_dir, name):
    doc = fitz.open(pdf_path)
    page = doc[0]
    os.makedirs(out_dir, exist_ok=True)
    full = os.path.join(out_dir, f"{name}_p1.png")
    page.get_pixmap(dpi=150).save(full)
    return {"png": full}

if __name__ == "__main__":
    out_dir = sys.argv[1]
    pairs = sys.argv[2:]
    res = []
    for i in range(0, len(pairs), 2):
        pdf_path, name = pairs[i], pairs[i+1]
        r = render(pdf_path, out_dir, name)
        res.append({"pdf": pdf_path, **r})
        print("rendered", r["png"])
