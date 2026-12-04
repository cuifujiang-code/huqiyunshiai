# -*- coding: utf-8 -*-
"""
CV 图题工具底层（Agent Tool 用）
stdin:  JSON {command: 'vertices'|'clean_overlay', subject_image, crop?, auxiliary_lines?, vertex_binding?}
stdout: JSON {ok, ...}
依赖: opencv-python-headless, numpy, pillow
"""
import sys, json, base64, math
import numpy as np
import cv2
from PIL import Image, ImageDraw, ImageFont


def _decode_image(src):
    if not src:
        raise ValueError('subject_image 为空')
    s = str(src)
    if s.startswith('data:'):
        s = s.split(',', 1)[-1]
    try:
        raw = base64.b64decode(s, validate=False)
        arr = np.frombuffer(raw, np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is not None:
            return img
    except Exception:
        pass
    try:
        img = cv2.imread(s, cv2.IMREAD_COLOR)
        if img is not None:
            return img
    except Exception:
        pass
    raise ValueError('无法解码 subject_image（需 data URL / base64 / 本地路径）')


def _apply_crop(img, crop):
    if not crop or len(crop) != 4:
        return img
    x0, y0, x1, y1 = [int(v) for v in crop]
    return img[y0:y1, x0:x1]


def _b64_from_bgr(img):
    ok, buf = cv2.imencode('.png', img)
    if not ok:
        raise RuntimeError('PNG 编码失败')
    return base64.b64encode(buf.tobytes()).decode('ascii')


def _preprocess_for_lines(bgr):
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    bw = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                               cv2.THRESH_BINARY_INV, 31, 11)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    opened = cv2.morphologyEx(bw, cv2.MORPH_OPEN, kernel, iterations=1)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(opened, 8)
    cleaned = np.zeros_like(opened)
    for i in range(1, n):
        area = int(stats[i, cv2.CC_STAT_AREA])
        w = int(stats[i, cv2.CC_STAT_WIDTH])
        h = int(stats[i, cv2.CC_STAT_HEIGHT])
        if area >= 18 and max(w, h) >= 22:
            cleaned[labels == i] = 255
    return cleaned


def _hough_segments(cleaned):
    lines = cv2.HoughLinesP(cleaned, rho=1, theta=np.pi / 1800, threshold=18,
                            minLineLength=28, maxLineGap=9)
    arr = np.asarray(lines).reshape(-1, 4) if lines is not None else np.zeros((0, 4))
    segs = []
    for l in arr:
        x1, y1, x2, y2 = map(float, l)
        L = math.hypot(x2 - x1, y2 - y1)
        if L >= 28:
            segs.append((x1, y1, x2, y2, L))
    return segs


def _intersect_segs(s1, s2, tol=0.10, ext=9.0):
    x1, y1, x2, y2, L1 = s1
    dx, dy = (x2 - x1) / L1, (y2 - y1) / L1
    a = (x1 - ext * dx, y1 - ext * dy, x2 + ext * dx, y2 + ext * dy)
    x3, y3, x4, y4, L2 = s2
    dx2, dy2 = (x4 - x3) / L2, (y4 - y3) / L2
    b = (x3 - ext * dx2, y3 - ext * dy2, x4 + ext * dx2, y4 + ext * dy2)
    den = (a[2] - a[0]) * (b[3] - b[1]) - (a[3] - a[1]) * (b[2] - b[0])
    if abs(den) < 1e-9:
        return None
    t = ((b[0] - a[0]) * (b[3] - b[1]) - (b[1] - a[1]) * (b[2] - b[0])) / den
    u = ((b[0] - a[0]) * (a[3] - a[1]) - (b[1] - a[1]) * (a[2] - a[0])) / den
    if not (-tol <= t <= 1 + tol and -tol <= u <= 1 + tol):
        return None
    return (a[0] + t * (a[2] - a[0]), a[1] + t * (a[3] - a[1]))


def _cluster(pts, tol=6):
    clusters = []
    for p in pts:
        for cl in clusters:
            if math.hypot(p[0] - cl['cx'], p[1] - cl['cy']) <= tol:
                cl['members'].append(p)
                arr = np.array(cl['members'])
                cl['cx'], cl['cy'] = float(arr[:, 0].mean()), float(arr[:, 1].mean())
                break
        else:
            clusters.append({'cx': p[0], 'cy': p[1], 'members': [p]})
    return clusters


def find_vertices(bgr):
    H, W = bgr.shape[:2]
    segs = _hough_segments(_preprocess_for_lines(bgr))
    raw = []
    pairs = []
    for i in range(len(segs)):
        for j in range(i + 1, len(segs)):
            p = _intersect_segs(segs[i], segs[j])
            if p and -2 <= p[0] <= W + 2 and -2 <= p[1] <= H + 20:
                raw.append(p); pairs.append((i, j, p))
    clusters = _cluster(raw, tol=6)
    result = []
    for cl in clusters:
        cx, cy = cl['cx'], cl['cy']
        sup = set()
        for i, j, p in pairs:
            if math.hypot(p[0] - cx, p[1] - cy) <= 6:
                sup.add(i); sup.add(j)
        result.append({'x': round(cx, 2), 'y': round(cy, 2), 'support': len(sup),
                       'members': len(cl['members'])})
    verts = [r for r in result if r['support'] >= 2]
    verts.sort(key=lambda r: (-r['support'], r['y'], r['x']))
    return verts[:6], {'segments': len(segs), 'raw_intersections': len(raw),
                       'clusters': len(clusters)}


