"""
geometry_dsl/geometry_service.py —— 几何 DSL 渲染微服务（默认 8804）

端点：
  GET  /health                            → {"ok":true, "engine":"matplotlib", ...}
  POST /render   {dsl, style, validate}   → {ok, png_base64, width, height, validation, warnings}
  POST /validate {dsl}                    → {ok, reasons}

【绝对兜底铁律】
任何一步渲染/校验失败都返回 ok=false，绝不让错误图流向老师。
校验在项目坐标系内做：坐标重合、退化边、零半径、越界、非法拓扑一律拒绝。
"""
from __future__ import annotations

import base64
import io
import json
import math
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import matplotlib.pyplot as plt

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from dsl import resolve_scene, VERSION  # noqa: E402
from renderer import render  # noqa: E402

MIN_DIST = 1e-4          # 两点重合阈值（数学坐标单位）
MIN_SEG_LEN = 1e-4       # 零长度线段
MAX_ASPECT = 12.0        # 视口纵横比异常阈值


def _segments_cross(a, b, c, d) -> bool:
    """判断两条线段是否真交叉（不含共端点/共线的情形）。"""
    def cross(o, p, q):
        return (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0])
    d1, d2, d3, d4 = cross(a, b, c), cross(a, b, d), cross(c, d, a), cross(c, d, b)
    if abs(d1) < 1e-9 and abs(d2) < 1e-9:
        return False  # 共线不算交叉
    return ((d1 > 0) != (d2 > 0)) and ((d3 > 0) != (d4 > 0))


def validate_geometry(dsl: dict) -> dict:
    """渲染前的几何断言：宁可拒绝，也不展示错误图。"""
    reasons: list[str] = []
    if not isinstance(dsl, dict):
        return {"ok": False, "reasons": ["DSL 不是对象"]}
    if dsl.get("type") not in ("plane", "3d_coord"):
        reasons.append(f"未知场景类型 {dsl.get('type')}")

    try:
        scene = resolve_scene(dsl)
    except Exception as e:
        return {"ok": False, "reasons": [f"约束解算失败: {e}"]}

    points = scene["points"]
    if len(points) < 2:
        reasons.append("可用点少于 2 个")

    # ★ 3D 场景必须用完整三维坐标判重：resolve_scene 的 points 只取前两维，
    #   会把 A(0,0,0) 与 P(0,0,1) 误判为重合。这里直接取 dsl.points。
    check_points = {}
    if dsl.get("type") == "3d_coord":
        for k, v in (dsl.get("points") or {}).items():
            if isinstance(v, (list, tuple)) and len(v) >= 3:
                try:
                    check_points[str(k)] = tuple(float(x) for x in v[:3])
                except (TypeError, ValueError):
                    reasons.append(f"点 {k} 坐标非法")
    else:
        check_points = points

    # 坐标重合 / NaN
    names = list(check_points)
    for i in range(len(names)):
        a = check_points[names[i]]
        if not all(math.isfinite(v) for v in a):
            reasons.append(f"点 {names[i]} 坐标非有限值")
        for j in range(i + 1, len(names)):
            b = check_points[names[j]]
            if math.dist(a, b) < MIN_DIST:
                reasons.append(f"点 {names[i]} 与 {names[j]} 坐标重合")

    # 零长度线段（按完整维度判断）
    for seg in scene["segments"]:
        a = seg.get("from"); b = seg.get("to")
        if isinstance(a, str) and isinstance(b, str) and a in check_points and b in check_points:
            if math.dist(check_points[a], check_points[b]) < MIN_SEG_LEN:
                reasons.append(f"线段 {a}-{b} 退化（端点重合）")

    # 正则多边形：半径/sides 必须合法，且顶点不能重合
    for c in scene["constructs"]:
        if c["kind"] == "regular_polygon":
            vs = c["vertices"]
            if len(vs) < 3:
                reasons.append("正多边形顶点不足 3 个")
            for i in range(len(vs)):
                if math.dist(vs[i], vs[(i + 1) % len(vs)]) < MIN_SEG_LEN:
                    reasons.append("正多边形相邻顶点重合")
            # 正多边形的边绝不能自交（凸多边形拓扑硬约束）
            n = len(vs)
            for i in range(n):
                for j in range(i + 2, n):
                    if i == 0 and j == n - 1:
                        continue  # 首尾相邻边共享顶点，不算交叉
                    if _segments_cross(vs[i], vs[(i + 1) % n], vs[j], vs[(j + 1) % n]):
                        reasons.append(f"正多边形边 {i}-{i + 1} 与 {j}-{j + 1} 异常交叉")
        elif c["kind"] == "circle" and c["radius"] <= MIN_SEG_LEN:
            reasons.append("圆半径退化")

    view = scene.get("view") or {}
    if view.get("xlim") and view.get("ylim"):
        w = view["xlim"][1] - view["xlim"][0]
        h = view["ylim"][1] - view["ylim"][0]
        if w <= 0 or h <= 0:
            reasons.append("视口宽高非法")
        elif w / h > MAX_ASPECT or h / w > MAX_ASPECT:
            reasons.append("视口纵横比异常")

    # 3D：点坐标必须合法
    if dsl.get("type") == "3d_coord":
        for k, v in (dsl.get("points") or {}).items():
            if not isinstance(v, (list, tuple)) or len(v) < 3 or not all(math.isfinite(float(x)) for x in v[:3]):
                reasons.append(f"3D 点 {k} 坐标非法")

    return {"ok": not reasons, "reasons": reasons, "point_count": len(points)}


