# -*- coding: utf-8 -*-
"""
1:1 视觉级验证（PDF 转码不可避免，故以视觉一致性为准）
按原生图的像素尺寸在 PDF 内嵌图中匹配同源图，
并排展示 + 计算缩放后像素平均差异（0 最一致）。
"""
import os, glob, json
import pymupdf
from PIL import Image, ImageChops, ImageStat

PDF = '/tmp/lo_test/aa67880ee9000b25.pdf'
OUT = '/tmp/docx_figs/compare'
os.makedirs(OUT, exist_ok=True)
doc = pymupdf.open(PDF)

# 收集 PDF 内嵌图（xref -> 尺寸/页）
pdf_imgs = []
for pno in range(doc.page_count):
    for im in doc[pno].get_images(full=True):
        xref = im[0]
        try:
            d = doc.extract_image(xref)
            pdf_imgs.append({'xref': xref, 'page': pno + 1, 'w': d.get('width'), 'h': d.get('height'),
                             'ext': d.get('ext')})
        except Exception:
            pass


def label(img, text, color):
    from PIL import ImageDraw, ImageFont
    d = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 17)
    except Exception:
        font = ImageFont.load_default()
    d.rectangle([0, 0, d.textlength(text, font=font) + 14, 26], fill=color)
    d.text((7, 4), text, fill='white', font=font)
    return img


rows = []
for f in sorted(glob.glob('/tmp/docx_figs/q*.png')):
    name = os.path.basename(f)
    qn = int(name[1:4])
    a = Image.open(f).convert('RGB')
    # 找尺寸最接近的内嵌图（允许 ±3px 误差，取面积差最小）
    best, best_diff = None, 1e18
    for pi in pdf_imgs:
        if not pi['w'] or not pi['h']:
            continue
        dw, dh = abs(pi['w'] - a.width), abs(pi['h'] - a.height)
        diff = dw + dh
        if diff < best_diff:
            best, best_diff = pi, diff
    if not best or best_diff > 6:
        continue
    d = doc.extract_image(best['xref'])
    pp = os.path.join(OUT, f'pdfsrc_q{qn}.{d.get("ext", "png")}')
    open(pp, 'wb').write(d['image'])
    b = Image.open(pp).convert('RGB').resize(a.size, Image.LANCZOS)
    # 平均像素差
    diffimg = ImageChops.difference(a, b)
    stat = ImageStat.Stat(diffimg)
    mean_diff = sum(stat.mean) / 3

    A = label(a.copy().resize((int(a.width * 340 / a.height), 340), Image.LANCZOS),
              f'NATIVE media q{qn}', (34, 108, 46))
    B = label(b.resize((int(b.width * 340 / b.height), 340), Image.LANCZOS),
              f'PDF xref#{best["xref"]} p{best["page"]}', (43, 87, 151))
    canvas = Image.new('RGB', (A.width + B.width + 26, 350), 'white')
    canvas.paste(A, (0, 5))
    canvas.paste(B, (A.width + 26, 5))
    out = os.path.join(OUT, f'proof_q{qn:03d}.png')
    canvas.save(out)
    rows.append({'qnum': qn, 'native': f'{a.width}x{a.height}', 'pdf': f'{best["w"]}x{best["h"]}',
                 'mean_pixel_diff': round(mean_diff, 2), 'file': out})
    print(json.dumps(rows[-1], ensure_ascii=False))

print(json.dumps({'total': len(rows), 'proofs': [r['file'] for r in rows]}, ensure_ascii=False))
