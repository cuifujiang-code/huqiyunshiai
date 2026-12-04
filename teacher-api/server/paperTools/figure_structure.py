# -*- coding: utf-8 -*-
"""
figure_structure.py —— 几何图形「结构提纯」引擎
=============================================
问题：手机拍的试卷，学生手写（草稿/辅助线/标注）与印刷图形灰度接近，
      纯阈值清洗必然残留手写，或者把线洗断。二者不可兼得。

思路（确定性、零 AI 幻觉）：
  图形 = 一组长直线构成的结构 + 顶点旁的字母标签。
  手写 = 短碎笔画 / 曲线 / 悬挂的孤立辅助线。
  因此：先用 Hough 从原图提取长直线骨架 → 剔除悬挂边（度=1）→
        构建「骨架掩膜 + 顶点邻域」→ 只保留落在这个掩膜里的原始墨迹。

关键：**线条位置完全来自原图像素**（Hough 在原始二值图上跑），
      不是模型想象的坐标 → 满足「1:1 精准复刻」；同时手写碎块被剔除。

stdin : JSON {image, mode:'standard'|'loose'|'tight', scale, debug}
stdout: JSON {ok, image, width, height, stats:{segments, vertices, kept_ratio, ...}}
"""
import sys
import json
import base64
import math
import numpy as np
import cv2


