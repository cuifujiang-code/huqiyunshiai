#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""裁掉画布空白：GGB 宿主 canvas 是竖长方形，宽图导出后会留大片白边。
   usage: python3 trim_figure.py --in a.png --out b.png [--pad 18]"""
import argparse
import numpy as np
from PIL import Image

ap = argparse.ArgumentParser()
ap.add_argument('--in', dest='src', required=True)
ap.add_argument('--out', dest='dst', required=True)
ap.add_argument('--pad', type=int, default=18)
a = ap.parse_args()

im = Image.open(a.src)
if im.mode in ('RGBA', 'LA', 'P'):
    bg = Image.new('RGB', im.size, (255, 255, 255))
    im = im.convert('RGBA')
    bg.paste(im, mask=im.split()[-1])
    im = bg
g = np.asarray(im.convert('L'), dtype=np.float32)
mask = (255.0 - g) > 30
if mask.sum() < 20:
    im.save(a.dst)
    raise SystemExit(0)
ys, xs = np.where(mask)
y0, y1, x0, x1 = int(ys.min()), int(ys.max()), int(xs.min()), int(xs.max())
W, H = im.size
y0 = max(0, y0 - a.pad); x0 = max(0, x0 - a.pad)
y1 = min(H - 1, y1 + a.pad); x1 = min(W - 1, x1 + a.pad)
im.crop((x0, y0, x1 + 1, y1 + 1)).save(a.dst)
print(f'{im.size} -> {(x1 - x0 + 1, y1 - y0 + 1)}')
