# -*- coding: utf-8 -*-
"""measure_common.py —— PyMuPDF 文本坐标公共工具（只读 PDF，遵守 R1：只用坐标不用文本顺序）。

提供：
  - build_page(page): 按 block→line→span 组织，span 带 chars 级 bbox（rawdict）
  - first_nonspace_char(span): 返回 span 内第一个非空白字符的 bbox（PyMuPDF 会把
    CSS 间距/行内间距在文本层中表现为空格，span bbox 会被空格拉偏，因此取首个非空白字符）
"""
import fitz


def build_page(page):
    lines, spans = [], []
    raw = page.get_text('rawdict')
    for bi, b in enumerate(raw.get('blocks', [])):
        if b.get('type') != 0:
            continue
        for li, l in enumerate(b.get('lines', [])):
            ls = []
            for s in l.get('spans', []):
                chars = [(c['c'], list(map(float, c['bbox']))) for c in s.get('chars', []) if c['c']]
                text = ''.join(c[0] for c in chars)
                if not text.strip():
                    continue
                ls.append({'text': text, 'bbox': list(map(float, s['bbox'])),
                           'size': float(s.get('size') or 0), 'font': s.get('font'), 'chars': chars})
            if not ls:
                continue
            lines.append({'bi': bi, 'li': li, 'bbox': list(map(float, l['bbox'])),
                          'text': ''.join(x['text'] for x in ls), 'spans': ls,
                          'size': max(x['size'] for x in ls), 'dir': l.get('dir')})
            for s in ls:
                spans.append({'text': s['text'], 'bbox': s['bbox'], 'size': s['size'],
                              'font': s['font'], 'chars': s['chars'], 'bi': bi, 'li': li, 'dir': l.get('dir')})
    return lines, spans


def first_nonspace_char(span):
    for c, bbox in span.get('chars', []):
        if c.strip():
            return c, bbox
    return None, None


def line_of_span(span, lines):
    return next((l for l in lines if l['bi'] == span['bi'] and l['li'] == span['li']), None)
