# -*- coding: utf-8 -*-
"""生成桌面快捷方式用的 App.ico（深蓝渐变底 + 白色 π + 橙色运行指示点）"""
import os
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'App.ico')
S = 256

# ── 渐变底 ──
img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
grad = Image.new('RGBA', (S, S))
top = (17, 24, 43)       # #111827 深空蓝
bot = (30, 58, 138)      # #1E3A8A 品牌深蓝
d = ImageDraw.Draw(grad)
for y in range(S):
    t = y / (S - 1)
    d.line(
        [(0, y), (S, y)],
        fill=(
            int(top[0] + (bot[0] - top[0]) * t),
            int(top[1] + (bot[1] - top[1]) * t),
            int(top[2] + (bot[2] - top[2]) * t),
            255,
        ),
    )

# ── 圆角遮罩 ──
mask = Image.new('L', (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=52, fill=255)
img.paste(grad, (0, 0), mask)

d = ImageDraw.Draw(img)

# ── 中心 π ──
pi_font = None
for path in (r'C:\Windows\Fonts\cambria.ttc', r'C:\Windows\Fonts\seguisym.ttf'):
    if os.path.exists(path):
        try:
            pi_font = ImageFont.truetype(path, 148)
            break
        except Exception:
            continue
if pi_font is None:
    pi_font = ImageFont.load_default()

txt = 'π'
bbox = d.textbbox((0, 0), txt, font=pi_font)
tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
tx = (S - tw) / 2 - bbox[0]
ty = (S - th) / 2 - bbox[1] - 10

# 阴影
d.text((tx + 3, ty + 4), txt, font=pi_font, fill=(0, 0, 0, 90))
d.text((tx, ty), txt, font=pi_font, fill=(255, 255, 255, 255))

# ── 右下角「运行中」指示点 ──
cx, cy, r = S - 52, S - 52, 22
d.ellipse([cx - r - 3, cy - r - 3, cx + r + 3, cy + r + 3], fill=(15, 23, 42, 220))
d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=(245, 158, 11, 255))

# ── 底部一道高光弧（增加质感）──
d.arc([-40, S - 96, S + 40, S + 56], start=200, end=340,
      fill=(147, 197, 253, 70), width=5)

img.save(OUT, sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)])
print('OK', OUT, os.path.getsize(OUT), 'bytes')