def render_dsl_png(dsl: dict, style: str = "textbook", do_validate: bool = True) -> dict:
    validation = validate_geometry(dsl)
    if do_validate and not validation["ok"]:
        return {"ok": False, "error": "几何断言失败", "validation": validation}
    try:
        fig = render(dsl, style=style, dpi=220)
        buf = io.BytesIO()
        fig.savefig(buf, format="png", dpi=220, facecolor="white", bbox_inches="tight", pad_inches=0.12)
        plt.close(fig)
    except Exception as e:
        return {"ok": False, "error": f"Matplotlib 渲染失败: {e}", "validation": validation}
    return {
        "ok": True,
        "png_base64": base64.b64encode(buf.getvalue()).decode("ascii"),
        "width": int(fig.get_size_inches()[0] * 220),
        "height": int(fig.get_size_inches()[1] * 220),
        "validation": validation,
    }


class Handler(BaseHTTPRequestHandler):
    def _json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path.startswith("/health"):
            self._json({"ok": True, "engine": "matplotlib", "version": VERSION})
        else:
            self._json({"ok": False, "error": "not found"}, 404)

    def do_POST(self):
        try:
            n = int(self.headers.get("Content-Length", "0"))
            payload = json.loads(self.rfile.read(n).decode("utf-8")) if n else {}
        except Exception as e:
            self._json({"ok": False, "error": f"bad request: {e}"}, 400)
            return
        if self.path.startswith("/validate"):
            self._json(validate_geometry(payload.get("dsl") or payload))
            return
        if not self.path.startswith("/render"):
            self._json({"ok": False, "error": "not found"}, 404)
            return
        dsl = payload.get("dsl")
        if not isinstance(dsl, dict):
            self._json({"ok": False, "error": "dsl 必须是对象"}, 400)
            return
        result = render_dsl_png(dsl, style=payload.get("style", "textbook"),
                                do_validate=payload.get("validate", True) is not False)
        self._json(result, 200 if result.get("ok") else 422)

    def log_message(self, fmt, *args):
        sys.stderr.write("[geometry-service] " + (fmt % args) + "\n")


def main():
    port = int(os.environ.get("GEOMETRY_DSL_PORT", "8804"))
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    sys.stderr.write(f"[geometry-service] listening 127.0.0.1:{port}\n")
    srv.serve_forever()


if __name__ == "__main__":
    main()
