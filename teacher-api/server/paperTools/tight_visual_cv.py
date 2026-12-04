# -*- coding: utf-8 -*-
"""
tight_visual_cv.py —— Tight Visual 1:1 紧复刻 · 确定性 CV 引擎（生产版）
=====================================================================
设计原则（沿用 _poc/tight_visual 已验证结论）：
  · 顶点/线段由 OpenCV 从原卷裁切图**确定性发现**，AI 只做语义绑定，绝不吐坐标；
  · 输出坐标系 = 裁切图原始像素坐标，供 Node 侧渲染时 1:1 还原；
  · 同时提供 score 模式：把「复刻渲染图」与「原卷裁切图」做像素级对齐比对
    （precision / recall / chamfer / aspect），作为交付门禁的确定性证据。

stdin  : JSON
  analyze: {"mode":"analyze","image":"<base64 或 dataURL>","maxSide":1600}
  score  : {"mode":"score","reference":"<base64>","rendered":"<base64>"}
stdout : JSON（见各函数返回值）
"""
import base64
import json
import sys

import cv2
import numpy as np


def _strip(b64):
    s = str(b64 or "")
    i = s.find(",")
    if s.startswith("data:") and i > 0:
        s = s[i + 1:]
    return s


def decode_image(b64):
    raw = base64.b64decode(_strip(b64))
    arr = np.frombuffer(raw, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("图片解码失败")
    return img


def encode_png(img):
    ok, buf = cv2.imencode(".png", img)
    if not ok:
        raise RuntimeError("PNG 编码失败")
    return "data:image/png;base64," + base64.b64encode(buf.tobytes()).decode("ascii")


# ---------------------------------------------------------------------------
# 1) 预处理：灰度 → 自适应二值化 → 开运算去字母/残片 → 连通域长边过滤
# ---------------------------------------------------------------------------
def preprocess(bgr, close_kernel=0):
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    bw = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV,
        blockSize=31, C=11,
    )
    # ★ 拍图/低清裁切的印刷线常被 threshold 打成 1~3px 碎段；闭运算把细线接回。
    #   close_kernel=0 时保持旧行为（干净印刷图路径不受影响）。
    if close_kernel and close_kernel >= 3:
        ck = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (close_kernel, close_kernel))
        bw = cv2.morphologyEx(bw, cv2.MORPH_CLOSE, ck, iterations=1)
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
    return gray, cleaned


# ---------------------------------------------------------------------------
# 2) Hough 线段 → 共线合并（虚线会碎成多段，必须并回一条边）
# ---------------------------------------------------------------------------
def hough_segments(cleaned, min_len=26, min_gap=10):
    lines = cv2.HoughLinesP(
        cleaned, rho=1, theta=np.pi / 1800, threshold=16,
        minLineLength=min_len, maxLineGap=min_gap,
    )
    segs = []
    if lines is not None:
        arr = np.asarray(lines).reshape(-1, 4)
        for x1, y1, x2, y2 in arr:
            x1, y1, x2, y2 = map(float, (x1, y1, x2, y2))
            L = float(np.hypot(x2 - x1, y2 - y1))
            if L >= min_len:
                segs.append([x1, y1, x2, y2, L])
    return segs


def _line_key(seg, angle_tol_deg=2.2, rho_tol=4.5):
    x1, y1, x2, y2, _ = seg
    dx, dy = x2 - x1, y2 - y1
    L = max(1e-9, np.hypot(dx, dy))
    d = (dx / L, dy / L)
    theta = np.degrees(np.arctan2(dy, dx)) % 180.0
    nx, ny = -d[1], d[0]          # 法向量
    rho = nx * x1 + ny * y1
    return theta, rho, d


