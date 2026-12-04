# -*- coding: utf-8 -*-
"""
【任务三 · 端到端闭环】CV提点(任务一) -> AI语义绑定(任务二) -> scipy反求 -> GGB XML注入渲染 -> 误差对比
全自动，零人工坐标。
"""
import json
import numpy as np
import step2_optimizer as m
from scipy.optimize import differential_evolution

OUT = r'E:\华祺云师AI\_poc\tight_visual\out'
CROP = (4, 42)   # crop -> 整图偏移

# 1) 读任务一 CV 顶点 + 任务二 AI 绑定
cvdata = json.load(open(f'{OUT}/step4_cv_vertices.json', encoding='utf-8'))
verts = cvdata['vertices']
bind = json.load(open(f'{OUT}/task2_ai_binding.json', encoding='utf-8'))['binding']
obs = {}
for letter, idx in bind.items():
    v = verts[idx]
    obs[letter] = (v['x'] + CROP[0], v['y'] + CROP[1])
print('[1+2] CV顶点 + AI绑定 ->', {k: tuple(round(x, 1) for x in v) for k, v in obs.items()})

# 2) scipy 反求（minimax 多起点）
r, dt, err = m.optimize_minimax(obs, seeds=(11, 42, 7, 3, 101), target=3.0)
print(f'[3] 反求: dt={dt:.2f}s  mean={err.mean():.3f}px  max={err.max():.3f}px')

# 3) 导出 3D 顶点 + 相机参数 + 投影点，供 GGB XML 注入渲染
P, cam = m.verts_from(r.x)
az, el, s, tx, ty = cam
pred = m.project(P, az, el, s, tx, ty)
order = ('A', 'B', 'C', 'A1', 'B1', 'C1')
pts3d = {n: [round(float(x), 4) for x in P[i]] for i, n in enumerate(order)}
pts2d = {n: [round(float(x), 3) for x in pred[i]] for i, n in enumerate(order)}
result = {
    'camera': {'zAngle_deg': round(float(az), 3), 'xAngle_deg': round(float(el), 3),
               'scale': round(float(s), 3), 'offset': [round(float(tx), 2), round(float(ty), 2)]},
    'pts3d': pts3d, 'pts2d': pts2d,
    'errors': {n: round(float(err[i]), 3) for i, n in enumerate(order)},
    'mean_error': round(float(err.mean()), 3), 'max_error': round(float(err.max()), 3),
    'elapsed_s': round(float(dt), 3),
    'topology': json.load(open(f'{OUT}/task2_ai_binding.json', encoding='utf-8'))['topology'],
}
json.dump(result, open(f'{OUT}/task3_reconstruction.json', 'w', encoding='utf-8'),
          ensure_ascii=False, indent=2)
print('[4] 反求结果已存 task3_reconstruction.json')
print(f'    相机 zAngle={az:.2f}° xAngle={el:.2f}°')
print(f'[判据] max_error={err.max():.3f}px <= 4px ? {err.max() <= 4}  | dt={dt:.2f}s < 3s ? {dt < 3}')
print('\nGGB XML 注入参数（对应第一步的 coordSystem）：')
print(f'  xAngle="{el:.2f}"  zAngle="{az:.2f}"  scale="{s * 50:.1f}"')
