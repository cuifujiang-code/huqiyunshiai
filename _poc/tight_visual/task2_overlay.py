# -*- coding: utf-8 -*-
"""
【任务二 · 2D 坐标叠加引擎】数形结合核心
在任务一产出的「无损清洗原图」上，用 CV 精确顶点坐标叠加：
  ① AI 解析要求作辅助线（如连接 A1-C）-> 红色虚线 + 端点字母标注
  ② AI 解析要求建系 -> 原点处 RGB 三坐标轴
底图 zero-transform：只有叠加层是新绘制的，原图拓扑/比例完全不动。
"""
import json
from PIL import Image, ImageDraw, ImageFont

OUT = r'E:\华祺云师AI\_poc\tight_visual\out'
SCALE = 2          # 输出放大 2 倍（等比），便于印刷与屏幕阅读
RED = (230, 28, 28)


def font(size, chinese=False):
    paths = ([r'C:\Windows\Fonts\simhei.ttf'] if chinese else []) + [
        r'C:\Windows\Fonts\arial.ttf', r'C:\Windows\Fonts\arialuni.ttf']
    for p in paths:
        try:
            return ImageFont.truetype(p, size)
        except Exception:
            pass
    return ImageFont.load_default()


def load_points():
    verts = json.load(open(f'{OUT}/step4_cv_vertices.json', encoding='utf-8'))['vertices']
    bind = json.load(open(f'{OUT}/task2_ai_binding.json', encoding='utf-8'))['binding']
    pts = {}
    for name, idx in bind.items():
        v = verts[idx]
        pts[name] = (v['x'] * SCALE, v['y'] * SCALE)   # crop 坐标 -> 输出像素
    # AI 绑定 note: E 在 AC 上、F 在 A1B1 上；按中点自动推导（无需人工点选）
    pts['E'] = ((pts['A'][0] + pts['C'][0]) / 2, (pts['A'][1] + pts['C'][1]) / 2)
    pts['F'] = ((pts['A1'][0] + pts['B1'][0]) / 2, (pts['A1'][1] + pts['B1'][1]) / 2)
    return pts


def dashed_line(draw, p1, p2, dash=9, gap=6, width=3, fill=RED):
    import math
    dx, dy = p2[0] - p1[0], p2[1] - p1[1]
    L = math.hypot(dx, dy)
    if L < 1e-6:
        return
    ux, uy = dx / L, dy / L
    t = 0.0
    while t < L:
        e = min(t + dash, L)
        draw.line([(p1[0] + ux * t, p1[1] + uy * t),
                   (p1[0] + ux * e, p1[1] + uy * e)], fill=fill, width=width)
        t = e + gap


def label_point(draw, p, name, offset=(8, -18)):
    """端点：红圈 + 带白描边的红色字母，避免与黑色原图字母混淆"""
    x, y = int(p[0]), int(p[1])
    draw.ellipse([x - 5, y - 5, x + 5, y + 5], outline=RED, width=3)
    tx, ty = x + offset[0], y + offset[1]
    f = font(19)
    for dx, dy in [(-1, 0), (1, 0), (0, -1), (0, 1)]:
        draw.text((tx + dx, ty + dy), name, font=f, fill=(255, 255, 255))
    draw.text((tx, ty), name, font=f, fill=RED)


def draw_auxiliary(img, pts, specs):
    draw = ImageDraw.Draw(img)
    for spec in specs:
        a, b = spec['from'], spec['to']
        dashed_line(draw, pts[a], pts[b], dash=spec.get('dash', 9),
                    gap=spec.get('gap', 6), width=spec.get('width', 3),
                    fill=tuple(spec.get('color', RED)))
        label_point(draw, pts[a], a, spec.get('off_a', (8, -20)))
        label_point(draw, pts[b], b, spec.get('off_b', (8, -20)))
    return img


def arrow(draw, origin, toward, length, color, width=4):
    import math
    dx, dy = toward[0] - origin[0], toward[1] - origin[1]
    L = math.hypot(dx, dy)
    ux, uy = dx / L, dy / L
    tip = (origin[0] + ux * length, origin[1] + uy * length)
    draw.line([origin, tip], fill=color, width=width)
    # 箭头三角
    px, py = -uy, ux
    h, w = 11, 5
    back = (tip[0] - ux * h, tip[1] - uy * h)
    tri = [tip, (back[0] + px * w, back[1] + py * w),
           (back[0] - px * w, back[1] - py * w)]
    draw.polygon(tri, fill=color)
    return tip


