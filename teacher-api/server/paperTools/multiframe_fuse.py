# -*- coding: utf-8 -*-
"""
multiframe_fuse.py —— 试卷照片「多帧融合」
========================================
场景：老师对着同一页连拍 2~3 张（手抖、反光、对焦不稳），
      系统要自动认出「哪几张是同一页」，再从中选出/融合出最清晰的一帧。

做法（确定性、无 AI 幻觉）：
  1. 每张缩到 9×8 灰度算 dHash（感知哈希），汉明距离 ≤ 阈值判为同一页；
  2. 组内用 Laplacian 方差衡量清晰度（对焦越准，高频细节越多，方差越大）；
  3. 尺寸一致且无错位的组，做多帧中值融合（去噪、去反光、保留细节）；
     否则退化为「选最清晰的一张」。

stdin : JSON {images:[{base64,name}], groupThreshold?:12, fuse?:true}
stdout: JSON {ok, pages:[{base64,name,frames,sharpness,method,groupSize}], groups:[[i..]]}
"""
import sys
import json
import base64
import numpy as np
import cv2


def _decode(src):
    s = str(src or '')
    if s.startswith('data:'):
        s = s.split(',', 1)[-1]
    raw = base64.b64decode(s, validate=False)
    return cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)


def _dhash(gray):
    """感知哈希：17×16 相邻像素比较 → 256bit。
    64bit 版对「试卷」这种版式高度相似的图区分度不够（实测把 4 个不同页判成同一页），
    升到 256bit 后对不同题目布局明显更敏感。"""
    r = cv2.resize(gray, (17, 16), interpolation=cv2.INTER_AREA)
    bits = 0
    for row in (r[:, 1:] > r[:, :-1]).flatten():
        bits = (bits << 1) | int(row)
    return bits


def _hamming(a, b):
    return bin(a ^ b).count('1')


def _sharpness(gray):
    """Laplacian 方差：对焦越准越大。先归一化尺寸，避免大图天然占优。"""
    g = cv2.resize(gray, (512, 512), interpolation=cv2.INTER_AREA)
    return float(cv2.Laplacian(g, cv2.CV_64F).var())


def _align_offset(ref_gray, mov_gray):
    """用相位相关估计平移量，偏移过大就不融合（防止把两页糊在一起）。"""
    try:
        a = np.float32(cv2.resize(ref_gray, (256, 256)))
        b = np.float32(cv2.resize(mov_gray, (256, 256)))
        (dx, dy), _ = cv2.phaseCorrelate(a, b)
        return dx, dy
    except Exception:
        return 999.0, 999.0


def _median_fuse(imgs):
    """多帧中值融合：对反光/手抖噪声极稳，且不会像平均那样发虚。"""
    h = min(i.shape[0] for i in imgs)
    w = min(i.shape[1] for i in imgs)
    stack = np.stack([cv2.resize(i, (w, h), interpolation=cv2.INTER_AREA) for i in imgs], axis=0)
    return np.median(stack, axis=0).astype(np.uint8)


def _encode(bgr):
    ok, buf = cv2.imencode('.jpg', bgr, [cv2.IMWRITE_JPEG_QUALITY, 94])
    return base64.b64encode(buf.tobytes()).decode('ascii')


def main():
    try:
        payload = json.loads(sys.stdin.read() or '{}')
    except Exception as e:
        print(json.dumps({'ok': False, 'error': f'JSON 解析失败: {e}'}))
        return

    items = payload.get('images') or []
    if not items:
        print(json.dumps({'ok': False, 'error': '没有图片'}))
        return

    thr = int(payload.get('groupThreshold') or 22)   # 256bit 下约 8.6%
    do_fuse = payload.get('fuse') is not False

    decoded = []
    for it in items:
        img = None
        try:
            img = _decode(it.get('base64'))
        except Exception:
            img = None
        if img is None:
            continue
        gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        decoded.append({
            'img': img, 'gray': gray,
            'hash': _dhash(gray),
            'sharp': _sharpness(gray),
            'name': it.get('name') or f'img{len(decoded) + 1}',
            'idx': len(decoded),
        })

    if not decoded:
        print(json.dumps({'ok': False, 'error': '全部图片解码失败'}))
        return

    # ── 贪心聚类分组（按清晰度优先取代表，避免并查集的"链式合并"误判）
    #    链式合并：A~B、B~C 但 A 与 C 差很远，并查集会把三者并成一组，整卷被并成一页。
    order = sorted(decoded, key=lambda d: d['sharp'], reverse=True)
    groups_list = []          # [{rep, items:[]}]
    for d in order:
        placed = False
        for g in groups_list:
            if _hamming(d['hash'], g['rep']['hash']) <= thr:
                g['items'].append(d)
                placed = True
                break
        if not placed:
            groups_list.append({'rep': d, 'items': [d]})

    # 按组内最小原始下标排序，恢复页序
    groups_list.sort(key=lambda g: min(x['idx'] for x in g['items']))
    ordered = [sorted(g['items'], key=lambda d: d['idx']) for g in groups_list]

    # ★ 防误合并（2026-12-03 实测校准）：256bit 哈希下
    #   同一页变体（模糊/提亮/缩放/旋转1°）距离 0~17，不同页距离 103~137，
    #   阈值 22 已能干净分离。仅当「组内距离异常大」时判为不可信。
    #   （旧版 64bit 哈希会把 4 页并成 1 页，已废弃。）
    maxg = max(len(g) for g in ordered)
    if len(decoded) >= 4 and maxg > len(decoded) * 0.5:
        biggest = max(ordered, key=len)
        worst = max(_hamming(biggest[0]['hash'], x['hash']) for x in biggest)
        if worst > thr:
            print(json.dumps({
                'ok': False,
                'error': f'疑似误合并：最大组 {maxg} 张且组内距离 {worst} > {thr}，放弃融合',
            }, ensure_ascii=False))
            return

    pages = []
    for g in ordered:
        g_sorted = sorted(g, key=lambda d: d['sharp'], reverse=True)
        best = g_sorted[0]
        method = 'sharpest'
        out_img = best['img']
        sharp = best['sharp']

        if do_fuse and len(g_sorted) >= 2:
            usable = [best]
            for cand in g_sorted[1:]:
                dx, dy = _align_offset(best['gray'], cand['gray'])
                if abs(dx) < 6 and abs(dy) < 6:
                    usable.append(cand)
            if len(usable) >= 2:
                out_img = _median_fuse([u['img'] for u in usable])
                method = f'median-fuse({len(usable)}帧)'
                g2 = cv2.cvtColor(out_img, cv2.COLOR_BGR2GRAY)
                sharp = _sharpness(g2)

        pages.append({
            'base64': _encode(out_img),
            'name': best['name'],
            'frames': len(g),
            'usedFrames': len(g_sorted) if method == 'sharpest' else len(usable),
            'sharpness': round(sharp, 1),
            'method': method,
            'groupSize': len(g),
        })

    print(json.dumps({
        'ok': True,
        'pages': pages,
        'groups': [[d['idx'] for d in g] for g in ordered],
        'total': len(decoded),
        'pageCount': len(pages),
    }, ensure_ascii=False))


if __name__ == '__main__':
    main()