def _decode(src):
    if not src:
        raise ValueError('image 为空')
    s = str(src)
    if s.startswith('data:'):
        s = s.split(',', 1)[-1]
    try:
        raw = base64.b64decode(s, validate=False)
        img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
        if img is not None:
            return img
    except Exception:
        pass
    img = cv2.imread(s, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError('无法解码 image')
    return img


def _encode(bgr):
    ok, buf = cv2.imencode('.png', bgr, [cv2.IMWRITE_PNG_COMPRESSION, 7])
    if not ok:
        raise RuntimeError('PNG 编码失败')
    return 'data:image/png;base64,' + base64.b64encode(buf.tobytes()).decode('ascii')


def _binarize(bgr):
    """去彩色笔 + 光照归一化 + 自适应二值化（保留全部墨迹，含手写）"""
    b, g, r = [c.astype(np.int16) for c in cv2.split(bgr)]
    colored = (((b - r > 20) & (b > 55)) | ((r - g > 24) & (r - b > 24) & (r > 85))
               | ((g - r > 20) & (g > 55))).astype(np.uint8) * 255
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    colored |= (((cv2.split(hsv)[1].astype(np.int16) > 88)).astype(np.uint8) * 255)
    colored = cv2.dilate(colored, np.ones((3, 3), np.uint8), 1)
    rep = cv2.inpaint(bgr, colored, 3, cv2.INPAINT_TELEA)

    gray = cv2.cvtColor(rep, cv2.COLOR_BGR2GRAY)
    h, w = gray.shape[:2]
    k = max(15, (min(h, w) // 8) | 1)
    bg = cv2.morphologyEx(gray, cv2.MORPH_CLOSE,
                          cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    bg = cv2.GaussianBlur(bg, (0, 0), max(1.0, k / 5.0))
    norm = np.clip(gray.astype(np.float32) / np.maximum(bg, 1) * 255, 0, 255).astype(np.uint8)

    block = min(51, max(15, int(min(h, w) * 0.09) | 1))
    ink = cv2.adaptiveThreshold(norm, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                cv2.THRESH_BINARY_INV, block, 11)
    return ink, norm, colored


def _seg_angle(x1, y1, x2, y2):
    a = math.degrees(math.atan2(y2 - y1, x2 - x1)) % 180.0
    return a


def _merge_segments(segs, ang_tol=4.0, dist_tol=6.0):
    """共线线段合并：按角度分桶 + 法向距离聚类，避免同一条棱被切成多段。"""
    out = []
    used = [False] * len(segs)
    for i, s in enumerate(segs):
        if used[i]:
            continue
        group = [s]
        used[i] = True
        ai = _seg_angle(*s)
        for j in range(i + 1, len(segs)):
            if used[j]:
                continue
            aj = _seg_angle(*segs[j])
            da = min(abs(ai - aj), 180 - abs(ai - aj))
            if da > ang_tol:
                continue
            # 法向距离：取 s 中点，算到 segs[j] 所在直线的垂距
            mx, my = (s[0] + s[2]) / 2.0, (s[1] + s[3]) / 2.0
            x1, y1, x2, y2 = segs[j]
            L = math.hypot(x2 - x1, y2 - y1) or 1.0
            d = abs((x2 - x1) * (y1 - my) - (x1 - mx) * (y2 - y1)) / L
            if d <= dist_tol:
                group.append(segs[j])
                used[j] = True
        pts = []
        for g in group:
            pts.append((g[0], g[1]))
            pts.append((g[2], g[3]))
        # 取最远两点作为合并后的端点
        best = (0, None, None)
        for a in range(len(pts)):
            for b2 in range(a + 1, len(pts)):
                dd = math.hypot(pts[a][0] - pts[b2][0], pts[a][1] - pts[b2][1])
                if dd > best[0]:
                    best = (dd, pts[a], pts[b2])
        if best[1] is not None:
            out.append((best[1][0], best[1][1], best[2][0], best[2][1]))
    return out


def _intersect(s1, s2, ext=6.0):
    x1, y1, x2, y2 = s1
    x3, y3, x4, y4 = s2
    d = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
    if abs(d) < 1e-6:
        return None
    px = ((x1 * y2 - y1 * x2) * (x3 - x4) - (x1 - x2) * (x3 * y4 - y3 * x4)) / d
    py = ((x1 * y2 - y1 * x2) * (y3 - y4) - (y1 - y2) * (x3 * y4 - y3 * x4)) / d

    def on_seg(a, b, c, d_, p):
        return (min(a, c) - ext <= p[0] <= max(a, c) + ext
                and min(b, d_) - ext <= p[1] <= max(b, d_) + ext)
    if on_seg(x1, y1, x2, y2, (px, py)) and on_seg(x3, y3, x4, y4, (px, py)):
        return (px, py)
    return None


def _cluster_points(pts, tol):
    centers = []
    for p in pts:
        hit = None
        for i, c in enumerate(centers):
            if math.hypot(p[0] - c[0], p[1] - c[1]) <= tol:
                hit = i
                break
        if hit is None:
            centers.append([p[0], p[1], 1])
        else:
            c = centers[hit]
            n = c[2]
            c[0] = (c[0] * n + p[0]) / (n + 1)
            c[1] = (c[1] * n + p[1]) / (n + 1)
            c[2] = n + 1
    return [(c[0], c[1]) for c in centers]


def build_structure(ink, loose=False):
    """返回 (骨架掩膜, stats)"""
    h, w = ink.shape[:2]
    min_len = int(min(h, w) * (0.14 if loose else 0.18))
    raw = cv2.HoughLinesP(ink, 1, np.pi / 360, threshold=22,
                          minLineLength=min_len, maxLineGap=10)
    if raw is None:
        return None, {'segments': 0, 'reason': 'no-line'}
    segs = [tuple(int(v) for v in l[0]) for l in raw]
    segs = _merge_segments(segs)

    # 顶点：两两求交 + 线段端点
    pts = []
    for i in range(len(segs)):
        for j in range(i + 1, len(segs)):
            p = _intersect(segs[i], segs[j])
            if p:
                pts.append(p)
    for s in segs:
        pts.append((s[0], s[1]))
        pts.append((s[2], s[3]))
    verts = _cluster_points(pts, tol=max(6.0, min(h, w) * 0.05))

    # 端点吸附到最近顶点
    def snap(p):
        best, bd = p, 1e9
        for v in verts:
            d = math.hypot(p[0] - v[0], p[1] - v[1])
            if d < bd:
                bd, best = d, v
        return best

    edges = []
    for s in segs:
        a, b = snap((s[0], s[1])), snap((s[2], s[3]))
        if math.hypot(a[0] - b[0], a[1] - b[1]) < min_len * 0.5:
            continue
        edges.append((a, b))

    # 悬挂边剔除：端点度数=1 的边视为手写辅助线（迭代 2 轮）
    for _ in range(2):
        deg = {}
        for a, b in edges:
            for p in (a, b):
                deg[p] = deg.get(p, 0) + 1
        kept = [(a, b) for a, b in edges if deg.get(a, 0) > 1 and deg.get(b, 0) > 1]
        if len(kept) == len(edges):
            break
        edges = kept

    if not edges:
        return None, {'segments': 0, 'reason': 'all-hanging'}

    # 渲染骨架掩膜：线宽按图幅估计（印刷线 1.5~2.5px 放大后按比例）
    thick = max(2, int(min(h, w) * 0.014))
    skel = np.zeros((h, w), np.uint8)
    for a, b in edges:
        cv2.line(skel, (int(round(a[0])), int(round(a[1]))),
                 (int(round(b[0])), int(round(b[1]))), 255, thick)

    # 顶点邻域：保住字母标签与顶点圆点
    r = max(10, int(min(h, w) * 0.10))
    vert_set = set()
    for a, b in edges:
        vert_set.add(a)
        vert_set.add(b)
    for v in vert_set:
        cv2.circle(skel, (int(round(v[0])), int(round(v[1]))), r, 255, -1)

    return skel, {'segments': len(edges), 'vertices': len(vert_set),
                  'raw_segments': len(segs), 'thickness': thick, 'label_radius': r}


def structure_clean(bgr, mode='standard', target_width=900):
    h, w = bgr.shape[:2]
    ink, norm, colored = _binarize(bgr)
    skel, st = build_structure(ink, loose=(mode == 'loose'))
    stats = {'src_width': w, 'src_height': h, 'mode': mode, **st}
    if skel is None:
        stats['fallback'] = 'structure-failed'
        # 退化：直接返回基础清洗结果
        return None, stats

    # 只保留落在骨架掩膜（含标签邻域）里的原始墨迹
    kept = cv2.bitwise_and(ink, skel)
    # 轻微闭运算补齐细缝
    kept = cv2.morphologyEx(kept, cv2.MORPH_CLOSE, np.ones((2, 2), np.uint8), 1)

    # 去极小噪点
    n, labels, cstats, _ = cv2.connectedComponentsWithStats((kept > 0).astype(np.uint8), 8)
    out_ink = np.zeros_like(kept)
    for i in range(1, n):
        if int(cstats[i, cv2.CC_STAT_AREA]) >= 6:
            out_ink[labels == i] = 255

    stats['kept_ratio'] = round(float((out_ink > 0).sum()) / max(1, (ink > 0).sum()), 4)

    # 等比放大（1:1 铁律）
    hh, ww = out_ink.shape[:2]
    scale = 1.0
    if ww < target_width:
        scale = min(4.0, target_width / float(ww))
        if scale > 1.01:
            out_ink = cv2.resize(255 - out_ink, (int(round(ww * scale)), int(round(hh * scale))),
                                 interpolation=cv2.INTER_CUBIC)
            _, out_ink = cv2.threshold(out_ink, 190, 255, cv2.THRESH_BINARY)
            out_ink = 255 - out_ink
            stats['scale'] = round(scale, 3)
    stats['width'], stats['height'] = out_ink.shape[1], out_ink.shape[0]

    out = cv2.cvtColor(255 - out_ink, cv2.COLOR_GRAY2BGR)
    return out, stats


def main():
    try:
        payload = json.loads(sys.stdin.read() or '{}')
    except Exception as e:
        print(json.dumps({'ok': False, 'error': f'JSON 解析失败: {e}'}))
        return
    try:
        bgr = _decode(payload.get('image'))
        out, stats = structure_clean(
            bgr,
            mode=str(payload.get('mode') or 'standard'),
            target_width=int(payload.get('scale') or 900),
        )
        if out is None:
            print(json.dumps({'ok': False, 'error': '结构提取失败', 'stats': stats}, ensure_ascii=False))
            return
        print(json.dumps({'ok': True, 'image': _encode(out),
                          'width': out.shape[1], 'height': out.shape[0],
                          'stats': stats}, ensure_ascii=False))
    except Exception as e:
        import traceback
        print(json.dumps({'ok': False, 'error': str(e), 'trace': traceback.format_exc()[-500:]}))


if __name__ == '__main__':
    main()
