# -*- coding: utf-8 -*-
"""
【任务一 · 全自动 CV 提点】灰度化 → 自适应二值化 → 形态学开运算去小连通域(字母/残片)
→ HoughLinesP 长直线 → 直线求交 → 距离聚类 → 支持线数筛选 → 输出精确顶点坐标。
零人工种子：顶点完全由图像算法自动发现。
"""
import cv2
import numpy as np
import json
import sys

IMG = r'C:\Users\Administrator\WorkBuddy\2026-10-31-00-22-54\_temp\img_samples\before_after.png'
OUT = r'E:\华祺云师AI\_poc\tight_visual\out'
CROP = (4, 42, 303, 322)   # 左栏原图，crop 内坐标


def save_img(path, img):
    """cv2.imwrite 在中文路径静默失败，用 imencode+tofile 绕过"""
    ok, buf = cv2.imencode('.png', img)
    if ok:
        buf.tofile(path)


def load():
    bgr = cv2.imread(IMG)
    x0, y0, x1, y1 = CROP
    return bgr[y0:y1, x0:x1]


def preprocess(bgr, debug=False):
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    # 自适应二值化：暗线为白(255)
    bw = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                               cv2.THRESH_BINARY_INV, blockSize=31, C=11)
    # 形态学开运算：腐蚀+膨胀，去掉字母笔画、虚线碎片等细小结构
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    opened = cv2.morphologyEx(bw, cv2.MORPH_OPEN, kernel, iterations=1)
    # 连通域面积过滤：只保留长直线的主体
    n, labels, stats, _ = cv2.connectedComponentsWithStats(opened, 8)
    cleaned = np.zeros_like(opened)
    kept = []
    for i in range(1, n):
        area = stats[i, cv2.CC_STAT_AREA]
        w = stats[i, cv2.CC_STAT_WIDTH]
        h = stats[i, cv2.CC_STAT_HEIGHT]
        # 保留：面积够大 且 至少有一个方向跨度够长（长边特征）
        if area >= 18 and max(w, h) >= 22:
            cleaned[labels == i] = 255
            kept.append((area, w, h))
    if debug:
        save_img(f'{OUT}/cv_binary.png', bw)
        save_img(f'{OUT}/cv_opened.png', opened)
        save_img(f'{OUT}/cv_cleaned.png', cleaned)
        print(f'[preprocess] 连通域保留 {len(kept)}/{n-1}，面积范围 '
              f'{min((k[0] for k in kept), default=0)}~{max((k[0] for k in kept), default=0)}')
    return cleaned


def hough(cleaned, debug=False):
    # 低阈值提线段，minLineLength 过滤短残片，maxLineGap 连接虚线断口
    lines = cv2.HoughLinesP(cleaned, rho=1, theta=np.pi / 1800, threshold=18,
                            minLineLength=28, maxLineGap=9)
    segs = []
    if lines is not None:
        arr = np.asarray(lines)
        # cv2 4.x -> (N,1,4); cv2 5.x -> (N,4)。统一 reshape 成 (N,4)
        arr = arr.reshape(-1, 4)
        for l in arr:
            x1, y1, x2, y2 = map(float, l)
            L = np.hypot(x2 - x1, y2 - y1)
            if L < 28:
                continue
            segs.append((x1, y1, x2, y2, L))
    if debug:
        vis = cv2.cvtColor(cleaned, cv2.COLOR_GRAY2BGR)
        for x1, y1, x2, y2, _ in segs:
            cv2.line(vis, (int(x1), int(y1)), (int(x2), int(y2)), (0, 0, 255), 1)
        save_img(f'{OUT}/cv_hough.png', vis)
        print(f'[hough] 线段 {len(segs)} 条，长度范围 '
              f'{min((s[4] for s in segs), default=0):.0f}~{max((s[4] for s in segs), default=0):.0f}px')
    return segs


def seg_param(s, p):
    """点 p 在线段 s 所在直线上的投影参数 t（0=起点,1=终点）。
    只有 t 落在 [-TOL,1+TOL] 才认为交点落在这条线段的实际范围内。"""
    x1, y1, x2, y2, L = s
    dx, dy = x2 - x1, y2 - y1
    t = ((p[0] - x1) * dx + (p[1] - y1) * dy) / (dx * dx + dy * dy + 1e-12)
    return t


def intersect_segs(si, sj, tol=0.06):
    """两条线段求交；交点必须同时落在两线段范围内（含容差），否则拒绝。
    这滤掉了无限延长线产生的伪交点。"""
    x1, y1, x2, y2, _ = si
    x3, y3, x4, y4, _ = sj
    a1, b1, c1 = y2 - y1, x1 - x2, x2 * y1 - x1 * y2
    a2, b2, c2 = y4 - y3, x3 - x4, x4 * y3 - x3 * y4
    det = a1 * b2 - a2 * b1
    if abs(det) < 1e-9:
        return None
    x = (b1 * c2 - b2 * c1) / det
    y = (c1 * a2 - c2 * a1) / det
    p = (x, y)
    if not (-tol <= seg_param(si, p) <= 1 + tol):
        return None
    if not (-tol <= seg_param(sj, p) <= 1 + tol):
        return None
    return p


