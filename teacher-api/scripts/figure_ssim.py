#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
节点 5：结构相似度比对（SSIM）+ 差异反馈报告

只用 numpy + Pillow，无 scikit-image 依赖。

用法：
  python3 scripts/figure_ssim.py --a 原图.png --b 生成图.png [--threshold 0.60] [--json out.json]
                                [--write-norm-a a.png] [--write-norm-b b.png]

输出 JSON：
  { ssim, iou, verdict: "PASS"/"REJECT", score: 0-100,
    feedback: [中文差异提示...], cells: [{r,c,zone,delta,kind}], meta:{...} }

设计要点：
  - 先按「墨迹包围盒」裁剪再归一化到同一尺寸：只比结构，不比纸张留白与缩放；
  - SSIM 用 7×7 均匀窗（积分图实现），线稿类图像对窗宽不敏感；
  - 3×3 分区统计墨迹密度差，产出「哪个区域缺线 / 多线」的可执行反馈，
    供节点 2/3 在下一轮修正——不是一句「不像」的玄学评价。
"""
import argparse
import json
import os
import sys

import numpy as np
from PIL import Image

ZONES = [
    ['左上', '上中', '右上'],
    ['左中', '中心', '右中'],
    ['左下', '下中', '右下'],
]


def box_filter(img, win):
    pad = win // 2
    p = np.pad(img, pad, mode='edge')
    c = p.cumsum(0).cumsum(1)
    c = np.pad(c, ((1, 0), (1, 0)), mode='constant')
    s = c[win:, win:] - c[:-win, win:] - c[win:, :-win] + c[:-win, :-win]
    return s / float(win * win)


def ssim(a, b, win=7):
    a = a.astype(np.float64)
    b = b.astype(np.float64)
    mu_a = box_filter(a, win)
    mu_b = box_filter(b, win)
    va = box_filter(a * a, win) - mu_a ** 2
    vb = box_filter(b * b, win) - mu_b ** 2
    cov = box_filter(a * b, win) - mu_a * mu_b
    c1 = (0.01 * 255) ** 2
    c2 = (0.03 * 255) ** 2
    num = (2 * mu_a * mu_b + c1) * (2 * cov + c2)
    den = (mu_a ** 2 + mu_b ** 2 + c1) * (va + vb + c2)
    m = num / np.maximum(den, 1e-9)
    return float(np.clip(m, -1, 1).mean())


def normalize(path, size):
    """裁剪墨迹包围盒 → 灰度 → 统一尺寸。返回 (uint8 数组, meta)"""
    im = Image.open(path)
    if im.mode in ('RGBA', 'LA', 'P'):
        bg = Image.new('RGB', im.size, (255, 255, 255))
        im = im.convert('RGBA')
        bg.paste(im, mask=im.split()[-1])
        im = bg
    g = np.asarray(im.convert('L'), dtype=np.float32)
    ink = 255.0 - g
    mask = ink > 40
    if mask.sum() < 30:
        return None, {'error': '图像几乎空白', 'file': os.path.basename(path)}
    ys, xs = np.where(mask)
    y0, y1, x0, x1 = int(ys.min()), int(ys.max()), int(xs.min()), int(xs.max())
    pad = max(2, int(0.03 * max(y1 - y0, x1 - x0)))
    y0 = max(0, y0 - pad); x0 = max(0, x0 - pad)
    y1 = min(g.shape[0] - 1, y1 + pad); x1 = min(g.shape[1] - 1, x1 + pad)
    crop = g[y0:y1 + 1, x0:x1 + 1]
    crop_img = Image.fromarray(crop.astype(np.uint8)).resize((size, size), Image.LANCZOS)
    arr = np.asarray(crop_img, dtype=np.uint8)
    return arr, {
        'file': os.path.basename(path),
        'bbox': [x0, y0, x1, y1],
        'crop': [int(crop.shape[1]), int(crop.shape[0])],
        'aspect': round(float(crop.shape[1]) / max(1, crop.shape[0]), 3),
    }


def zone_diff(a_ink, b_ink):
    """3×3 分区墨迹密度差（百分比）：正=生成图多线，负=生成图缺线"""
    h, w = a_ink.shape
    out = []
    for r in range(3):
        for c in range(3):
            ys, ye = r * h // 3, (r + 1) * h // 3
            xs, xe = c * w // 3, (c + 1) * w // 3
            da = float(a_ink[ys:ye, xs:xe].mean()) * 100
            db = float(b_ink[ys:ye, xs:xe].mean()) * 100
            out.append({
                'r': r, 'c': c, 'zone': ZONES[r][c],
                'orig': round(da, 1), 'gen': round(db, 1),
                'delta': round(db - da, 1),
                'kind': 'extra' if db - da > 0 else 'missing',
            })
    return out


def best_align(a, b, max_shift=16):
    """
    平移搜索对齐：线稿的包围盒重心极易被标注文字带偏（A1 在左上、B 在正下），
    先做 ±max_shift 的平移搜索，取膨胀 IoU 最大的位移，再在该位移下比对。
    不搜索旋转/缩放——几何体朝向本身就是要判定的内容。
    """
    da = (box_filter(a.astype(np.float32), 5) > 0).astype(np.float32)
    db = (box_filter(b.astype(np.float32), 5) > 0).astype(np.float32)
    best = (-1.0, 0, 0)
    step = max(2, max_shift // 6)
    for dy in range(-max_shift, max_shift + 1, step):
        for dx in range(-max_shift, max_shift + 1, step):
            sb = np.roll(np.roll(db, dy, axis=0), dx, axis=1)
            inter = float((da * sb).sum())
            union = float(((da + sb) > 0).sum())
            iou = inter / union if union > 0 else 0.0
            if iou > best[0]:
                best = (iou, dx, dy)
    _, bx, by = best
    for dy in range(by - step + 1, by + step):
        for dx in range(bx - step + 1, bx + step):
            sb = np.roll(np.roll(db, dy, axis=0), dx, axis=1)
            inter = float((da * sb).sum())
            union = float(((da + sb) > 0).sum())
            iou = inter / union if union > 0 else 0.0
            if iou > best[0]:
                best = (iou, dx, dy)
    iou, bx, by = best
    return iou, bx, by, da, np.roll(np.roll(db, by, axis=0), bx, axis=1)


def distance_map(mask, maxd=26):
    """近似距离变换：多轮 3×3 膨胀，得到每个像素到最近墨迹的像素距离（上限 maxd）"""
    dist = np.full(mask.shape, float(maxd), dtype=np.float32)
    cur = (mask > 0).astype(np.float32)
    dist[cur > 0] = 0.0
    for d in range(1, maxd + 1):
        cur = (box_filter(cur, 3) > 0).astype(np.float32)
        newly = (cur > 0) & (dist > d - 0.5) & (dist >= maxd)
        if newly.any():
            dist[newly] = float(d)
    return dist


def chamfer(ia, ib):
    """
    线稿的标准度量：双向 Chamfer 距离（像素）。
    a→b：原图每条线到生成图最近线的平均距离；b→a 反之。
    取较大者作为「最差方向」，避免用一侧的假重合掩盖另一侧的缺失。
    """
    da = distance_map(ia)
    db = distance_map(ib)
    a2b = float(db[ia > 0].mean()) if ia.sum() > 0 else 999.0
    b2a = float(da[ib > 0].mean()) if ib.sum() > 0 else 999.0
    return a2b, b2a, max(a2b, b2a)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--a', required=True, help='原图')
    ap.add_argument('--b', required=True, help='生成图')
    ap.add_argument('--size', type=int, default=360)
    ap.add_argument('--threshold', type=float, default=0.62)
    ap.add_argument('--max-chamfer', type=float, default=14.0)
    ap.add_argument('--json', default='')
    ap.add_argument('--write-norm-a', default='')
    ap.add_argument('--write-norm-b', default='')
    args = ap.parse_args()

    if not os.path.exists(args.a) or not os.path.exists(args.b):
        print(json.dumps({'error': 'file not found', 'a': args.a, 'b': args.b}, ensure_ascii=False))
        sys.exit(2)

    ga, meta_a = normalize(args.a, args.size)
    gb, meta_b = normalize(args.b, args.size)
    if ga is None or gb is None:
        print(json.dumps({'error': 'empty image', 'meta_a': meta_a, 'meta_b': meta_b}, ensure_ascii=False))
        sys.exit(2)

    if args.write_norm_a:
        Image.fromarray(ga).save(args.write_norm_a)
    if args.write_norm_b:
        Image.fromarray(gb).save(args.write_norm_b)

    ia = (ga < 200).astype(np.float32)
    ib = (gb < 200).astype(np.float32)
    # 线稿必须「先平移对齐再膨胀 IoU」：包围盒重心会被标注文字带偏，
    # 两条 2px 的线偏移 3px 原始 IoU 就归零，直接比会得出无意义的极低分。
    iou, dx, dy, da, db = best_align(ia, ib)
    ib_al = np.roll(np.roll(ib, dy, axis=0), dx, axis=1)
    gb_al = np.roll(np.roll(gb.astype(np.float32), dy, axis=0), dx, axis=1)
    score_ssim = ssim(ga.astype(np.float32), gb_al)
    inter_raw = float((ia * ib_al).sum())
    union_raw = float(((ia + ib_al) > 0).sum())
    iou_raw = inter_raw / union_raw if union_raw > 0 else 0.0

    cells = zone_diff(ia, ib_al)
    a2b, b2a, ch = chamfer(ia, ib_al)
    # 综合判定三件套：
    #   SSIM        —— 整体灰度结构（抗抗锯齿/线宽差异）
    #   Chamfer     —— 线到线的真实几何偏离（像素），比 IoU 更能描述「哪条棱画歪了」
    #   分区密度差  —— 定位「哪一块缺线/多线」，作为回灌反馈
    score = max(0.0, min(100.0, (1.0 - ch / 26.0) * 100.0))
    verdict = 'PASS' if (score_ssim >= args.threshold and ch <= args.max_chamfer) else 'REJECT'

    worst = sorted(cells, key=lambda c: -abs(c['delta']))[:3]
    feedback = []
    for c in worst:
        if abs(c['delta']) < 6:
            continue
        if c['kind'] == 'missing':
            feedback.append(f"{c['zone']}区域缺线：原图墨迹密度 {c['orig']}，生成图仅 {c['gen']}（可能缺少该区域的顶点/棱，或该放的边没放）")
        else:
            feedback.append(f"{c['zone']}区域多线：原图 {c['orig']}，生成图 {c['gen']}（可能有多余线段/标注重叠，或虚实线画反导致重合）")
    if meta_a['aspect'] and meta_b['aspect']:
        ratio = meta_b['aspect'] / max(1e-6, meta_a['aspect'])
        if ratio > 1.35 or ratio < 0.74:
            feedback.append(
                f"整体长宽比偏离：原图 {meta_a['aspect']}，生成图 {meta_b['aspect']}"
                f"（{ratio:.2f}×）——检查坐标系方向/顶点深度分配，可能把某个面画到了错误的一侧"
            )
    if not feedback:
        feedback.append('结构基本一致，仅有细节线宽/抗锯齿差异' if verdict == 'PASS' else '差异分散，建议核对顶点相对位置与虚实线归属')

    result = {
        'ssim': round(score_ssim, 4),
        'iou': round(iou, 4),
        'iou_raw': round(iou_raw, 4),
        'chamfer': round(ch, 2),
        'chamfer_a2b': round(a2b, 2),
        'chamfer_b2a': round(b2a, 2),
        'score': round(score, 1),
        'verdict': verdict,
        'align': [dx, dy],
        'threshold': args.threshold,
        'max_chamfer': args.max_chamfer,
        'feedback': feedback,
        'cells': cells,
        'meta_a': meta_a,
        'meta_b': meta_b,
    }
    text = json.dumps(result, ensure_ascii=False, indent=1)
    if args.json:
        with open(args.json, 'w', encoding='utf-8') as f:
            f.write(text)
    print(text)


if __name__ == '__main__':
    main()
