#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""clear_proof_marks.py — 一键清除重建卷 docx 中的【待校对】标记。"""
import argparse

from docx import Document


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--docx', required=True)
    ap.add_argument('--out', default=None)
    args = ap.parse_args()
    doc = Document(args.docx)
    removed = 0
    for p in doc.paragraphs:
        for r in list(p.runs):
            if '【待校对】' in (r.text or ''):
                r.text = (r.text or '').replace('【待校对】', '')
                removed += 1
    out = args.out or args.docx
    doc.save(out)
    print(f'[ok] 清除【待校对】标记 {removed} 处 → {out}')


if __name__ == '__main__':
    main()
