# -*- coding: utf-8 -*-
"""1:1 对比（按题号精确定位）：原生 media 图 vs 原卷该题图片区域的渲染。"""
import sys, os, glob, json
sys.path.insert(0, '/var/teacher-api/scripts')
import pymupdf
from PIL import Image, ImageDraw, ImageFont
from layout_bind import page_text_blocks, reading_order, group_questions, bind_images, is_formula_image

PDF = '/tmp/lo_test/aa67880ee9000b25.pdf'
OUT = '/tmp/docx_figs/compare'
os.makedirs(OUT, exist_ok=True)


def label(img, text, color):
    d = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', 18)
    except Exception:
        font = ImageFont.load_default()
    d.rectangle([0, 0, d.textlength(text, font=font) + 16, 28], fill=color)
    d.text((8, 5), text, fill='white', font=font)
    return img


doc = pymupdf.open(PDF)
# 建立 qnum -> (page, img bbox) 映射
qmap = {}
for pno in range(doc.page_count):
    page = doc[pno]
    blocks = page_text_blocks(page)
    if not blocks:
        continue
    ordered = reading_order(blocks, page.rect.width)
    groups = group_questions(ordered)
    imgs = []
    for info in page.get_image_info(xrefs=True):
        if is_formula_image(info['bbox'], info.get('width', 0), info.get('height', 0)):
            continue
        imgs.append({'bbox': list(info['bbox']), 'w': info.get('width'), 'h': info.get('height')})
    bind_images(groups, imgs)
    for g in groups:
        if g['images']:
            qmap.setdefault(g['qnum'], (pno, g['images'][0]['bbox']))

print('mapped questions:', sorted(qmap.keys()))

made = []
for f in sorted(glob.glob('/tmp/docx_figs/q*.png')):
    qn = int(os.path.basename(f)[1:4])
    if qn not in qmap:
        print('skip (no pdf bbox)', qn)
        continue
    pno, bb = qmap[qn]
    page = doc[pno]
    pix = page.get_pixmap(clip=pymupdf.Rect(bb), dpi=220)
    render_path = os.path.join(OUT, f'render_q{qn}.png')
    pix.save(render_path)

    a = Image.open(f).convert('RGB')
    b = Image.open(render_path).convert('RGB')
    H = 380
    a = a.resize((max(1, int(a.width * H / a.height)), H), Image.LANCZOS)
    b = b.resize((max(1, int(b.width * H / b.height)), H), Image.LANCZOS)
    a = label(a, f'NATIVE  q{qn}', (34, 108, 46))
    b = label(b, f'ORIGINAL PDF  q{qn}', (43, 87, 151))
    gap = 26
    canvas = Image.new('RGB', (a.width + b.width + gap, H + 10), 'white')
    canvas.paste(a, (0, 5))
    canvas.paste(b, (a.width + gap, 5))
    out = os.path.join(OUT, f'cmp2_q{qn:03d}.png')
    canvas.save(out)
    made.append({'qnum': qn, 'page': pno + 1, 'file': out})
    print('made', out)

print(json.dumps({'comparisons': made}, ensure_ascii=False, indent=1))
