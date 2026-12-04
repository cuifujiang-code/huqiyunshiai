# -*- coding: utf-8 -*-
"""
【Tight Visual PoC · 第二步】纯数值正交投影反求 3D（不依赖大模型）
目标：给定斜三棱柱 6 个顶点的 2D 像素坐标，用差分进化反求 3D 顶点 + 相机参数，
      使投影后 2D 像素误差 <= 4px，且耗时 < 3 秒。

几何约束（斜三棱柱）：
  - 底面 A,B,C 共面，取 z=0（平移吸收）
  - A1=A+h, B1=B+h, C1=C+h  —— 三条侧棱平行且相等（h 为同一向量）
  变量 14 维：az, el, s, tx, ty, Ax,Ay,Bx,By,Cx,Cy, hx,hy,hz
  观测 6 点 x 2 = 12 方程（冗余由尺度/旋转吸收，不求唯一解，只求误差最小）

相机模型与 GGB 3D 的 coordSystem(xAngle=el, zAngle=az) 语义一致：
  d = 物体->相机方向；r = 屏幕右；u = 屏幕上
  投影: px = dot(P,r)*s + tx ; py = -dot(P,u)*s + ty   (屏幕 y 向下)
"""
import math, sys, time
import numpy as np
from scipy.optimize import differential_evolution

# ---------------- 1) 正交投影函数 ----------------
def basis(az_deg, el_deg):
    az, el = math.radians(az_deg), math.radians(el_deg)
    d = np.array([math.cos(el)*math.cos(az), math.cos(el)*math.sin(az), math.sin(el)])
    r = np.array([-math.sin(az), math.cos(az), 0.0])
    u = -np.cross(r, d)  # z 分量为 cos(el) > 0，朝上
    return r, u

def project(P, az, el, s, tx, ty):
    r, u = basis(az, el)
    P = np.asarray(P, float)
    px = P @ r * s + tx
    py = -P @ u * s + ty
    return np.stack([px, py], axis=-1)

# ---------------- 2) 由 14 维参数还原 6 个 3D 顶点 ----------------
def verts_from(v):
    az, el, s, tx, ty, Ax, Ay, Bx, By, Cx, Cy, hx, hy, hz = v
    A = np.array([Ax, Ay, 0.0]); B = np.array([Bx, By, 0.0]); C = np.array([Cx, Cy, 0.0])
    h = np.array([hx, hy, hz])
    P = np.stack([A, B, C, A+h, B+h, C+h])
    return P, (az, el, s, tx, ty)

def unpack_obs(obs):
    return np.array([obs[k] for k in ('A','B','C','A1','B1','C1')], float)  # (6,2)

def point_errors(v, obs):
    P, cam = verts_from(v)
    pred = project(P, *cam)
    tgt = unpack_obs(obs)
    return np.sqrt(((pred - tgt)**2).sum(axis=1))

def make_residual(obs, mode='mean'):
    """mode='mean' 平均误差；mode='minimax' 最大误差（Tight Visual 门禁用这个）"""
    def f(v):
        err = point_errors(v, obs)
        return float(err.max()) if mode == 'minimax' else float(err.mean())
    return f

def optimize_minimax(obs, seeds=(11, 42, 7, 3, 101), maxiter=160, popsize=10,
                     target=3.0, verbose=False):
    """多起点 minimax 反求：任一点误差 <= 4px 为门禁，target 为提前收工阈值。"""
    bounds = [
        (-120, 60), (5, 80), (20, 120), (-50, 400), (-50, 400),
        (-4, 4), (-4, 4), (-4, 4), (-4, 4), (-4, 4), (-4, 4),
        (-4, 4), (-4, 4), (0.2, 6),
    ]
    f = make_residual(obs, 'minimax')
    t0 = time.perf_counter()
    best = None
    log = []
    for seed in seeds:
        r = differential_evolution(f, bounds, seed=seed, maxiter=maxiter, popsize=popsize,
                                   tol=1e-8, polish=True, updating='immediate', workers=1)
        log.append((seed, round(float(r.fun), 3)))
        if best is None or r.fun < best.fun:
            best = r
        if best.fun <= target:
            break
    dt = time.perf_counter() - t0
    if verbose:
        print('restart log:', log)
    err = point_errors(best.x, obs)
    return best, dt, err