def clean_original(bgr, C=7, block=31, min_area=5, thicken=1):
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    ink = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                cv2.THRESH_BINARY_INV, block, C)
    n, labels, stats, _ = cv2.connectedComponentsWithStats((ink > 0).astype(np.uint8), 8)
    removed = 0
    for i in range(1, n):
        area = int(stats[i, cv2.CC_STAT_AREA])
        w = int(stats[i, cv2.CC_STAT_WIDTH]); h = int(stats[i, cv2.CC_STAT_HEIGHT])
        if area < min_area or (w <= 2 and h <= 2):
            ink[labels == i] = 0; removed += 1
    if thicken:
        k = cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2))
        ink = cv2.dilate(ink, k, iterations=1)
    clean = cv2.cvtColor(255 - ink, cv2.COLOR_GRAY2BGR)
    return clean, {'noise_removed': removed, 'components': n - 1}


def _font(size):
    for p in (r'C:\Windows\Fonts\arial.ttf', r'C:\Windows\Fonts\simhei.ttf'):
        try:
            return ImageFont.truetype(p, size)
        except Exception:
            pass
    return ImageFont.load_default()


def _dashed(draw, p1, p2, dash=8, gap=5, width=2, fill=(230, 28, 28)):
    dx, dy = p2[0] - p1[0], p2[1] - p1[1]
    L = math.hypot(dx, dy)
    if L < 1:
        return
    ux, uy = dx / L, dy / L
    t = 0.0
    while t < L:
        e = min(t + dash, L)
        draw.line([(p1[0] + ux * t, p1[1] + uy * t), (p1[0] + ux * e, p1[1] + uy * e)],
                  fill=fill, width=width)
        t = e + gap


def numbered_image(bgr, vertices):
    rgb = Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB))
    d = ImageDraw.Draw(rgb)
    f = _font(15)
    for i, v in enumerate(vertices):
        x, y = int(v['x']), int(v['y'])
        d.ellipse([x - 10, y - 10, x + 10, y + 10], fill=(220, 30, 30))
        d.text((x - 4, y - 9), str(i), font=f, fill=(255, 255, 255))
    return cv2.cvtColor(np.array(rgb), cv2.COLOR_RGB2BGR)


def overlay_auxiliary(clean_bgr, vertices, binding, lines):
    rgb = Image.fromarray(cv2.cvtColor(clean_bgr, cv2.COLOR_BGR2RGB))
    draw = ImageDraw.Draw(rgb)
    pts = {}
    for name, idx in (binding or {}).items():
        if 0 <= int(idx) < len(vertices):
            pts[name] = (vertices[int(idx)]['x'], vertices[int(idx)]['y'])
    f = _font(15)
    drawn = []
    for spec in lines or []:
        a, b = spec.get('from'), spec.get('to')
        if a not in pts or b not in pts:
            continue
        color = tuple(spec.get('color') or (230, 28, 28))
        _dashed(draw, pts[a], pts[b], fill=color)
        for name in (a, b):
            x, y = map(int, pts[name])
            draw.ellipse([x - 4, y - 4, x + 4, y + 4], outline=color, width=2)
            tx, ty = x + 6, y - 17
            for dx, dy in [(-1, 0), (1, 0), (0, -1), (0, 1)]:
                draw.text((tx + dx, ty + dy), name, font=f, fill=(255, 255, 255))
            draw.text((tx, ty), name, font=f, fill=color)
        drawn.append([a, b])
    out = cv2.cvtColor(np.array(rgb), cv2.COLOR_RGB2BGR)
    return out, drawn


def main():
    try:
        req = json.loads(sys.stdin.read())
        cmd = req.get('command')
        img = _apply_crop(_decode_image(req.get('subject_image')), req.get('crop'))
        verts, diag = find_vertices(img)
        if cmd == 'vertices':
            print(json.dumps({'ok': True, 'vertices': verts, 'diagnostics': diag,
                              'numbered_image_base64': _b64_from_bgr(numbered_image(img, verts)),
                              'width': img.shape[1], 'height': img.shape[0]}, ensure_ascii=False))
            return
        if cmd == 'clean_overlay':
            clean, clean_diag = clean_original(img)
            overlay, drawn = overlay_auxiliary(clean, verts, req.get('vertex_binding'),
                                               req.get('auxiliary_lines') or [])
            print(json.dumps({'ok': True, 'vertices': verts, 'diagnostics': {**diag, **clean_diag},
                              'cleaned_image_base64': _b64_from_bgr(clean),
                              'overlay_image_base64': _b64_from_bgr(overlay),
                              'drawn_lines': drawn,
                              'width': img.shape[1], 'height': img.shape[0]}, ensure_ascii=False))
            return
        raise ValueError(f'未知 command: {cmd}')
    except Exception as e:
        print(json.dumps({'ok': False, 'error': str(e)}, ensure_ascii=False))
        sys.exit(2)


if __name__ == '__main__':
    main()