def merge_collinear(segs, gap=26, min_len=26):
    """按方向角 + 法向距离聚类，再把同一直线上的碎段按投影区间合并。"""
    groups = []
    for s in segs:
        theta, rho, d = _line_key(s)
        placed = False
        for g in groups:
            dt = abs(theta - g["theta"])
            dt = min(dt, 180.0 - dt)
            if dt <= 2.2 and abs(rho - g["rho"]) <= 4.5:
                g["members"].append((s, d, rho))
                # 用加权平均更新群组基准（方向统一取第一段即可，避免漂移）
                placed = True
                break
        if not placed:
            groups.append({"theta": theta, "rho": rho, "members": [(s, d, rho)]})

    merged = []
    for g in groups:
        s0, d, _ = g["members"][0]
        # 取方向向量（统一朝正方向，便于投影）
        if d[0] < -1e-6 or (abs(d[0]) <= 1e-6 and d[1] < 0):
            d = (-d[0], -d[1])
        nx, ny = -d[1], d[0]
        rho = float(np.mean([m[2] for m in g["members"]]))
        intervals = []
        for s, _, _ in g["members"]:
            t1 = d[0] * s[0] + d[1] * s[1]
            t2 = d[0] * s[2] + d[1] * s[3]
            intervals.append([min(t1, t2), max(t1, t2)])
        intervals.sort()
        runs = []
        for a, b in intervals:
            if runs and a - runs[-1][1] <= gap:   # 虚线断口 + Hough 抖动
                runs[-1][1] = max(runs[-1][1], b)
            else:
                runs.append([a, b])
        for a, b in runs:
            length = b - a
            if length < min_len:
                continue
            # 直线上的点：法向偏移 rho，沿方向 t
            px = nx * rho + d[0] * a
            py = ny * rho + d[1] * a
            qx = nx * rho + d[0] * b
            qy = ny * rho + d[1] * b
            merged.append({
                "x1": float(px), "y1": float(py),
                "x2": float(qx), "y2": float(qy),
                "len": float(length), "pieces": len(g["members"]),
                "runs": len(runs),
            })
    merged.sort(key=lambda m: -m["len"])
    return merged


def segment_ink_ratio(cleaned, seg, samples=48, tol=2):
    """沿线段采样，统计落在墨水上的比例（实线≈高，虚线≈中，空白≈0）。"""
    x1, y1, x2, y2 = seg["x1"], seg["y1"], seg["x2"], seg["y2"]
    h, w = cleaned.shape[:2]
    hit = 0
    total = 0
    for i in range(samples + 1):
        t = i / samples
        x = x1 + (x2 - x1) * t
        y = y1 + (y2 - y1) * t
        x0, x3 = int(round(x)) - tol, int(round(x)) + tol + 1
        y0, y3 = int(round(y)) - tol, int(round(y)) + tol + 1
        x0, y0 = max(0, x0), max(0, y0)
        x3, y3 = min(w, x3), min(h, y3)
        total += 1
        if x3 > x0 and y3 > y0 and cleaned[y0:y3, x0:x3].max() > 0:
            hit += 1
    return hit / max(1, total)


# ---------------------------------------------------------------------------
# 3) 顶点：线段两两求交 → 距离聚类 → support 过滤
# ---------------------------------------------------------------------------
def seg_param(s, p):
    x1, y1, x2, y2 = s["x1"], s["y1"], s["x2"], s["y2"]
    dx, dy = x2 - x1, y2 - y1
    return ((p[0] - x1) * dx + (p[1] - y1) * dy) / (dx * dx + dy * dy + 1e-12)


def intersect(si, sj, tol=0.08):
    x1, y1, x2, y2 = si["x1"], si["y1"], si["x2"], si["y2"]
    x3, y3, x4, y4 = sj["x1"], sj["y1"], sj["x2"], sj["y2"]
    a1, b1, c1 = y2 - y1, x1 - x2, x2 * y1 - x1 * y2
    a2, b2, c2 = y4 - y3, x3 - x4, x4 * y3 - x3 * y4
    det = a1 * b2 - a2 * b1
    if abs(det) < 1e-9:
        return None
    x = (b1 * c2 - b2 * c1) / det
    y = (c1 * a2 - c2 * a1) / det
    if not (-tol <= seg_param(si, (x, y)) <= 1 + tol):
        return None
    if not (-tol <= seg_param(sj, (x, y)) <= 1 + tol):
        return None
    return (x, y)


def cluster_points(pts, tol=6.0):
    clusters = []
    for p in pts:
        placed = False
        for cl in clusters:
            if np.hypot(p[0] - cl["cx"], p[1] - cl["cy"]) <= tol:
                cl["members"].append(p)
                arr = np.array(cl["members"])
                cl["cx"], cl["cy"] = float(arr[:, 0].mean()), float(arr[:, 1].mean())
                placed = True
                break
        if not placed:
            clusters.append({"cx": float(p[0]), "cy": float(p[1]), "members": [p]})
    return clusters