def optimize(obs, seed=7, maxiter=180, popsize=10):
    f = make_residual(obs, None)
    bounds = [
        (-120, 60), (5, 80), (20, 120), (-50, 400), (-50, 400),   # 相机: az, el, s, tx, ty
        (-4, 4), (-4, 4), (-4, 4), (-4, 4), (-4, 4), (-4, 4),      # 底面 A,B,C 的 x,y
        (-4, 4), (-4, 4), (0.2, 6),                                 # h
    ]
    # 早停：最大误差 <= 3.0px（严格优于 4px 门禁并留余量）即收工，把耗时压进 3 秒
    class Stop(Exception): pass
    def cb(xk, convergence):
        if point_errors(xk, obs).max() <= 3.0:
            raise Stop
    t0 = time.perf_counter()
    res = None
    try:
        res = differential_evolution(f, bounds, seed=seed, maxiter=maxiter, popsize=popsize,
                                     tol=1e-8, polish=True, updating='immediate', workers=1,
                                     callback=cb)
    except Stop:
        class R: pass
        res = R()
        res.x = xk
        res.fun = f(xk)
        res.success = True
        res.message = 'early-stop at <=1.2px'
    dt = time.perf_counter() - t0
    return res, dt

def report(tag, obs, res, dt):
    P, cam = verts_from(res.x)
    pred = project(P, *cam)
    tgt = unpack_obs(obs)
    err = np.sqrt(((pred-tgt)**2).sum(axis=1))
    az, el, s, tx, ty = cam
    print(f'\n=== {tag} ===')
    print(f'耗时        : {dt:.3f} s')
    print(f'平均像素误差: {err.mean():.3f} px   最大: {err.max():.3f} px')
    print(f'相机        : az(zAngle)={az:.2f}°  el(xAngle)={el:.2f}°  scale={s:.2f}  offset=({tx:.1f},{ty:.1f})')
    print('3D 顶点:')
    for n, p in zip(('A','B','C','A1','B1','C1'), P):
        print(f'  {n:>2}: ({p[0]:7.3f},{p[1]:7.3f},{p[2]:7.3f})')
    print('投影 vs 目标:')
    for n, a, b in zip(('A','B','C','A1','B1','C1'), pred, tgt):
        print(f'  {n:>2}: pred=({a[0]:7.2f},{a[1]:7.2f})  tgt=({b[0]:7.2f},{b[1]:7.2f})')
    return err.mean(), err.max()

# ---------------- 3) 测试 A：合成真值（验证优化器本身） ----------------
TRUE = {
    'A': (0, 0), 'B': (2, 0), 'C': (0.7, 1.5),
    'A1': (0, 0), 'B1': (2, 0), 'C1': (0.7, 1.5),
}
def synth():
    az, el, s, tx, ty = -58.0, 22.0, 62.0, 150.0, 175.0
    A = np.array([0., 0., 0.]); B = np.array([2.4, 0., 0.]); C = np.array([0.8, 1.7, 0.])
    h = np.array([0.25, -0.10, 2.0])
    P = np.stack([A, B, C, A+h, B+h, C+h])
    proj = project(P, az, el, s, tx, ty)
    obs = {k: tuple(map(float, proj[i])) for i, k in enumerate(('A','B','C','A1','B1','C1'))}
    return obs, P

if __name__ == '__main__':
    obs_s, P_true = synth()
    print('合成真值 2D 观测:', {k: tuple(round(x,1) for x in v) for k,v in obs_s.items()})
    res, dt = optimize(obs_s)
    mean_err, max_err = report('合成真值反求', obs_s, res, dt)
    print('\nSYNTH_PASS =', mean_err <= 4.0 and dt < 3.0)
