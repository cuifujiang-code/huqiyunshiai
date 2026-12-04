# -*- coding: utf-8 -*-
"""make_compare_img.py —— v1 vs v2 局部渲染并排对比图（只读 PNG，仅用于人工目检）。

用法：python make_compare_img.py <v1_p1.png> <v2_p1.png> <out.png>
裁剪同一区域（150dpi 下 A4 = 1240x1754；取 y 0~760px 覆盖密封线/标题/大题标题/题号/图注/脚注），
上下堆叠并加 v1/v2 标签。
"""
import sys

from PIL import Image, ImageDraw, ImageFont

v1_path, v2_path, out = sys.argv[1], sys.argv[2], sys.argv[3]
CROP = (0, 40, 1240, 780)  # 150dpi: 0~约 375pt 高度，覆盖顶部版式与图形注记


def load(path):
    im = Image.open(path).convert('RGB')
    # 统一到 150dpi 尺寸（1240x1754），其他 dpi 缩放
    if im.size != (1240, 1754):
        im = im.resize((1240, 1754), Image.LANCZOS)
    return im.crop(CROP)


a, b = load(v1_path), load(v2_path)
W, H = a.size
font = ImageFont.truetype(r'C:\Windows\Fonts\simsun.ttc', 26)
pad = 34
canvas = Image.new('RGB', (W, H * 2 + pad * 2 + 6), 'white')
canvas.paste(a, (0, pad))
canvas.paste(b, (0, pad + H + pad + 6))
d = ImageDraw.Draw(canvas)
d.text((12, 4), 'v1（改动前）', font=font, fill=(180, 30, 30))
d.text((12, pad + H + 10), 'v2（改动后）', font=font, fill=(15, 110, 70))
canvas.save(out)
print('saved', out, canvas.size)