def find_vertices(segs, shape, long_len=None, long_ratio=0.10):
    """只用「长边」求交：字母笔画、短碎线、标注残片不参与顶点发现，避免把字母
    笔画当顶点（AI 绑定字母时会被这些假点带偏）。"""
    H, W = shape[:2]
    if long_len is None:
        long_len = max(34, long_ratio * max(H, W))
    long_segs = [s for s in segs if s["len"] >= long_len]
    if len(long_segs) < 2:
        long_segs = segs[:12]
    raw = []
    ext = 9.0
    ext_segs = []
    for s in long_segs:
        dx = s["x2"] - s["x1"]
        dy = s["y2"] - s["y1"]
        L = max(1e-9, np.hypot(dx, dy))
        d = (dx / L, dy / L)
        ext_segs.append({
            "x1": s["x1"] - ext * d[0], "y1": s["y1"] - ext * d[1],
            "x2": s["x2"] + ext * d[0], "y2": s["y2"] + ext * d[1],
        })
    for i in range(len(ext_segs)):
        for j in range(i + 1, len(ext_segs)):
            p = intersect(ext_segs[i], ext_segs[j], tol=0.10)
            if p and 3 <= p[0] <= W - 3 and 3 <= p[1] <= H - 3:
                raw.append(p)
    clusters = cluster_points(raw, tol=max(7.0, 0.012 * max(H, W)))
    verts = []
    for cl in clusters:
        cx, cy = cl["cx"], cl["cy"]
        support = 0
        for s in long_segs:
            t = seg_param(s, (cx, cy))
            if -0.12 <= t <= 1.12:
                dx = s["x1"] + t * (s["x2"] - s["x1"]) - cx
                dy = s["y1"] + t * (s["y2"] - s["y1"]) - cy
                if np.hypot(dx, dy) <= 6:
                    support += 1
        if support >= 2 and 3 <= cx <= W - 3 and 3 <= cy <= H - 2:
            verts.append({"x": round(cx, 2), "y": round(cy, 2),
                          "support": support, "members": len(cl["members"])})
    verts.sort(key=lambda v: (round(v["y"] / 40), v["x"]))
    for i, v in enumerate(verts):
        v["id"] = i
    return verts


# ---------------------------------------------------------------------------
# 4) 主分析
# ---------------------------------------------------------------------------
def _extract(bgr, opts):
    """单趟 CV 抽取（参数化：预处理闭运算核 / Hough 阈值 / 共线合并参数）。"""
    gray, cleaned = preprocess(bgr, close_kernel=opts["close"])
    segs = hough_segments(cleaned, min_len=opts["min_line"], min_gap=opts["hough_gap"])
    merged = merge_collinear(segs, gap=opts["merge_gap"], min_len=opts["merge_min"])
    for m in merged:
        m["ink"] = round(segment_ink_ratio(cleaned, m), 3)
        # 虚线判据：① 同一直线被断成多段（runs≥2）② 沿线墨迹覆盖明显不足（<55%）
        m["dashedHint"] = bool(
            (m["runs"] >= 2 and m["ink"] >= 0.30) or (0.30 <= m["ink"] < 0.55)
        )
    merged = [m for m in merged if m["ink"] >= opts["ink_min"]]
    side = max(bgr.shape[:2])
    margin = 0.022 * side

    def _is_border(m):
        x1, y1, x2, y2 = m["x1"], m["y1"], m["x2"], m["y2"]
        near_v = (abs(y1) < margin and abs(y2) < margin) or \
                 (abs(y1 - bgr.shape[0]) < margin and abs(y2 - bgr.shape[0]) < margin)
        near_h = (abs(x1) < margin and abs(x2) < margin) or \
                 (abs(x1 - bgr.shape[1]) < margin and abs(x2 - bgr.shape[1]) < margin)
        return near_v or near_h

    merged = [m for m in merged if not _is_border(m)]
    merged.sort(key=lambda m: -m["len"])
    verts = find_vertices(merged, bgr.shape, long_ratio=opts["long_ratio"])

    snap_tol = max(9.0, 0.014 * side)

    def snap(pt, tol=snap_tol):
        best, bestd = None, tol
        for v in verts:
            d = float(np.hypot(v["x"] - pt[0], v["y"] - pt[1]))
            if d <= bestd:
                best, bestd = v, d
        return best

    segs_out = []
    for m in merged:
        a = snap((m["x1"], m["y1"]))
        b = snap((m["x2"], m["y2"]))
        segs_out.append({
            "x1": m["x1"], "y1": m["y1"], "x2": m["x2"], "y2": m["y2"],
            "len": round(m["len"], 1), "pieces": m["pieces"], "runs": m["runs"],
            "ink": m["ink"], "dashedHint": m["dashedHint"],
            "a": a["id"] if a else None, "b": b["id"] if b else None,
        })
    for i, s in enumerate(segs_out):
        s["id"] = i

    overlay = bgr.copy()
    for v in verts:
        cv2.circle(overlay, (int(v["x"]), int(v["y"])), 11, (255, 120, 0), 1)
        cv2.putText(overlay, str(v["id"]), (int(v["x"]) + 13, int(v["y"]) - 9),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 90, 0), 1, cv2.LINE_AA)

    return {
        "ok": True, "width": bgr.shape[1], "height": bgr.shape[0],
        "vertices": verts, "segments": segs_out,
        # 归一化后的图（缩放过的话），供 Node 侧与顶点坐标保持同一像素空间
        "image": encode_png(bgr),
        "overlay": encode_png(overlay),
        "stats": {
            "houghSegments": len(segs), "mergedSegments": len(merged),
            "vertices": len(verts), "pass": opts["name"],
        },
    }