def cluster_points(pts, tol=7):
    """距离聚类：返回 clusters，每个含 cx,cy,members"""
    clusters = []
    for p in pts:
        placed = False
        for cl in clusters:
            if np.hypot(p[0] - cl['cx'], p[1] - cl['cy']) <= tol:
                cl['members'].append(p)
                arr = np.array(cl['members'])
                cl['cx'], cl['cy'] = arr[:, 0].mean(), arr[:, 1].mean()
                placed = True
                break
        if not placed:
            clusters.append({'cx': p[0], 'cy': p[1], 'members': [p]})
    return clusters


def find_vertices(segs, shape, debug=False):
    H, W = shape[:2]
    raw = []            # 线段间的真实交点
    endpoint_votes = [] # 线段端点（真实顶点通常是多条线段的端点汇聚）
    for s in segs:
        endpoint_votes.append((s[0], s[1]))
        endpoint_votes.append((s[2], s[3]))
    # Hough 线段端点常有 2~6px 间隙，先把每条线段两端各延长 EXT 再求交
    EXT = 9.0
    ext_segs = []
    for x1, y1, x2, y2, L in segs:
        dx, dy = (x2 - x1) / L, (y2 - y1) / L
        ext_segs.append((x1 - EXT * dx, y1 - EXT * dy,
                         x2 + EXT * dx, y2 + EXT * dy, L + 2 * EXT))
    for i in range(len(ext_segs)):
        for j in range(i + 1, len(ext_segs)):
            p = intersect_segs(ext_segs[i], ext_segs[j], tol=0.10)
            if p is not None and 4 <= p[0] <= W - 4 and 4 <= p[1] <= H - 4:
                raw.append(p)

    # 只用"线段范围内的真实交点"聚类（不用端点：Hough 端点常被截断，非几何顶点）
    clusters = cluster_points(raw, tol=6)
    result = []
    for cl in clusters:
        cx, cy = cl['cx'], cl['cy']
        # support = 参与交点且经过此簇的独立线段数（用原线段几何，非截断端点）
        sup = 0
        for s in segs:
            t = seg_param(s, (cx, cy))
            if -0.08 <= t <= 1.08:
                d_line = np.hypot(s[0] + t * (s[2] - s[0]) - cx,
                                  s[1] + t * (s[3] - s[1]) - cy)
                if d_line <= 5:
                    sup += 1
        result.append({'x': round(cx, 2), 'y': round(cy, 2),
                       'support': sup, 'members': len(cl['members'])})
    # 过滤：support>=2 且离图边缘 >5px（底边顶点可能贴近裁剪边界，容忍放宽）
    verts = [r for r in result if r['support'] >= 2
             and 5 <= r['x'] <= W - 5 and 5 <= r['y'] <= H - 2]
    verts.sort(key=lambda r: -r['support'])
    if debug:
        vis = np.zeros((H, W, 3), np.uint8) + 255
        for x1, y1, x2, y2, _ in segs:
            cv2.line(vis, (int(x1), int(y1)), (int(x2), int(y2)), (200, 200, 200), 1)
        for idx, v in enumerate(verts):
            cv2.circle(vis, (int(v['x']), int(v['y'])), 4, (0, 0, 255), -1)
            cv2.putText(vis, f"{idx}:{v['support']}", (int(v['x']) + 5, int(v['y']) - 5),
                        cv2.FONT_HERSHEY_SIMPLEX, 0.4, (255, 0, 0), 1)
        save_img(f'{OUT}/cv_vertices.png', vis)
        print(f'[vertices] 线段内交点 {len(raw)}，聚类 {len(clusters)}，有效顶点 {len(verts)}')
    return verts, result


if __name__ == '__main__':
    bgr = load()
    cleaned = preprocess(bgr, debug=True)
    segs = hough(cleaned, debug=True)
    verts, all_clusters = find_vertices(segs, bgr.shape, debug=True)
    print('\n=== 自动发现顶点（crop 坐标）===')
    for i, v in enumerate(verts):
        print(f"  #{i}: ({v['x']:7.2f}, {v['y']:7.2f})  support={v['support']} members={v['members']}")
    with open(f'{OUT}/step4_cv_vertices.json', 'w', encoding='utf-8') as f:
        json.dump({'vertices': verts, 'all_clusters': all_clusters}, f, indent=2)
    print('\nsaved step4_cv_vertices.json')
