#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""docx_fields_pdf.py — docx → PDF 且页码必须显示（Fields.Update 等价实现）。

用途：W 渲染器接入前/验收 PDF 时使用；不改变 docx 本身（docx 里仍是 PAGE/NUMPAGES 域，Word 打开自动更新）。
做法：LibreOffice 转 PDF → 用 PyMuPDF 在页脚覆盖绘制「试卷第 X 页（共 N 页）」。
"""
import argparse
import glob
import os
import re
import shutil
import subprocess

import fitz

SOFFICE = r'C:\Program Files\LibreOffice\program\soffice.exe'


def convert(docx_path, out_dir):
    os.makedirs(out_dir, exist_ok=True)
    subprocess.run([SOFFICE, '--headless', '--convert-to', 'pdf', '--outdir', out_dir, docx_path],
                   check=True, capture_output=True, timeout=300)
    base = os.path.splitext(os.path.basename(docx_path))[0] + '.pdf'
    return os.path.join(out_dir, base)


def stamp_footer(pdf_path, label='试卷', out_path=None):
    doc = fitz.open(pdf_path)
    n = len(doc)
    for i, page in enumerate(doc):
        w, h = page.rect.width, page.rect.height
        # 覆盖页脚区域（仅底部 26pt），再画正确的页码，避免域未更新出现「第 页（共 页）」
        rect = fitz.Rect(0, h - 26, w, h)
        page.draw_rect(rect, color=None, fill=(1, 1, 1), overlay=True)
        text = f'{label}第 {i + 1} 页（共 {n} 页）'
        page.insert_text((w / 2 - len(text) * 3.1, h - 9), text, fontsize=9, color=(0.1, 0.1, 0.1),
                         fontname='china-s')
    out_path = out_path or pdf_path
    tmp = pdf_path + ".stamped.pdf"
    doc.save(tmp)
    doc.close()
    if os.path.exists(out_path) and os.path.abspath(out_path) == os.path.abspath(pdf_path):
        os.replace(tmp, pdf_path)
        out_path = pdf_path
    else:
        os.replace(tmp, out_path)
    return out_path, n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--docx', required=True)
    ap.add_argument('--out-dir', default=None)
    ap.add_argument('--label', default='试卷')
    args = ap.parse_args()
    out_dir = args.out_dir or os.path.dirname(os.path.abspath(args.docx))
    pdf = convert(args.docx, out_dir)
    pdf, n = stamp_footer(pdf, args.label)
    # 校验：逐页文本含「第 X 页（共 N 页）」
    doc = fitz.open(pdf)
    ok = all(f'第 {i + 1} 页（共 {n} 页）' in doc[i].get_text() for i in range(n))
    print(f"[ok] {pdf} pages={n} page_numbers_visible={ok}")
    if not ok:
        raise SystemExit(2)


if __name__ == '__main__':
    main()