# 三档抽取：干净印刷图走 default；拍图/低清碎线图自动升级到碎线修复档
CV_PASSES = [
    {"name": "default", "close": 0, "min_line": 26, "hough_gap": 10,
     "merge_gap": 26, "merge_min": 26, "ink_min": 0.30, "long_ratio": 0.10},
    {"name": "fragmented-5", "close": 5, "min_line": 14, "hough_gap": 16,
     "merge_gap": 20, "merge_min": 14, "ink_min": 0.18, "long_ratio": 0.06},
    {"name": "fragmented-7", "close": 7, "min_line": 10, "hough_gap": 20,
     "merge_gap": 24, "merge_min": 10, "ink_min": 0.15, "long_ratio": 0.05},
]


def analyze(b64, max_side=1600):
    bgr = decode_image(b64)
    h, w = bgr.shape[:2]
    scale = 1.0
    if max(h, w) > max_side:
        scale = max_side / float(max(h, w))
        bgr = cv2.resize(bgr, (int(round(w * scale)), int(round(h * scale))),
                         interpolation=cv2.INTER_AREA)
    best = None
    tried = []
    for opts in CV_PASSES:
        try:
            r = _extract(bgr, opts)
        except Exception as e:  # noqa: BLE001
            tried.append({opts["name"]: f"error:{e}"})
            continue
        tried.append({opts["name"]: len(r["vertices"])})
        if best is None or len(r["vertices"]) > len(best["vertices"]):
            best = r
        # 默认档已经能找到 >=4 个顶点（干净印刷图）→ 不必再跑修复档
        if len(r["vertices"]) >= 4:
            break
    if best is None:
        return {"ok": False, "error": "CV 无结果", "tried": tried}
    best["scale"] = scale
    best["stats"]["tried"] = tried
    return best


