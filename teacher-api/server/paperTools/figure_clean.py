# -*- coding: utf-8 -*-
"""
figure_clean.py —— 试卷配图「去手写 + 印刷级提纯」引擎
=====================================================
场景：老师用手机拍一张**已被学生做过**的试卷，系统裁出其中的几何图，
      必须洗掉蓝笔/红笔手写与批改，同时**几何位置零位移**（1:1 保真），
      输出可直接印刷的纯黑白线条图。

算法链路（每一步都可解释、确定性、无 AI 幻觉）：
  1. 彩色笔迹掩膜 —— 通道差 + HSV 双判据（蓝/红/绿/紫笔）
  2. inpaint 修复   —— 手写压在图形边线上时，用邻域像素把它补回来，
                       而不是简单洗白（洗白会把边线打断）
  3. 光照归一化     —— 大核背景估计，把欠曝/阴影的灰底拉回纯白
  4. 自适应二值化   —— 局部阈值，浅灰印刷线也能被完整提取
  5. 连通域去噪     —— 只删孤立小白点，任何有笔画形态的连通域都保留
  6. 闭运算桥接     —— 补齐二值化产生的 1~2px 断口
  7. 等比放大       —— 只做等比缩放，宽高比误差 0

stdin : JSON {image: dataURL|base64|path, mode: 'light'|'standard'|'strong',
              scale: 目标宽度(默认900), debug: bool}
stdout: JSON {ok, image, width, height, stats}
"""
import sys
import json
import base64
import numpy as np
import cv2


# ─────────────────────────── 编解码 ───────────────────────────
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


# ─────────────────────── 1. 彩色手写掩膜 ───────────────────────
def colored_pen_mask(bgr):
    """彩色手写/批改笔迹掩膜。

    只用 HSV 饱和度会漏检（手机拍照会把蓝笔冲淡成低饱和灰蓝），
    这里补上「通道差」判据：蓝笔 B-R 大、红笔 R-G/B 大，物理上比饱和度更灵敏。
    印刷体是中性黑（B≈G≈R），天然不会被误判。
    """
    b, g, r = [c.astype(np.int16) for c in cv2.split(bgr)]

    blue = (b - r > 20) & (b > 55) & (b - g > 8)
    red = (r - g > 24) & (r - b > 24) & (r > 85)
    green = (g - r > 20) & (g - b > 8) & (g > 55)
    purple = (b - g > 20) & (r - g > 14) & (b > 55)
    # 黄/橙荧光笔：R、G 都显著高于 B
    yellow = (r - b > 28) & (g - b > 20) & (r > 110)

    diff_mask = blue | red | green | purple | yellow

    # HSV 高饱和兜底（覆盖大面积涂改）
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    _h, s, v = cv2.split(hsv)
    sat_mask = (s.astype(np.int16) > 88) & (v > 45)

    mask = ((diff_mask | sat_mask)).astype(np.uint8) * 255
    # 膨胀在 clean_figure 里按「彩色笔比例」自适应（大块涂改用 5x5，轻微笔迹 3x3）
    return mask


