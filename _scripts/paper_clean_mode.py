#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""paper_clean_mode.py — 试卷清洁模式 v2（2026-12-04 第一版，23:00 前交付）

链路（不碰现有 parse 链路，纯本地批处理）：
  照片 → ① 摆正/裁边（页面四边形透视矫正 + 纸面外裁掉）
       → ② 整页去手写（红/蓝/绿/紫彩笔 HSV 分离 + 黑笔按「笔画宽度」分离 + 掩膜 + inpaint）
       → ③ 印刷文字/公式保护（Otsu 紧凑连通域，禁止删除/修补）
       → ④ 图形/图注保护（长直线 Hough + 大连通域 + 图注文字行，膨胀保护，禁止抹线）
       → ⑤ 输出 A4 300dpi PDF（595.2×841.9pt / 2480×3508px，等比适配，页数版式图位置不变）
       + 对比图（原图 / 清洁后）

用法：
  python _scripts/paper_clean_mode.py --input <照片目录> [--out <目录>]   # 默认 <input>_clean
  python _scripts/paper_clean_mode.py --input <dir> --out <dir> --debug
"""
import argparse
import json
import os

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

A4_300 = (2480, 3508)


def load(path):
    return np.array(Image.open(path).convert("RGB"))


# ---------- ① 摆正 / 裁边 ----------
def detect_page(rgb):
    """检测纸面四边形并透视矫正；失败返回原图 + info.fallback=True。"""
    h, w = rgb.shape[:2]
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    # 纸面通常比桌面亮：Otsu 取亮区
    _, bright = cv2.threshold(blur, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    bright = cv2.morphologyEx(bright, cv2.MORPH_CLOSE, np.ones((15, 15), np.uint8))
    cnts, _ = cv2.findContours(bright, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return rgb, {"fallback": True}
    c = max(cnts, key=cv2.contourArea)
    area = cv2.contourArea(c)
    if area < 0.35 * h * w:
        return rgb, {"fallback": True, "area": round(area / (h * w), 3)}
    peri = cv2.arcLength(c, True)
    approx = cv2.approxPolyDP(c, 0.02 * peri, True)
    if len(approx) != 4:
        # 用最小外接旋转矩形近似
        rect = cv2.minAreaRect(c)
        box = cv2.boxPoints(rect)
        approx = box.reshape(4, 1, 2).astype(np.int32)
    pts = approx.reshape(-1, 2).astype(np.float32)
    # 排序 TL,TR,BR,BL
    s = pts.sum(axis=1)
    d = np.diff(pts, axis=1).reshape(-1)
    tl = pts[np.argmin(s)]
    br = pts[np.argmax(s)]
    tr = pts[np.argmin(d)]
    bl = pts[np.argmax(d)]
    src = np.array([tl, tr, br, bl], np.float32)
    wA = np.linalg.norm(br - bl)
    wB = np.linalg.norm(tr - tl)
    hA = np.linalg.norm(tr - br)
    hB = np.linalg.norm(tl - bl)
    W, H = int(max(wA, wB)), int(max(hA, hB))
    if W < 200 or H < 200 or W / H > 2.5 or H / W > 2.5:
        return rgb, {"fallback": True, "w": W, "h": H}
    dst = np.array([[0, 0], [W - 1, 0], [W - 1, H - 1], [0, H - 1]], np.float32)
    M = cv2.getPerspectiveTransform(src, dst)
    warped = cv2.warpPerspective(rgb, M, (W, H), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    return warped, {"fallback": False, "quad": [[int(x), int(y)] for x, y in src], "out": [W, H], "coverage": round(area / (h * w), 3)}


# ---------- 掩膜 ----------
def otsu(gray):
    t, _ = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    return float(t)


def color_pen_mask(rgb):
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    h, s, v = hsv[:, :, 0].astype(np.int16), hsv[:, :, 1].astype(np.int16), hsv[:, :, 2].astype(np.int16)
    red = (((h <= 12) | (h >= 168)) & (s > 48) & (v > 40))
    blue = ((h >= 95) & (h <= 148) & (s > 42) & (v > 35))
    green = ((h >= 35) & (h <= 92) & (s > 38) & (v > 35))
    purple = ((h >= 148) & (h < 168) & (s > 45) & (v > 35))
    m = ((red | blue | green | purple).astype(np.uint8) * 255)
    return cv2.dilate(m, np.ones((3, 3), np.uint8), 1)


def text_print_mask(rgb):
    """印刷文字/公式保护：紧凑小连通域（字/公式符号）。"""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    thr = otsu(gray)
    dark = (gray < thr).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(dark, 8)
    proto = np.zeros_like(dark, dtype=np.uint8)
    for i in range(1, n):
        x, y, w, h, area = stats[i]
        if 5 <= area < 420 and w < 48 and h < 48:
            proto[lab == i] = 255
    return cv2.dilate(proto, np.ones((3, 3), np.uint8), 1)


def figure_protect_mask(rgb):
    """图形/图注保护：长直线 + 大连通域（图形外框/坐标轴/曲线/阴影）→ 膨胀，禁止抹线。"""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    edges = cv2.Canny(gray, 60, 160)
    lines = cv2.HoughLinesP(edges, 1, np.pi / 180, threshold=55,
                            minLineLength=max(50, gray.shape[1] // 20), maxLineGap=8)
    proto = np.zeros_like(gray)
    if lines is not None:
        for l in lines[:500]:
            x1, y1, x2, y2 = l[0]
            cv2.line(proto, (x1, y1), (x2, y2), 255, 5)
    thr = otsu(gray)
    dark = (gray < thr).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(dark, 8)
    for i in range(1, n):
        x, y, w, h, area = stats[i]
        if area > 2200 or (w > 70 and h > 70) or (max(w, h) > 120 and area > 500):
            proto = np.maximum(proto, (lab == i).astype(np.uint8) * 255)
    return cv2.dilate(proto, np.ones((19, 19), np.uint8), 1)


def black_pen_mask(rgb, protect, textmask):
    """黑笔/铅笔手写：按「笔画宽度」分离（印刷字笔画细且被 textmask 保护）。
    近似方法：distanceTransform 的局部峰值 > 1.18（≈笔画宽 2.4px+）且连通域面积够大；
    以及大块涂改（area>1800）→ 视为手写。保护区一律排除。"""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    thr = otsu(gray)
    dark = ((gray < thr * 0.92)).astype(np.uint8)
    dist = cv2.distanceTransform((dark * 255).astype(np.uint8), cv2.DIST_L2, 5)
    thick = (dist > 1.18).astype(np.uint8) * 255
    n, lab, stats, _ = cv2.connectedComponentsWithStats(dark, 8)
    big = np.zeros_like(dark, dtype=np.uint8)
    for i in range(1, n):
        x, y, w, h, area = stats[i]
        if area > 1800 or (w > 90 and h > 40 and area > 600):
            big[lab == i] = 255
    m = cv2.bitwise_or(big, thick)
    m = cv2.dilate(m, np.ones((3, 3), np.uint8), 1)
    m[protect > 0] = 0
    m[textmask > 0] = 0
    return m


# ---------- ②③④ 清洁 ----------
def clean_page(rgb):
    figprot = figure_protect_mask(rgb)
    txtprot = text_print_mask(rgb)
    color = color_pen_mask(rgb)
    black = black_pen_mask(rgb, figprot, txtprot)
    remove = cv2.bitwise_or(color, black)
    remove[figprot > 0] = 0                     # 图形/图注：绝不抹
    # 印刷优先：彩笔压在印刷字上的像素不修补（否则抹掉印刷）→ 保留原样，报告标不可恢复
    remove[(color > 0) & (txtprot > 0)] = 0
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    cleaned = cv2.inpaint(bgr, remove, 2, cv2.INPAINT_TELEA)
    cleaned = cv2.cvtColor(cleaned, cv2.COLOR_BGR2RGB)
    # 纸面空白处直接置白，避免 inpaint 灰 smear（只在近旁无印刷墨迹时）
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    thr = otsu(gray)
    density = cv2.GaussianBlur((gray < thr).astype(np.float32), (0, 0), 9)
    cleaned[(remove > 0) & (density < 0.004) & (figprot == 0)] = [255, 255, 255]

    h, w = rgb.shape[:2]
    area = h * w
    ink = gray < thr
    gray2 = cv2.cvtColor(cleaned, cv2.COLOR_RGB2GRAY)
    metrics = {
        "size": [w, h],
        "colored_ratio_before": round(float(np.count_nonzero(color) / area), 5),
        "black_pen_ratio": round(float(np.count_nonzero(black) / area), 5),
        "removed_ratio": round(float(np.count_nonzero(remove) / area), 5),
        "figure_protect_ratio": round(float(np.count_nonzero(figprot) / area), 4),
        "text_protect_ratio": round(float(np.count_nonzero(txtprot) / area), 4),
        "ink_ratio_before": round(float(np.count_nonzero(ink) / area), 4),
        "ink_ratio_after": round(float(np.count_nonzero(gray2 < thr) / area), 4),
        "print_ink_retention": round(float(np.count_nonzero(ink & ~(remove > 0)) / max(1, np.count_nonzero(ink))), 4),
        "print_keep_nonoverlap": round(float(np.count_nonzero(ink & (color == 0) & ~(remove > 0)) / max(1, np.count_nonzero(ink & (color == 0)))), 4),
        "hand_left_outside_protect_ratio": round(float(np.count_nonzero((cv2.bitwise_or(color, black)) & (txtprot == 0) & (figprot == 0)) / max(1, np.count_nonzero((txtprot == 0) & (figprot == 0)))), 5),
        "color_over_print_px": int(np.count_nonzero(color & (txtprot > 0))),
        "color_over_figure_px": int(np.count_nonzero(color & (figprot > 0))),
        "hand_left_ratio": round(float(np.count_nonzero((cv2.bitwise_or(color, black)) & ((txtprot > 0) | (figprot > 0))) / area), 5),
    }
    return cleaned, metrics


def fit_a4_300(rgb):
    h, w = rgb.shape[:2]
    tw, th = A4_300
    s = min(tw / w, th / h)
    nw, nh = max(1, int(round(w * s))), max(1, int(round(h * s)))
    resized = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_CUBIC)
    canvas = np.full((th, tw, 3), 255, np.uint8)
    canvas[(th - nh) // 2:(th - nh) // 2 + nh, (tw - nw) // 2:(tw - nw) // 2 + nw] = resized
    return canvas


def save_pdf(canvas, path):
    Image.fromarray(canvas).convert("RGB").save(path, "PDF", resolution=300.0, quality=95)


def compare_image(orig, cleaned, metrics, path, title=""):
    H = 1200
    def fit(im):
        s = H / im.shape[0]
        return cv2.resize(im, (int(im.shape[1] * s), H), interpolation=cv2.INTER_AREA)
    a, b = fit(orig), fit(cleaned)
    gap, top, band = 28, 52, 150
    W = a.shape[1] + b.shape[1] + gap + 40
    comp = np.full((H + top + band, W, 3), 255, np.uint8)
    comp[top:top + H, 20:20 + a.shape[1]] = a
    x2 = 20 + a.shape[1] + gap
    comp[top:top + H, x2:x2 + b.shape[1]] = b
    pil = Image.fromarray(comp)
    d = ImageDraw.Draw(pil)
    try:
        f22 = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 24)
        f17 = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 17)
    except Exception:
        f22 = f17 = ImageFont.load_default()
    d.text((20, 12), "原图（照片）", fill=(30, 30, 30), font=f22)
    d.text((x2, 12), "清洁后（摆正/去手写；印刷/图形保护区不改）", fill=(30, 30, 30), font=f22)
    y = H + top + 10
    d.text((20, y), f"{title}  彩笔 {metrics['colored_ratio_before']*100:.2f}%；黑笔/铅笔掩膜 {metrics['black_pen_ratio']*100:.2f}%；"
                    f"印刷墨迹保留率 {metrics['print_ink_retention']*100:.2f}%；图形保护区 {metrics['figure_protect_ratio']*100:.1f}%",
           fill=(20, 20, 20), font=f17)
    d.text((20, y + 26), f"压字/压图手写保留 {metrics['color_over_print_px'] + metrics['color_over_figure_px']}px（不可恢复，按印刷优先保留）",
           fill=(180, 40, 40), font=f17)
    d.text((20, y + 52), "输出：A4 300dpi PDF（595.2×841.9pt），页数/版式/图位置不变；本阶段不重画图、不重排、不导出 Word",
           fill=(90, 90, 90), font=f17)
    pil.save(path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--out", default=None)
    ap.add_argument("--debug", action="store_true")
    args = ap.parse_args()
    out = args.out or (args.input.rstrip("\\/") + "_clean")
    os.makedirs(out, exist_ok=True)
    dbg = os.path.join(out, "debug") if args.debug else None
    files = sorted([f for f in os.listdir(args.input) if f.lower().endswith((".jpg", ".jpeg", ".png"))])
    rows, deskew_info = [], {}
    for fn in files:
        pid = os.path.splitext(fn)[0]
        rgb = load(os.path.join(args.input, fn))
        warped, info = detect_page(rgb)
        deskew_info[pid] = info
        cleaned, m = clean_page(warped)
        m.update({"id": pid, "deskew": info, "input": fn})
        Image.fromarray(cleaned).save(os.path.join(out, f"{pid}_clean.png"))
        save_pdf(fit_a4_300(cleaned), os.path.join(out, f"{pid}.pdf"))
        compare_image(rgb, cleaned, m, os.path.join(out, f"{pid}_compare.png"), title=pid)
        if dbg:
            os.makedirs(dbg, exist_ok=True)
        rows.append(m)
        print(f"[ok] {pid}: deskew={'off' if info.get('fallback') else info.get('out')} "
              f"color={m['colored_ratio_before']*100:.2f}% black={m['black_pen_ratio']*100:.2f}% "
              f"print_keep={m['print_ink_retention']*100:.2f}% fig={m['figure_protect_ratio']*100:.1f}%")
    json.dump(rows, open(os.path.join(out, "metrics.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    json.dump(deskew_info, open(os.path.join(out, "deskew.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    lines = ["# 试卷清洁模式 · 11 张真机基线（v2.1：摆正/裁边 + 去手写 + 保护掩膜）", "",
             "| 照片 | 摆正 | 彩色笔 | 黑笔/铅笔掩膜 | 印刷保留率 | 图形保护 | 压字/压图残留 |",
             "|---|---|---|---|---|---|---|"]
    for r in rows:
        ds = "off(fallback)" if r["deskew"].get("fallback") else f"{r['deskew']['out'][0]}×{r['deskew']['out'][1]}"
        lines.append(f"| {r['id']} | {ds} | {r['colored_ratio_before']*100:.2f}% | {r['black_pen_ratio']*100:.2f}% | "
                     f"{r['print_ink_retention']*100:.1f}% | {r['figure_protect_ratio']*100:.1f}% | "
                     f"{(r['color_over_print_px']+r['color_over_figure_px'])}px |")
    open(os.path.join(out, "BASELINE_TABLE.md"), "w", encoding="utf-8").write("\n".join(lines) + "\n")
    print(f"\n[done] {len(rows)} 张 → {out}")


if __name__ == "__main__":
    main()
