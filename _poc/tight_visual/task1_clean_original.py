# -*- coding: utf-8 -*-
"""
【任务一 · 原图无损清洗引擎】
战略：原图即真相。不做任何几何变换，只做极轻量二值化清洗。
  grayscale -> adaptive threshold -> 孤立小连通域(噪点)去除 -> 线条加深
输出：纯黑白底图，尺寸/比例/拓扑 100% 与卷面原图一致，可直接作为 Word/PDF 题干配图。
"""
import cv2
import numpy as np
from PIL import Image, ImageDraw

IMG = r'C:\Users\Administrator\WorkBuddy\2026-10-31-00-22-54\_temp\img_samples\before_after.png'
OUT = r'E:\华祺云师AI\_poc\tight_visual\out'
CROP = (4, 42, 303, 322)


def load_crop():
    bgr = cv2.imread(IMG, cv2.IMREAD_COLOR)
    x0, y0, x1, y1 = CROP
    return bgr[y0:y1, x0:x1]


def save_img(path, arr):
    """cv2.imwrite 在中文路径静默失败：imencode + tofile"""
    ok, buf = cv2.imencode('.png', arr)
    if not ok:
        raise RuntimeError(f'imencode failed: {path}')
    buf.tofile(path)


def clean(bgr, C=7, block=31, min_area=5, thicken=1, debug=False):
    """
    返回 (clean_bgr, ink_mask)
      clean_bgr : 白底黑线，可直接打印
      ink_mask  : 255=墨迹（线条/字母），用于后续 CV 提点与叠加
    """
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)

    # 1) 自适应二值化：暗线 -> 白(255)，背景 -> 黑(0)
    bw = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                               cv2.THRESH_BINARY_INV, blockSize=block, C=C)

    # 2) bw 本身即 255=墨迹（THRESH_BINARY_INV），直接作为 ink 掩码
    ink = bw.copy()

    # 3) 去除孤立小黑点：只删面积/跨度都极小的连通域，保留字母与虚线段
    n, labels, stats, _ = cv2.connectedComponentsWithStats((ink > 0).astype(np.uint8), 8)
    removed = 0
    for i in range(1, n):
        area = int(stats[i, cv2.CC_STAT_AREA])
        w = int(stats[i, cv2.CC_STAT_WIDTH])
        h = int(stats[i, cv2.CC_STAT_HEIGHT])
        if area < min_area or (w <= 2 and h <= 2):
            ink[labels == i] = 0
            removed += 1

    # 4) 线条加深：极轻 2x2 膨胀，把 1px 灰断线补成 2px 纯黑（不改变几何位置）
    if thicken:
        k = cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2))
        ink = cv2.dilate(ink, k, iterations=1)

    clean_bgr = cv2.cvtColor(255 - ink, cv2.COLOR_GRAY2BGR)
    if debug:
        print(f'[clean] C={C} block={block} min_area={min_area} thicken={thicken} '
              f'-> 删除噪点连通域 {removed}/{n-1}')
    return clean_bgr, ink


def metrics(before_bgr, after_ink, verts):
    """几何不变性量化：
       ① 尺寸完全一致
       ② 墨迹像素重合率（清洗前后同一笔画的位置重合度）
       ③ 六个 CV 顶点 9x9 邻域墨迹质心漂移（拓扑/比例是否位移）
    """
    hb, wb = before_bgr.shape[:2]
    ha, wa = after_ink.shape[:2]
    gray = cv2.cvtColor(before_bgr, cv2.COLOR_BGR2GRAY)
    orig_ink = (gray < 200).astype(np.uint8) * 255
    k = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
    orig_d = cv2.dilate(orig_ink, k) > 0
    clean_d = cv2.dilate(after_ink, k) > 0
    recall = float((orig_d & clean_d).sum()) / max(1, int((clean_d).sum()))
    precision = float((orig_d & clean_d).sum()) / max(1, int((orig_d).sum()))

    drifts = []
    for v in verts:
        x, y = int(round(v['x'])), int(round(v['y']))
        r = 5
        y0, y1 = max(0, y - r), min(ha, y + r + 1)
        x0, x1 = max(0, x - r), min(wa, x + r + 1)
        def centroid(mask):
            ys, xs = np.nonzero(mask[y0:y1, x0:x1])
            if len(xs) == 0:
                return None
            w = mask[y0:y1, x0:x1][ys, xs].astype(float)
            return (float((xs * w).sum() / w.sum()), float((ys * w).sum() / w.sum()))
        ca, cb = centroid(orig_ink), centroid(after_ink)
        if ca and cb:
            drifts.append(float(np.hypot(ca[0] - cb[0], ca[1] - cb[1])))
    print(f'[metrics] size {wb}x{hb} -> {wa}x{ha}  same={wb == wa and hb == ha}')
    print(f'[metrics] ink overlap recall={recall:.4f} precision={precision:.4f}')
    print(f'[metrics] vertex centroid drift: max={max(drifts):.3f}px '
          f'mean={np.mean(drifts):.3f}px  (6 vertices)')
    return {'size_same': wb == wa and hb == ha, 'recall': recall,
            'precision': precision, 'max_drift': max(drifts)}


if __name__ == '__main__':
    bgr = load_crop()
    H, W = bgr.shape[:2]
    print(f'[load] crop = {W}x{H}')

    # 生成参数对照网格，便于挑选最保真的清洗档位
    variants = []
    for C in (5, 7, 9, 11):
        out, ink = clean(bgr, C=C, thicken=1)
        variants.append((f'C={C},thick=1', out))

    cell_w, cell_h = W + 20, H + 44
    sheet = Image.new('RGB', (cell_w * 2, cell_h * 3), 'white')
    d = ImageDraw.Draw(sheet)
    sheet.paste(Image.fromarray(cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)), (10, 30))
    d.text((10, 8), 'ORIGINAL (untouched crop)', fill='black')
    for i, (label, arr) in enumerate(variants):
        r, c = divmod(i + 1, 2)
        x, y = c * cell_w + 10, r * cell_h + 30
        sheet.paste(Image.fromarray(cv2.cvtColor(arr, cv2.COLOR_BGR2RGB)), (x, y))
        d.text((x, y - 22), label, fill='black')
    sheet.save(f'{OUT}/task1_clean_variants.png')

    # 定稿：C=7 + 2x2 加深 + 5px 噪点过滤
    final, ink = clean(bgr, C=7, thicken=1, debug=True)
    save_img(f'{OUT}/task1_clean_final.png', final)
    save_img(f'{OUT}/task1_ink_mask.png', ink)

    # 几何不变性量化（原始卷面 vs 清洗后墨迹）
    import json
    verts = json.load(open(f'{OUT}/step4_cv_vertices.json', encoding='utf-8'))['vertices']
    m = metrics(bgr, ink, verts)
    json.dump(m, open(f'{OUT}/task1_clean_metrics.json', 'w', encoding='utf-8'),
              ensure_ascii=False, indent=2)
    print('[saved] task1_clean_final.png / task1_ink_mask.png / task1_clean_variants.png')