# ---------------------------------------------------------------------------
# 5b) 线段墨水校验：AI 声明的每条边必须在原图上有墨迹支撑（防幻觉）
# ---------------------------------------------------------------------------
def _line_stats(cleaned, x1, y1, x2, y2):
    h, w = cleaned.shape[:2]
    L = max(1.0, float(np.hypot(x2 - x1, y2 - y1)))
    n = int(max(8, min(600, L)))
    seq = []
    for i in range(n + 1):
        t = i / n
        x = int(round(x1 + (x2 - x1) * t))
        y = int(round(y1 + (y2 - y1) * t))
        x0, y0 = max(0, x - 2), max(0, y - 2)
        x3, y3 = min(w, x + 3), min(h, y + 3)
        seq.append(1 if (x3 > x0 and y3 > y0 and cleaned[y0:y3, x0:x3].max() > 0) else 0)
    ink = sum(seq)
    ratio = ink / max(1, len(seq))
    px = L / max(1, n)
    gaps = 0
    run = 0
    longest = 0
    gap_run = 0
    for s in seq:
        if s:
            run += 1
            longest = max(longest, run)
            if gap_run * px >= 4:
                gaps += 1
            gap_run = 0
        else:
            gap_run += 1
            run = 0
    if gap_run * px >= 4:
        gaps += 1
    # ★ 端点区墨迹不可信（字母标注/相邻线头会污染）：单独统计「中段 10%~90%」覆盖率，
    #   用于否决「只靠两端碰到墨迹」的幻觉虚线（如 A-C 这种原图不存在的连线）。
    m = max(1, len(seq) // 10)
    mid = seq[m:len(seq) - m] if len(seq) > 2 * m + 2 else seq
    interior = sum(mid) / max(1, len(mid))
    return {"inkRatio": ratio, "gaps": gaps, "longestRun": longest * px, "len": L,
            "interiorInkRatio": interior}


def verify_edges(b64, edges):
    """沿边采样墨迹：原始图 + 「闭运算补碎线」双通道。
    · 原始通道保证虚线/细线不被误连；
    · 碎线通道（close=5）把拍图/低清被打断的细实线接回，避免把「碎片实线」误判成没有这条线。
    每个端点还会做 ±4px / ±1.5° 的小幅贴合，纠正顶点 5~10px 偏差。"""
    bgr = decode_image(b64)
    _gray, cleaned = preprocess(bgr)
    _g2, cleaned_closed = preprocess(bgr, close_kernel=5)
    out = []
    for e in edges or []:
        try:
            x1, y1 = float(e.get("x1")), float(e.get("y1"))
            x2, y2 = float(e.get("x2")), float(e.get("y2"))
        except Exception:  # noqa: BLE001
            out.append({"inkRatio": 0.0, "gaps": 0, "longestRun": 0, "len": 0})
            continue
        raw = _line_stats(cleaned, x1, y1, x2, y2)
        best = None
        L = max(1.0, float(np.hypot(x2 - x1, y2 - y1)))
        ux, uy = (x2 - x1) / L, (y2 - y1) / L
        nx, ny = -uy, ux
        for off in (-4, -2, 0, 2, 4):
            for ang in (-1.5, 0.0, 1.5):
                ra = np.radians(ang)
                ca, sa = np.cos(ra), np.sin(ra)
                ox, oy = nx * off, ny * off
                # 端点整体平移 off，再绕各自中点做小角度旋转
                ax, ay = x1 + ox, y1 + oy
                bx, by = x2 + ox, y2 + oy
                mx, my = (ax + bx) / 2.0, (ay + by) / 2.0
                def rot(px, py):
                    vx, vy = px - mx, py - my
                    return mx + vx * ca - vy * sa, my + vx * sa + vy * ca
                ax2, ay2 = rot(ax, ay)
                bx2, by2 = rot(bx, by)
                st = _line_stats(cleaned, ax2, ay2, bx2, by2)
                if best is None or st["inkRatio"] > best["inkRatio"]:
                    best = st
        fragmented = False
        ink = raw["inkRatio"]
        gaps = raw["gaps"]
        longest = raw["longestRun"]
        # 原始通道墨迹过少（<0.15）→ 视为碎线候选：用闭运算通道再验一次
        if ink < 0.15:
            cs = _line_stats(cleaned_closed, x1, y1, x2, y2)
            if cs["inkRatio"] > ink + 0.15:
                fragmented = True
                ink, gaps, longest = cs["inkRatio"], cs["gaps"], cs["longestRun"]
        out.append({
            "inkRatio": round(ink, 3),
            "gaps": gaps,
            "longestRun": round(longest, 1),
            "len": round(raw["len"], 1),
            "interiorInk": round(float(raw.get("interiorInkRatio") or 0.0), 3),
            "fragmented": fragmented,
            "refinedInk": round(best["inkRatio"], 3) if best else round(raw["inkRatio"], 3),
            "refinedGaps": best["gaps"] if best else raw["gaps"],
        })
    return {"ok": True, "edges": out, "width": bgr.shape[1], "height": bgr.shape[0]}


# ---------------------------------------------------------------------------
# 5a-2) 顶点级 chamfer 拟合：把顶点坐标沿墨迹距离场做最小化
#   拍图裁切经清洗后，顶点检测常有 4~8px 偏移 → 渲染与原图 chamfer 超门禁。
#   这里固定拓扑，只用「所有边到最近墨迹的距离之和」作为目标函数，
#   以 scipy Powell 做小步长优化（限制每点位移 <= max_move，防止跑飞）。
# ---------------------------------------------------------------------------
def fit_vertices(b64, labels, edges, max_move=14.0, samples=22):
    try:
        from scipy.optimize import minimize
    except Exception as e:  # noqa: BLE001
        return {"ok": False, "error": f"scipy 不可用：{e}"}
    if not labels or not edges:
        return {"ok": False, "error": "labels/edges 为空"}
    bgr = decode_image(b64)
    _gray, cleaned = preprocess(bgr, close_kernel=3)
    ink = (cleaned > 0).astype(np.uint8)
    dist = cv2.distanceTransform((1 - ink) * 255, cv2.DIST_L2, 3)
    h, w = dist.shape[:2]
    names = list(labels.keys())
    init = np.array([[float(labels[n]["x"]), float(labels[n]["y"])] for n in names], dtype=np.float64)
    idx = {}
    pairs = []
    for a, b in edges:
        if a not in labels or b not in labels:
            continue
        if a not in idx:
            idx[a] = names.index(a)
        if b not in idx:
            idx[b] = names.index(b)
        pairs.append((idx[a], idx[b]))
    if not pairs:
        return {"ok": False, "error": "无有效边"}
    ts = np.linspace(0.04, 0.96, samples)

    def lookup(x, y):
        xi, yi = int(round(x)), int(round(y))
        if 0 <= yi < h and 0 <= xi < w:
            return float(dist[yi, xi])
        return 8.0

    LAMBDA = 0.008

    def cost(v):
        pts = v.reshape(-1, 2)
        total = 0.0
        cnt = 0
        for i, j in pairs:
            a, b = pts[i], pts[j]
            for t in ts:
                x = a[0] + (b[0] - a[0]) * t
                y = a[1] + (b[1] - a[1]) * t
                total += min(lookup(x, y), 10.0)
                cnt += 1
        reg = LAMBDA * float(np.sum((pts - init) ** 2))
        return total / max(1, cnt) + reg

    res = minimize(cost, init.ravel(), method="Powell",
                   options={"maxiter": 400, "xtol": 0.05, "ftol": 0.002})
    refined = res.x.reshape(-1, 2)
    # 限制位移，防止个别点跑飞
    delta = refined - init
    norm = np.linalg.norm(delta, axis=1, keepdims=True)
    scale = np.where(norm > max_move, max_move / np.maximum(norm, 1e-9), 1.0)
    refined = init + delta * scale
    out = {}
    for n, (x, y) in zip(names, refined):
        out[n] = {"x": round(float(x), 2), "y": round(float(y), 2)}
    # 拟合后每条边的平均距离（供 Node 判定是否有改善/该丢边）
    edge_stats = []
    for a, b in edges:
        if a not in out or b not in out:
            continue
        ax, ay = out[a]["x"], out[a]["y"]
        bx, by = out[b]["x"], out[b]["y"]
        ds = []
        for t in ts:
            ds.append(min(lookup(ax + (bx - ax) * t, ay + (by - ay) * t), 10.0))
        edge_stats.append({"edge": [a, b], "meanDist": round(float(np.mean(ds)), 3),
                           "p90": round(float(np.percentile(ds, 90)), 3)})
    return {
        "ok": True,
        "labels": out,
        "edges": edge_stats,
        "costInit": round(float(cost(init.ravel())), 4),
        "costRefined": round(float(cost(res.x)), 4),
        "iters": int(getattr(res, "nit", 0)),
    }


# ---------------------------------------------------------------------------
# 5) 1:1 比对打分（复刻图 vs 原卷裁切图）
# ---------------------------------------------------------------------------
def ink_mask(img):
    if img.ndim == 3:
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    else:
        gray = img
    # 白底黑线：灰度 < 160 视为墨水；离群点用中值滤波去噪
    mask = (gray < 160).astype(np.uint8) * 255
    mask = cv2.medianBlur(mask, 3)
    ys, xs = np.where(mask > 0)
    if len(xs) == 0:
        return None, None
    bbox = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    return mask, bbox


def _ssim_binary(a, b):
    """二值线稿 SSIM（11x11 高斯窗，标准常量）。a/b 为 float32 0/1 图。"""
    C1, C2 = 0.01 ** 2, 0.03 ** 2
    k = (11, 11)
    sigma = 1.5
    mu_a = cv2.GaussianBlur(a, k, sigma)
    mu_b = cv2.GaussianBlur(b, k, sigma)
    mu_aa, mu_bb, mu_ab = mu_a * mu_a, mu_b * mu_b, mu_a * mu_b
    v_a = cv2.GaussianBlur(a * a, k, sigma) - mu_aa
    v_b = cv2.GaussianBlur(b * b, k, sigma) - mu_bb
    co = cv2.GaussianBlur(a * b, k, sigma) - mu_ab
    ssim_map = ((2 * mu_ab + C1) * (2 * co + C2)) / ((mu_aa + mu_bb + C1) * (v_a + v_b + C2))
    return float(ssim_map.mean())


def score(ref_b64, ren_b64, ref_box=None):
    ref = decode_image(ref_b64)
    ren = decode_image(ren_b64)
    ref_mask, ref_bbox = ink_mask(ref)
    ren_mask, ren_bbox = ink_mask(ren)
    if ref_mask is None or ren_mask is None:
        return {"ok": False, "error": "空图或纯白图"}
    rx0, ry0, rx1, ry1 = ref_bbox
    if isinstance(ref_box, (list, tuple)) and len(ref_box) == 4:
        try:
            rx0, ry0, rx1, ry1 = (int(round(float(v))) for v in ref_box)
            h, w = ref_mask.shape[:2]
            rx0, ry0 = max(0, rx0), max(0, ry0)
            rx1, ry1 = min(w, rx1), min(h, ry1)
        except Exception:  # noqa: BLE001
            rx0, ry0, rx1, ry1 = ref_bbox
    qx0, qy0, qx1, qy1 = ren_bbox
    ref_crop = ref_mask[ry0:ry1, rx0:rx1]
    ren_crop = ren_mask[qy0:qy1, qx0:qx1]
    if ref_crop.size == 0 or ren_crop.size == 0:
        return {"ok": False, "error": "裁剪后为空"}

    ref_w, ref_h = rx1 - rx0, ry1 - ry0
    ren_w, ren_h = qx1 - qx0, qy1 - qy0
    sw, sh = ref_w / max(1, ren_w), ref_h / max(1, ren_h)
    aspect_delta = abs(sw - sh) / max(1e-6, max(sw, sh))

    ren_scaled = cv2.resize(ren_crop, (ref_w, ref_h), interpolation=cv2.INTER_AREA)
    ren_scaled = (ren_scaled > 60).astype(np.uint8) * 255
    ref_bin = (ref_crop > 60).astype(np.uint8) * 255

    ref_inv = 255 - ref_bin
    ren_inv = 255 - ren_scaled
    d_to_ref = cv2.distanceTransform(ref_inv, cv2.DIST_L2, 3)
    d_to_ren = cv2.distanceTransform(ren_inv, cv2.DIST_L2, 3)
    ren_on = ren_scaled > 0
    ref_on = ref_bin > 0
    if ren_on.sum() == 0 or ref_on.sum() == 0:
        return {"ok": False, "error": "墨点数量为 0"}
    precision = float((d_to_ref[ren_on] <= 3.0).mean())
    recall = float((d_to_ren[ref_on] <= 3.0).mean())
    f1 = 2 * precision * recall / max(1e-6, precision + recall)
    chamfer = float(d_to_ref[ren_on].mean())
    ssim = _ssim_binary(ref_bin.astype(np.float32) / 255.0, ren_scaled.astype(np.float32) / 255.0)
    return {
        "ok": True,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "f1": round(f1, 4),
        "ssim": round(ssim, 4),
        "chamferPx": round(chamfer, 3),
        "aspectDelta": round(float(aspect_delta), 4),
        "refSize": [ref_w, ref_h], "renderSize": [ren_w, ren_h],
    }


def main():
    try:
        payload = json.loads(sys.stdin.read() or "{}")
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": f"bad json: {e}"}, ensure_ascii=False))
        return
    try:
        mode = payload.get("mode")
        if mode == "analyze":
            out = analyze(payload.get("image", ""), int(payload.get("maxSide") or 1600))
        elif mode == "verify":
            out = verify_edges(payload.get("image", ""), payload.get("edges") or [])
        elif mode == "fit":
            out = fit_vertices(payload.get("image", ""), payload.get("labels") or {}, payload.get("edges") or [])
        elif mode == "score":
            out = score(payload.get("reference", ""), payload.get("rendered", ""), payload.get("refBox"))
        else:
            out = {"ok": False, "error": f"unknown mode {mode}"}
        print(json.dumps(out, ensure_ascii=False))
    except Exception as e:  # noqa: BLE001
        import traceback
        print(json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}",
                          "trace": traceback.format_exc()[-1200:]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
