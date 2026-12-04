# -*- coding: utf-8 -*-
"""dump_spans.py — dump all span bbox for a PDF page (diagnostics only; no layout conclusion)."""
import json
import sys

import fitz

pdf = sys.argv[1]
out = sys.argv[2]
pageno = int(sys.argv[3]) if len(sys.argv) > 3 else 0
doc = fitz.open(pdf)
page = doc[pageno]
spans = []
for b in page.get_text('dict')['blocks']:
    if b.get('type') != 0:
        continue
    for l in b.get('lines', []):
        for s in l.get('spans', []):
            spans.append({'text': s['text'], 'bbox': [round(v, 2) for v in s['bbox']],
                          'size': round(s.get('size', 0), 2), 'font': s.get('font'), 'dir': l.get('dir')})
imgs = []
for img in page.get_images(full=True):
    for r in page.get_image_rects(img[0]):
        imgs.append({'xref': img[0], 'bbox': [round(r.x0, 2), round(r.y0, 2), round(r.x1, 2), round(r.y1, 2)]})
with open(out, 'w', encoding='utf-8') as f:
    json.dump({'pdf': pdf, 'page': [page.rect.width, page.rect.height], 'spans': spans, 'images': imgs}, f, ensure_ascii=False, indent=1)
print('wrote', out, 'spans', len(spans), 'images', len(imgs))
