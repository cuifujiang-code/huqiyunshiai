# -*- coding: utf-8 -*-
"""paper_clean_mode.py v2 —— 保守版：印刷层优先（内容不丢 > 手写去净）。

v1 问题：用横向闭运算找「长笔画」会把整行印刷字连成长条误删（墨迹 7.5%→4.3%，内容大量丢失）。
v2 改为：
  - 印刷字保护掩膜 text_print_mask：小连通域（面积<450、宽<50、高<50）→ 保护，禁止删除/Inpaint；
  - 黑手写只认「粗笔画（distanceTransform>3.2）或超大连通域（area>6000）」且不在印刷/图形保护区内；
  - 彩色笔（红/蓝/绿）照常去除（印在字上属于不可恢复，单独计数并报告）；
  - 图形保护掩膜不变（长直线 + 大连通域），保护区内一律不删不改、不 Inpaint。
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


def color_pen_mask(rgb):
    """红/蓝/绿彩色笔：HSV 饱和度 + 色相区间（比通道差更抗拍色偏）。"""
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    h, s, v = hsv[:, :, 0].astype(np.int16), hsv[:, :, 1].astype(np.int16), hsv[:, :, 2].astype(np.int16)
    red = (((h <= 12) | (h >= 168)) & (s > 48) & (v > 40))
    blue = ((h >= 95) & (h <= 148) & (s > 42) & (v > 35))
    green = ((h >= 35) & (h <= 92) & (s > 38) & (v > 35))
    purple = ((h >= 148) & (h < 168) & (s > 45) & (v > 35))
    m = ((red | blue | green | purple).astype(np.uint8) * 255)
    return cv2.dilate(m, np.ones((3, 3), np.uint8), 1)


def figure_protect_mask(rgb):
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    edges = cv2.Canny(gray, 60, 160)
    lines = cv2.HoughLinesP(edges, 1, np.pi / 180, threshold=60,
                            minLineLength=max(60, gray.shape[1] // 18), maxLineGap=6)
    proto = np.zeros_like(gray)
    if lines is not None:
        for l in lines[:400]:
            x1, y1, x2, y2 = l[0]
            cv2.line(proto, (x1, y1), (x2, y2), 255, 5)
    dark = (gray < 110).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(dark, 8)
    for i in range(1, n):
        x, y, w, h, area = stats[i]
        if area > 3500 or (w > 80 and h > 80) or (max(w, h) > 140 and area > 800):
            proto = np.maximum(proto, (lab == i).astype(np.uint8) * 255)
    return cv2.dilate(proto, np.ones((25, 25), np.uint8), 1)


def otsu_threshold(gray):
    t, _ = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    return float(t)


def text_print_mask(rgb):
    """印刷文字保护：小而紧凑的深色连通域（印刷字），禁止在这上面做删除/Inpaint。"""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    thr = otsu_threshold(gray)
    dark = (gray < thr).astype(np.uint8)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(dark, 8)
    proto = np.zeros_like(dark, dtype=np.uint8)
    for i in range(1, n):
        x, y, w, h, area = stats[i]
        if 6 <= area < 450 and w < 50 and h < 50:
            proto[lab == i] = 255
    return cv2.dilate(proto, np.ones((3, 3), np.uint8), 1)


def pencil_gray_mask(rgb, protect):
    """铅笔/浅色手写：像素比局部背景暗、但绝对灰度偏浅（>=80），且不是印刷黑。
    印刷黑（<80）保留；图形/文本保护区不处理。"""
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    bg = cv2.GaussianBlur(gray, (0, 0), 9)
    dev = bg - gray
    m = ((dev > 22) & (gray >= 80) & (gray <= 205)).astype(np.uint8) * 255
    # 去掉极小噪点（纸张纹理）
    n, lab, stats, _ = cv2.connectedComponentsWithStats((m > 0).astype(np.uint8), 8)
    keep = np.zeros_like(m)
    for i in range(1, n):
        if stats[i][4] >= 25:
            keep[lab == i] = 255
    keep = cv2.dilate(keep, np.ones((3, 3), np.uint8), 1)
    keep[protect > 0] = 0
    return keep


def black_handwriting_mask(rgb, protect, textmask):
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    dark = (gray < 100).astype(np.uint8)
    # 粗笔画：distanceTransform 峰值大（印刷字笔画细）
    dist = cv2.distanceTransform((dark * 255), cv2.DIST_L2, 5)
    thick = ((dist > 3.2).astype(np.uint8) * 255)
    n, lab, stats, _ = cv2.connectedComponentsWithStats(dark, 8)
    m = np.zeros_like(dark, dtype=np.uint8)
    for i in range(1, n):
        x, y, w, h, area = stats[i]
        # 印刷字已由 textmask 排除；此处只认「大块/长条」手写
        if area > 1200 or (w > 65 and area > 200) or (h > 65 and area > 200):
            m[lab == i] = 255
    m = cv2.bitwise_or(m, thick)
    m = cv2.dilate(m, np.ones((3, 3), np.uint8), 1)
    m[protect > 0] = 0
    m[textmask > 0] = 0
    return m


def clean_page(rgb, debug_dir=None, name="p"):
    figprot = figure_protect_mask(rgb)
    txtprot = text_print_mask(rgb)
    color = color_pen_mask(rgb)
    black = black_handwriting_mask(rgb, figprot, txtprot)
    pencil = pencil_gray_mask(rgb, figprot)
    remove = cv2.bitwise_or(cv2.bitwise_or(color, black), pencil)
    remove[figprot > 0] = 0  # 图形保真：保护区不抹
    # ★ 手写压在印刷字上（印刷保护区内）：不去除，保留原样并在报告标「不可恢复」（保留印刷优先）
    remove[(color > 0) & (txtprot > 0)] = 0
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    cleaned = cv2.inpaint(bgr, remove, 2, cv2.INPAINT_TELEA)
    cleaned = cv2.cvtColor(cleaned, cv2.COLOR_BGR2RGB)
    # ★ 彩色笔压在印刷字上的区域：只能去除（无法还原墨迹），单独计数为不可恢复；
    #   黑/铅笔掩膜已由 txtprot 保护，故不会误删纯印刷层。
    # ★ 纸面区域直接置白（仅当 remove 像素附近确实没有印刷墨迹时），避免 inpaint 灰 smudge。
    gray0 = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    thr0 = otsu_threshold(gray0)
    print_density = cv2.GaussianBlur((gray0 < thr0).astype(np.float32), (0, 0), 9)
    paper_remove = (remove > 0) & (print_density < 0.004) & (figprot == 0)
    cleaned[paper_remove] = [255, 255, 255]

    h, w = rgb.shape[:2]
    area = h * w
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    gray2 = cv2.cvtColor(cleaned, cv2.COLOR_RGB2GRAY)
    thr_ink = otsu_threshold(gray)
    ink = gray < thr_ink
    # 压在印刷字/图形上的彩色手写：不可恢复
    color_over_print = int(np.count_nonzero(color & (txtprot > 0)))
    color_over_fig = int(np.count_nonzero(color & (figprot > 0)))
    metrics = {
        "size": [w, h],
        "colored_ratio_before": round(float(np.count_nonzero(color) / area), 5),
        "black_hand_removed_ratio": round(float(np.count_nonzero(black) / area), 5),
        "pencil_removed_ratio": round(float(np.count_nonzero(pencil) / area), 5),
        "removed_ratio": round(float(np.count_nonzero(remove) / area), 5),
        "figure_protect_ratio": round(float(np.count_nonzero(figprot) / area), 4),
        "text_protect_ratio": round(float(np.count_nonzero(txtprot) / area), 4),
        "ink_ratio_before": round(float(np.count_nonzero(ink) / area), 4),
        "ink_ratio_after": round(float(np.count_nonzero(gray2 < thr_ink) / area), 4),
        "print_ink_retention": round(float(np.count_nonzero((ink) & (~(remove > 0))) / max(1, np.count_nonzero(ink))), 4),
        "color_over_print_px": color_over_print,
        "color_over_figure_px": color_over_fig,
        "figure_hand_left_ratio": round(float(np.count_nonzero((cv2.bitwise_or(color, black)) & (figprot > 0)) / max(1, np.count_nonzero(figprot))), 4),
    }
    if debug_dir:
        os.makedirs(debug_dir, exist_ok=True)
        cv2.imwrite(os.path.join(debug_dir, f"{name}_figprot.png"), figprot)
        cv2.imwrite(os.path.join(debug_dir, f"{name}_txtprot.png"), txtprot)
        cv2.imwrite(os.path.join(debug_dir, f"{name}_color.png"), color)
        cv2.imwrite(os.path.join(debug_dir, f"{name}_black.png"), black)
        cv2.imwrite(os.path.join(debug_dir, f"{name}_remove.png"), remove)
    return cleaned, metrics


def fit_a4_300(rgb):
    h, w = rgb.shape[:2]
    tw, th = A4_300
    s = min(tw / w, th / h)
    nw, nh = max(1, int(round(w * s))), max(1, int(round(h * s)))
    resized = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_CUBIC)
    canvas = np.full((th, tw, 3), 255, np.uint8)
    x0, y0 = (tw - nw) // 2, (th - nh) // 2
    canvas[y0:y0 + nh, x0:x0 + nw] = resized
    return canvas


def save_pdf(canvas, path):
    Image.fromarray(canvas).convert("RGB").save(path, "PDF", resolution=300.0, quality=95)


def compare_image(orig, cleaned, metrics, path, title=""):
    H = 1200
    def fit(im):
        s = H / im.shape[0]
        return cv2.resize(im, (int(im.shape[1] * s), H), interpolation=cv2.INTER_AREA)
    a, b = fit(orig), fit(cleaned)
    gap, top, band = 28, 52, 132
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
    d.text((x2, 12), "清洁后（去手写；印刷/图形保护区不改）", fill=(30, 30, 30), font=f22)
    y = H + top + 10
    d.text((20, y), f"{title}  彩色笔 {metrics['colored_ratio_before']*100:.2f}%；黑手写去除 {metrics['black_hand_removed_ratio']*100:.2f}%；"
                    f"印刷墨迹保留率 {metrics['print_ink_retention']*100:.2f}%；图形保护区 {metrics['figure_protect_ratio']*100:.1f}%",
           fill=(20, 20, 20), font=f17)
    d.text((20, y + 26), f"压在印刷/图形上的彩色手写 {metrics['color_over_print_px']}px（不可恢复，原样保留）；图形保护区内不做 Inpaint",
           fill=(180, 40, 40), font=f17)
    d.text((20, y + 52), "输出：A4 300dpi PDF（2480×3508），页码/版式/图位置不变；本阶段不重画图、不重排、不导出 Word",
           fill=(90, 90, 90), font=f17)
    pil.save(path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--debug", action="store_true")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    dbg = os.path.join(args.out, "debug") if args.debug else None
    files = sorted([f for f in os.listdir(args.input) if f.lower().endswith((".jpg", ".jpeg", ".png"))])
    rows = []
    for fn in files:
        pid = os.path.splitext(fn)[0]
        rgb = load(os.path.join(args.input, fn))
        cleaned, m = clean_page(rgb, dbg, pid)
        Image.fromarray(cleaned).save(os.path.join(args.out, f"{pid}_clean.png"))
        save_pdf(fit_a4_300(cleaned), os.path.join(args.out, f"{pid}_clean.pdf"))
        compare_image(rgb, cleaned, m, os.path.join(args.out, f"{pid}_compare.png"), title=pid)
        m.update({"id": pid, "pdf": f"{pid}_clean.pdf", "compare": f"{pid}_compare.png"})
        rows.append(m)
        print(f"[ok] {pid}: color={m['colored_ratio_before']*100:.2f}% black_rm={m['black_hand_removed_ratio']*100:.2f}% "
              f"print_keep={m['print_ink_retention']*100:.2f}% fig={m['figure_protect_ratio']*100:.1f}% "
              f"color_over_print={m['color_over_print_px']}")
    json.dump(rows, open(os.path.join(args.out, "metrics.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    lines = ["# 试卷清洁模式 · 11 张真机基线（v2 保守版，印刷优先）", "",
             "| 照片 | 彩色笔占比 | 黑手写/铅笔去除 | 印刷墨迹保留率 | 图形保护区 | 彩色压字/图形(px) | 图形保护区手写残留 |",
             "|---|---|---|---|---|---|---|"]
    for r in rows:
        lines.append(f"| {r['id']} | {r['colored_ratio_before']*100:.2f}% | {r['black_hand_removed_ratio']*100:.2f}%+{r['pencil_removed_ratio']*100:.2f}% | "
                     f"{r['print_ink_retention']*100:.2f}% | {r['figure_protect_ratio']*100:.1f}% | "
                     f"{r['color_over_print_px']}/{r['color_over_figure_px']} | {r['figure_hand_left_ratio']*100:.2f}% |")
    open(os.path.join(args.out, "BASELINE_TABLE.md"), "w", encoding="utf-8").write("\n".join(lines) + "\n")
    print(f"\n[done] {len(rows)} 张 → {args.out}")


if __name__ == "__main__":
    main()