# ─────────────────── 2. 背景估计与光照归一化 ───────────────────
def normalize_light(gray):
    """用大核闭运算估计纸张背景（闭运算会把细线条填掉，只剩背景），
    再做除法归一化：欠曝的灰底被拉回 255，印刷线条的相对对比被保留并放大。"""
    h, w = gray.shape[:2]
    k = max(15, (min(h, w) // 8) | 1)
    ker = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    bg = cv2.morphologyEx(gray, cv2.MORPH_CLOSE, ker)
    bg = cv2.GaussianBlur(bg, (0, 0), max(1.0, k / 5.0))
    return np.clip(gray.astype(np.float32) / np.maximum(bg, 1) * 255.0, 0, 255).astype(np.uint8)


# ───────────────── 3. 墨迹分层（印刷层 vs 手写层） ─────────────────
def stratify_ink(norm):
    """用双 Otsu 把墨迹分成两层，返回 (背景阈值, 深墨阈值)。

    典型拍照卷：印刷线条是淡灰（学生做过的卷子常被复印得发灰），
    学生手写用签字笔/圆珠笔，反而更黑。此时「深墨 = 手写」，
    只保留浅墨层就能滤掉手写。
    """
    t_bg, _ = cv2.threshold(norm, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    ink_vals = norm[norm < t_bg]
    if ink_vals.size < 300:
        return int(t_bg), None
    t_ink, _ = cv2.threshold(ink_vals.reshape(-1, 1), 0, 255,
                             cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    return int(t_bg), int(t_ink)


def skeleton_length(ink):
    """骨架像素数 ≈ 线条总长度，用来判断「滤掉深墨后结构是否还在」。"""
    try:
        sk = cv2.ximgproc.thinning(ink)
        return int((sk > 0).sum())
    except Exception:
        return int((ink > 0).sum()) // 2


def choose_ink_mask(norm, base_ink):
    """决定用「全墨」还是「只留印刷层」。

    判据：只留浅墨后，骨架长度若仍保留 ≥82%，说明主要线条没丢，
    被滤掉的只是碎块/曲线 → 判定为手写，采用浅墨版。
    否则说明深墨就是印刷主体（正常黑白卷），保留全墨。
    """
    t_bg, t_ink = stratify_ink(norm)
    if t_ink is None or (t_bg - t_ink) < 26:
        return base_ink, {'inkLayer': 'full', 'reason': 'no-distinct-layer'}
    light = ((norm >= t_ink) & (norm < t_bg)).astype(np.uint8) * 255
    light = cv2.morphologyEx(light, cv2.MORPH_CLOSE, np.ones((2, 2), np.uint8), 1)

    len_base = skeleton_length(base_ink)
    len_light = skeleton_length(light)
    keep = len_light / max(1, len_base)
    info = {'inkLayer': 'full', 'layerSplit': [t_ink, t_bg], 'skeletonKeep': round(keep, 3)}
    # 浅墨版必须同时满足：结构保留足够 + 墨量明显减少（确实删掉了东西）
    # ★ 2026-12-04 修复：keep 可能 >1 —— 当浅墨层是「粗笔画的描边环」时，
    #   环的骨架长度是实心笔画骨架的 ~2 倍（空心化），此时绝不能选 print-only，
    #   否则会把印刷粗线洗成空心轮廓（线上 cv2-contrib thinning 下实测 keep=1.874）。
    #   要求 0.82 <= keep <= 1.15：保留足够结构且骨架没有被「撑大」。
    hollow_risk = keep > 1.15
    area_ratio = (light > 0).sum() / max(1, (base_ink > 0).sum())
    if (not hollow_risk) and keep >= 0.82 and 0.12 <= area_ratio <= 0.92:
        info['inkLayer'] = 'print-only'
        return light, info
    if hollow_risk:
        info['hollowingDetected'] = True
    return base_ink, info


# ───────────────────── 4. 连通域去噪 ─────────────────────
def drop_specks(ink, min_px):
    n, labels, stats, _ = cv2.connectedComponentsWithStats((ink > 0).astype(np.uint8), 8)
    keep = np.zeros_like(ink)
    removed = 0
    for i in range(1, n):
        if int(stats[i, cv2.CC_STAT_AREA]) < min_px:
            removed += 1
            continue
        keep[labels == i] = 255
    return keep, removed


# ───────────────────── 4. 等比放大 ─────────────────────
def upscale(ink, min_width=900, max_scale=4.0):
    """二值掩膜等比放大。先 CUBIC 放大再重新二值化 → 边缘锐利、无灰糊。
    1:1 铁律：只允许等比缩放，绝不拉伸。"""
    h, w = ink.shape[:2]
    if w >= min_width:
        return ink, 1.0
    scale = min(max_scale, min_width / float(w))
    if scale <= 1.01:
        return ink, 1.0
    nw, nh = int(round(w * scale)), int(round(h * scale))
    big = cv2.resize(255 - ink, (nw, nh), interpolation=cv2.INTER_CUBIC)
    _, big = cv2.threshold(big, 190, 255, cv2.THRESH_BINARY)
    return 255 - big, round(scale, 3)


# ───────────────────── 主流程 ─────────────────────
def clean_figure(bgr, mode='standard', target_width=900):
    h, w = bgr.shape[:2]
    stats = {'src_width': w, 'src_height': h, 'mode': mode}

    # 1) 彩色笔迹掩膜 + inpaint 修复
    #    ★ 2026-12-04：红笔是「覆盖层」——必须吃干净（残影会污染 1:1 比对）。
    #      实测：5x5 膨胀 + inpaint radius=4 比 3x3/3 明显更好（拍图裁切 chamfer 4.4→0.7px），
    #      无红笔的干净图行为不变。
    mask = colored_pen_mask(bgr)
    stats['colored_pen_px'] = int((mask > 0).sum())
    stats['colored_pen_ratio'] = round(stats['colored_pen_px'] / max(1, h * w), 4)
    if stats['colored_pen_ratio'] >= 0.005:
        ker = 5
        repair_radius = 4
    else:
        ker = 3
        repair_radius = 3
    if stats['colored_pen_px'] > 0:
        mask = cv2.dilate(mask, np.ones((ker, ker), np.uint8), iterations=1)
    stats['pen_dilate_kernel'] = ker
    stats['pen_repair_radius'] = repair_radius
    repaired = cv2.inpaint(bgr, mask, repair_radius, cv2.INPAINT_TELEA)

    # 2) 灰度 + 光照归一化
    gray = cv2.cvtColor(repaired, cv2.COLOR_BGR2GRAY)
    norm = normalize_light(gray)

    # 3) 自适应二值化
    #    blockSize 与图幅成正比（笔画宽度的 6~10 倍最佳），C 值控制「多暗才算墨」
    preset = {'light': (0.055, 6), 'standard': (0.09, 9), 'strong': (0.12, 12)}
    ratio, cval = preset.get(mode, preset['standard'])
    block = int(min(h, w) * ratio) | 1
    block = max(15, min(51, block))
    ink = cv2.adaptiveThreshold(
        norm, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, block, cval)
    stats['block_size'] = block
    stats['c_value'] = cval

    # 3.5) 墨迹分层：手写比印刷更黑时，只保留印刷层
    if mode != 'light':  # light 模式最保守，不分层，保留全部墨迹
        ink, layer_info = choose_ink_mask(norm, ink)
        stats.update(layer_info)

    # 4) 去孤立噪点（面积阈值按图幅缩放，避免小图上误删顶点圆点）
    ink, dropped = drop_specks(ink, max(8, int(h * w * 0.00002)))
    stats['specks_removed'] = dropped

    # 5) 闭运算桥接断口（2x2 足够，过大反而把间距近的线粘连）
    ink = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, np.ones((2, 2), np.uint8), iterations=1)

    # 6) 等比放大
    ink, scale = upscale(ink, min_width=target_width)
    stats['scale'] = scale
    stats['ink_ratio'] = round(float((ink > 0).sum()) / max(1, ink.size), 4)

    out = cv2.cvtColor(255 - ink, cv2.COLOR_GRAY2BGR)
    stats['width'], stats['height'] = out.shape[1], out.shape[0]
    return out, stats


def main():
    try:
        payload = json.loads(sys.stdin.read() or '{}')
    except Exception as e:
        print(json.dumps({'ok': False, 'error': f'JSON 解析失败: {e}'}))
        return
    try:
        bgr = _decode(payload.get('image'))
        out, stats = clean_figure(
            bgr,
            mode=str(payload.get('mode') or 'standard'),
            target_width=int(payload.get('scale') or 900),
        )
        print(json.dumps({'ok': True, 'image': _encode(out),
                          'width': out.shape[1], 'height': out.shape[0],
                          'stats': stats}, ensure_ascii=False))
    except Exception as e:
        print(json.dumps({'ok': False, 'error': str(e)}))


if __name__ == '__main__':
    main()
