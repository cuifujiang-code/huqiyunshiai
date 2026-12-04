# -*- coding: utf-8 -*-
"""
【第三步 · 预处理基准】二值化 + 管状 ROI + 全最小二乘(TLS)直线拟合 + 交点求解
目的：得到不受字母/虚线干扰的"机器真值"顶点坐标，作为视觉模型读点的客观参照。
不依赖 cv2，纯 numpy + PIL。
"""
import numpy as np
from PIL import Image

IMG = r'C:\Users\Administrator\WorkBuddy\2026-10-31-00-22-54\_temp\img_samples\before_after.png'
CROP = (4, 42, 303, 322)   # 与 original_clean.png 一致；坐标即 crop 内 (x,y)

def load_gray():
    im = Image.open(IMG).convert('L').crop(CROP)
    return np.asarray(im, dtype=float)

def tls_line(pts):
    """全最小二乘拟合直线: 返回 (点p0, 单位方向dir)"""
    c = pts.mean(axis=0)
    _u, s, vh = np.linalg.svd(pts - c, full_matrices=False)
    d = vh[0]
    return c, d / np.linalg.norm(d)

def intersect(l1, l2):
    p, d = l1; q, e = l2
    A = np.column_stack([d, -e])
    if abs(np.linalg.det(A)) < 1e-8: return np.array([np.nan, np.nan])
    t, _ = np.linalg.solve(A, q - p)
    return p + t * d

def fit_edge(gray, seed_a, seed_b, band=7, thresh=120):
    """沿种子线段取管状 ROI 内的暗像素，TLS 拟合"""
    a = np.array(seed_a, float); b = np.array(seed_b, float)
    d = b - a; L = np.linalg.norm(d); u = d / L
    n = np.array([-u[1], u[0]])
    ys, xs = np.nonzero(gray < thresh)
    P = np.column_stack([xs, ys])
    rel = P - a
    along = rel @ u
    perp = np.abs(rel @ n)
    sel = P[(along >= -4) & (along <= L + 4) & (perp <= band)]
    if len(sel) < 8:
        raise RuntimeError(f'edge {seed_a}->{seed_b}: too few pixels {len(sel)}')
    return tls_line(sel), len(sel)

if __name__ == '__main__':
    g = load_gray()
    # 种子端点取自网格图读数（crop 坐标系），只作 ROI 引导，不参与最终坐标
    seeds = {
        'top_A1C1': ((80,18),(272,18)),
        'left_AA1': ((80,18),(12,223)),
        'A1B':      ((80,18),(155,270)),
        'A1B1':     ((80,18),(205,62)),
        'B1C1':     ((205,62),(272,18)),
        'AB':       ((12,223),(155,270)),
        'BC':       ((155,270),(220,223)),
        'AC':       ((12,223),(220,223)),   # 虚线
        'BB1':      ((155,270),(205,62)),
        'CC1':      ((220,223),(272,18)),
        'A1C':      ((80,18),(220,223)),    # 虚线
    }
    lines = {}
    print('=== 直线拟合 ===')
    for k,(a,b) in seeds.items():
        try:
            ln, cnt = fit_edge(g, a, b)
            lines[k] = ln
            print(f'  {k:10s} pixels={cnt:4d}  p0=({ln[0][0]:6.2f},{ln[0][1]:6.2f})  dir=({ln[1][0]:+.3f},{ln[1][1]:+.3f})')
        except Exception as e:
            print('  FAIL', k, e)

    def avg_intersect(keys):
        pts = []
        for i in range(len(keys)):
            for j in range(i+1, len(keys)):
                pts.append(intersect(lines[keys[i]], lines[keys[j]]))
        pts = np.array(pts)
        pts = pts[np.isfinite(pts).all(axis=1)]
        return np.median(pts, axis=0), pts

    vertex_edges = {
        'A1': ['top_A1C1','left_AA1','A1B','A1B1','A1C'],
        'B1': ['A1B1','B1C1','BB1'],
        'C1': ['top_A1C1','B1C1','CC1'],
        'A' : ['left_AA1','AB','AC'],
        'B' : ['A1B','AB','BC','BB1'],
        'C' : ['BC','AC','CC1'],
    }
    print('\n=== 机器真值顶点（crop 坐标）===')
    truth = {}
    for v, es in vertex_edges.items():
        p, _ = avg_intersect(es)
        truth[v] = p
        print(f'  {v:>2}: ({p[0]:7.2f}, {p[1]:7.2f})')

    import json
    with open(r'E:\华祺云师AI\_poc\tight_visual\out\step3_machine_truth.json','w',encoding='utf-8') as f:
        json.dump({k:[round(float(x),2) for x in v] for k,v in truth.items()}, f, ensure_ascii=False, indent=2)
    print('\nsaved step3_machine_truth.json')