def draw_axes(img, pts, spec):
    """在当前 2D 投影上，以 origin 为原点，沿三条棱方向画 RGB 坐标轴"""
    draw = ImageDraw.Draw(img)
    o = spec['origin']
    colors = {'x': (220, 30, 30), 'y': (20, 155, 60), 'z': (30, 80, 235)}
    f = font(20)
    for axis in ('x', 'y', 'z'):
        to = spec[f'axis_{axis}_toward']
        tip = arrow(draw, pts[o], pts[to], spec.get('length', 82) * SCALE,
                    colors[axis], width=4)
        draw.text((tip[0] + 5, tip[1] - 10), axis, font=f, fill=colors[axis])
    x, y = map(int, pts[o])
    draw.ellipse([x - 5, y - 5, x + 5, y + 5], fill=(0, 0, 0))
    draw.text((x - 16, y + 8), 'O', font=f, fill=(0, 0, 0))
    return img


def caption_sheet(img, title, outpath):
    """模拟讲义排版：解析步骤文字在上，配图紧随其下"""
    pad, top = 16, 56
    canvas = Image.new('RGB', (img.width + pad * 2, img.height + top + pad), 'white')
    d = ImageDraw.Draw(canvas)
    d.text((pad, 16), title, font=font(24, chinese=True), fill=(20, 20, 20))
    canvas.paste(img, (pad, top))
    canvas.save(outpath)
    return canvas


if __name__ == '__main__':
    pts = load_points()
    print('[points]', {k: tuple(round(v, 1) for v in p) for k, p in pts.items()})

    base = Image.open(f'{OUT}/task1_clean_final.png').convert('RGB')
    base = base.resize((base.width * SCALE, base.height * SCALE), Image.LANCZOS)

    # —— AI 解析产生的结构化作图需求（数据契约，非硬编码几何） ——
    ai_parse = {
        'auxiliary_lines': [
            {'from': 'A1', 'to': 'C', 'style': 'dashed', 'color': RED,
             'off_a': (10, -22), 'off_b': (10, -22)}
        ],
        'coordinate_system': {
            'origin': 'A', 'axis_x_toward': 'B', 'axis_y_toward': 'C',
            'axis_z_toward': 'A1', 'length': 44
        }
    }
    json.dump(ai_parse, open(f'{OUT}/task2_ai_parse_draw_requests.json', 'w',
                             encoding='utf-8'), ensure_ascii=False, indent=2)

    # 1) 红虚线辅助线 A1-C
    aux = draw_auxiliary(base.copy(), pts, ai_parse['auxiliary_lines'])
    aux.save(f'{OUT}/task2_aux_A1C.png')

    # 2) 解析步骤配图（文字 + 图）—— 用户点名的 A1-C 示例
    caption_sheet(aux, '解析步骤②：连接 A₁C，构造辅助线（红色虚线）',
                  f'{OUT}/task2_step02_aux.png')

    # 3) 真正新增的辅助线 A1-E（原图没有这条线，更能验证通用性）
    new_aux_spec = [{'from': 'A1', 'to': 'E', 'style': 'dashed', 'color': RED,
                     'off_a': (10, -22), 'off_b': (-38, 8)}]
    aux_new = draw_auxiliary(base.copy(), pts, new_aux_spec)
    aux_new.save(f'{OUT}/task2_aux_A1E.png')
    caption_sheet(aux_new, '解析步骤③：连接 A₁E（E 为 AC 中点），构成三角形 A₁EC',
                  f'{OUT}/task2_step03_aux.png')

    # 4) 建系三轴演示
    axes = draw_axes(base.copy(), pts, ai_parse['coordinate_system'])
    axes.save(f'{OUT}/task2_axes_RGB.png')

    # 5) 汇总四联图：底图 / A1-C / A1-E / RGB 建系
    panels = [base, aux, aux_new, axes]
    titles = ['CLEANED ORIGINAL (zero geometry change)',
              'RED DASHED AUXILIARY A1-C', 'NEW AUXILIARY A1-E (E=mid AC)',
              'RGB COORDINATE AXES AT A']
    cw, ch = panels[0].width + 20, panels[0].height + 50
    sheet = Image.new('RGB', (cw * 4, ch), 'white')
    d = ImageDraw.Draw(sheet)
    for i, (p, t) in enumerate(zip(panels, titles)):
        x = i * cw + 10
        sheet.paste(p, (x, 38))
        d.text((x, 10), t, font=font(17), fill='black')
    sheet.save(f'{OUT}/task2_triptych.png')
    print('[saved] task2_aux_A1C.png / task2_aux_A1E.png / task2_step02_aux.png / '
          'task2_step03_aux.png / task2_axes_RGB.png / task2_triptych.png')
