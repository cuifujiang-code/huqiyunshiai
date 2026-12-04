"""
geometry_dsl/renderer.py —— 几何 DSL 的 Matplotlib 精确矢量渲染器。

两种风格：
  style="textbook"  教材印刷风：纯黑白、线宽统一、宋体/serif 标签
  style="sketch"    粉笔草图风：plt.xkcd() 抖动笔触，但底层坐标完全由代码精确计算
                    （"看起来像老师手画，几何关系一丝不苟"）

不依赖任何生图模型；输入 JSON，输出 PNG（可无损放大）。
"""
from __future__ import annotations

import math
import os
import re
from typing import Any

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.font_manager as fm
from matplotlib.patches import Circle as MplCircle

from dsl import resolve_scene

# 中文字体兜底（跨平台）：显式注册字体文件，否则 matplotlib 会画出「方框」。
# Windows 用微软雅黑/黑体；Linux 线上用 Noto CJK。
_FONT_CANDIDATES = (
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\simhei.ttf",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
)
_FONT_FAMILY = "DejaVu Sans"
for _font_file in _FONT_CANDIDATES:
    if os.path.exists(_font_file):
        try:
            fm.fontManager.addfont(_font_file)
            _FONT_FAMILY = fm.FontProperties(fname=_font_file).get_name()
            break
        except Exception:
            pass
plt.rcParams["font.family"] = _FONT_FAMILY
plt.rcParams["font.sans-serif"] = [_FONT_FAMILY, "Microsoft YaHei", "SimHei", "DejaVu Sans"]
plt.rcParams["axes.unicode_minus"] = False


def _style_ctx(style: str):
    """返回上下文管理器；sketch 用 xkcd，随后把中文字体重新塞回去。"""
    if style == "sketch":
        class _Sketch:
            def __enter__(self):
                self._cm = plt.xkcd()
                self._cm.__enter__()
                # xkcd() 会把字体改成不存在的 'xkcd'；把手绘笔触留给路径抖动，字体换回可用的中文字体
                plt.rcParams["font.family"] = _FONT_FAMILY
                plt.rcParams["font.sans-serif"] = [_FONT_FAMILY, "Microsoft YaHei", "SimHei", "DejaVu Sans"]
                plt.rcParams["axes.unicode_minus"] = False
                return self

            def __exit__(self, *a):
                return self._cm.__exit__(*a)
        return _Sketch()

    class _Textbook:
        def __enter__(self):
            plt.rcParams["font.family"] = _FONT_FAMILY
            plt.rcParams["font.sans-serif"] = [_FONT_FAMILY, "Microsoft YaHei", "SimHei", "DejaVu Sans"]
            plt.rcParams["axes.unicode_minus"] = False
            return self

        def __exit__(self, *a):
            return False
    return _Textbook()


def _resolve_pt(ref: Any, points: dict[str, tuple[float, float]]) -> tuple[float, float] | None:
    if isinstance(ref, str) and ref in points:
        return points[ref]
    if isinstance(ref, (list, tuple)) and len(ref) >= 2:
        try:
            return (float(ref[0]), float(ref[1]))
        except (TypeError, ValueError):
            return None
    return None


def _draw_segment(ax, a, b, style: str = "solid", lw: float = 1.9, color: str = "black"):
    if a is None or b is None:
        return
    dash = (0, (5, 4)) if style in ("dashed", "unknown") else "solid"
    ax.plot([a[0], b[0]], [a[1], b[1]], color=color, lw=lw, ls=dash,
            solid_capstyle="round", dash_capstyle="round", zorder=2)


_SUBSCRIPT_MAP = str.maketrans("₀₁₂₃₄₅₆₇₈₉", "0123456789")


def _normalize_text(t) -> str:
    """Unicode 下标（A₁）在部分字体缺字形会画成方块，统一降级为 A1。"""
    return str(t).translate(_SUBSCRIPT_MAP)

def _clean_label(name) -> str:
    """AI 有时把坐标写进点名（如 'D1(0,1,1)'），图形标签只保留点名本身。"""
    s = _normalize_text(re.sub(r"[\(（][^\)）]*[\)）]", "", str(name))).strip()
    return s or str(name)

def _label(ax, text: str, p, dx: float, dy: float, size: int = 13, color: str = "black"):
    text = _normalize_text(text)
    ax.text(p[0] + dx, p[1] + dy, text, fontsize=size, color=color,
            ha="center", va="center", zorder=6)


def _draw_annotations(ax, anns, xs, ys):
    """标注若落在图形包围盒内，自动移到图下方，避免文字横穿图形。"""
    if not anns:
        return
    x0, x1 = min(xs), max(xs)
    y0, y1 = min(ys), max(ys)
    for i, ann in enumerate(anns):
        at = ann.get("at") or [x0, y0]
        try:
            x, y = float(at[0]), float(at[1])
        except Exception:
            x, y = x0, y0
        if x0 - 0.2 <= x <= x1 + 0.2 and y0 - 0.2 <= y <= y1 + 0.2:
            x = (x0 + x1) / 2
            y = y0 - 0.55 - i * 0.4
        ax.text(x, y, _normalize_text(ann.get("text", "")), fontsize=11,
                ha=str(ann.get("ha", "center")), color="#333")

def _draw_plane(ax, scene: dict):
    points: dict[str, tuple[float, float]] = scene["points"]
    view = scene["view"] or {}
    axes = view.get("axes") or {}
    already_labeled: set[str] = set()

    for c in scene["constructs"]:
        if c["kind"] == "circle":
            ax.add_patch(MplCircle(c["center"], c["radius"], fill=False, ec="black", lw=1.8, zorder=1))
        elif c["kind"] == "regular_polygon":
            vs = c["vertices"]
            if c.get("closed"):
                for i, v in enumerate(vs):
                    _draw_segment(ax, v, vs[(i + 1) % len(vs)], "solid")
            cx = sum(p[0] for p in vs) / len(vs)
            cy = sum(p[1] for p in vs) / len(vs)
            for name, v in points.items():
                if name in ("O", "x", "y"):
                    continue
                d = math.dist(v, (cx, cy)) or 1.0
                _label(ax, _clean_label(name), v, 0.13 * (v[0] - cx) / d, 0.13 * (v[1] - cy) / d, 14)

    for seg in scene["segments"]:
        a = _resolve_pt(seg.get("from"), points)
        b = _resolve_pt(seg.get("to"), points)
        style = seg.get("style", "solid")
        _draw_segment(ax, a, b, style, lw=1.7 if style == "solid" else 1.5)
        if a and b and seg.get("label"):
            dx, dy = b[0] - a[0], b[1] - a[1]
            length = math.hypot(dx, dy) or 1.0
            nx, ny = -dy / length, dx / length
            if ny < 0:  # 标签统一放线段上方
                nx, ny = -nx, -ny
            _label(ax, str(seg["label"]),
                   (a[0] + 0.70 * dx + 0.16 * nx, a[1] + 0.70 * dy + 0.16 * ny),
                   0.0, 0.0, 11, "#333333")

    for mark in scene["marks"]:
        if mark.get("kind") != "angle":
            continue
        o = _resolve_pt(mark.get("center"), points)
        p1 = _resolve_pt(mark.get("p1"), points)
        p2 = _resolve_pt(mark.get("p2"), points)
        if not (o and p1 and p2):
            continue
        a1 = math.atan2(p1[1] - o[1], p1[0] - o[0])
        a2 = math.atan2(p2[1] - o[1], p2[0] - o[0])
        while a2 < a1:
            a2 += 2 * math.pi
        r = 0.34
        ts = [a1 + (a2 - a1) * i / 40 for i in range(41)]
        ax.plot([o[0] + r * math.cos(t) for t in ts], [o[1] + r * math.sin(t) for t in ts],
                color="black", lw=1.2, zorder=4)
        if mark.get("label"):
            am = (a1 + a2) / 2
            _label(ax, str(mark["label"]), (o[0] + (r + 0.18) * math.cos(am),
                                            o[1] + (r + 0.18) * math.sin(am)), 0, 0, 11)

    # 坐标轴（最后画，保证箭头在最上层）
    if axes.get("show", False):
        xlim = view.get("xlim") or [-3.5, 3.5]
        ylim = view.get("ylim") or [-3.5, 3.5]
        arrow = bool(axes.get("arrow", True))
        ax.annotate("", xy=(xlim[1], 0), xytext=(xlim[0], 0),
                    arrowprops=dict(arrowstyle="->" if arrow else "-", lw=1.2, color="#444"), zorder=0)
        ax.annotate("", xy=(0, ylim[1]), xytext=(0, ylim[0]),
                    arrowprops=dict(arrowstyle="->" if arrow else "-", lw=1.2, color="#444"), zorder=0)
        ax.text(xlim[1] - 0.12, -0.24, str(axes.get("xlabel") or "x"), fontsize=12, color="#444")
        ax.text(0.18, ylim[1] - 0.18, str(axes.get("ylabel") or "y"), fontsize=12, color="#444")
        origin_name = str(axes.get("origin") or "O")
        if origin_name in points:
            _label(ax, origin_name, points[origin_name], -0.14, -0.18, 11, "#444")
        for t in axes.get("ticks") or []:
            x = float(t)
            ax.plot([x, x], [-0.05, 0.05], color="#444", lw=1.0, zorder=1)
            ax.text(x, -0.36, f"{x:g}", fontsize=9, ha="center", color="#555")

    # 显式点 & 注释（已由多边形顶点标注过的点不重复画）
    already_labeled = scene.get("labeled", set())
    for name, p in points.items():
        if name in ("O", "x", "y") or name in already_labeled or \
           (axes.get("show") and name == str(axes.get("origin"))):
            continue
        ax.plot(p[0], p[1], "o", ms=3.2, color="black", zorder=5)
        _label(ax, _clean_label(name), p, 0.0, 0.16, 12)
    _pending_anns = list(scene["annotations"])

    view = scene["view"] or {}
    if view.get("xlim") and view.get("ylim"):
        ax.set_xlim(view["xlim"]); ax.set_ylim(view["ylim"])
    else:
        xs = [p[0] for p in points.values()] + [c["center"][0] + c["radius"] for c in scene["constructs"] if c["kind"] == "circle"]
        ys = [p[1] for p in points.values()] + [c["center"][1] + c["radius"] for c in scene["constructs"] if c["kind"] == "circle"]
        if xs and ys:
            pad = max(0.5, 0.12 * max(max(xs) - min(xs), max(ys) - min(ys)))
            ax.set_xlim(min(xs) - pad, max(xs) + pad)
            ax.set_ylim(min(ys) - pad, max(ys) + pad)
    if view.get("grid"):
        ax.grid(True, ls=":", lw=0.6, alpha=0.5)
    _pxs = [p[0] for p in points.values()] or [0.0]
    _pys = [p[1] for p in points.values()] or [0.0]
    _draw_annotations(ax, _pending_anns, _pxs, _pys)
    ax.set_aspect("equal", adjustable="box")
    ax.axis("off")


def _draw_3d(ax, dsl: dict, scene: dict):
    """空间直角坐标系：斜二测投影，x→右、y→上、z→右上（45°）。"""
    origin_name = str(dsl.get("origin") or "O")
    axes_names = list(dsl.get("axes") or ["x", "y", "z"])
    pts3 = {str(k): tuple(float(v[i]) for i in range(3))
            for k, v in (dsl.get("points") or {}).items()
            if isinstance(v, (list, tuple)) and len(v) >= 3}
    pts3.setdefault(origin_name, (0.0, 0.0, 0.0))

    def proj(p):
        # 标准斜二测：x 轴水平向右，y 轴 45° 斜向上（长度压缩 0.5），z 轴垂直向上。
        # 旧实现把 z 轴画成斜线，会让顶点投影落进底面内部，棱锥看起来像平面图。
        x, y, z = p
        return (x + 0.3536 * y, 0.3536 * y + z)

    # 轴端点：axes[i] = "CB" → x 轴端点 B；"CD" → y；"CP" → z
    ends = []
    for i, name in enumerate(axes_names[:3]):
        code = str(name)
        end_name = code[1] if len(code) >= 2 else f"e{i}"
        coords = [0.0, 0.0, 0.0]
        coords[i] = 2.6
        ends.append((end_name, tuple(coords)))

    # 坐标轴箭头：教辅/试卷风默认隐藏（show_axes=false），只在明确要求时绘制
    if dsl.get("show_axes", True):
        for i, (end_name, coords) in enumerate(ends):
            a, b = proj((0, 0, 0)), proj(coords)
            ax.annotate("", xy=b, xytext=a,
                        arrowprops=dict(arrowstyle="->", lw=1.3, color="#333"), zorder=1)
            # 若该轴端点本身是题目给定的点，点标签里已含坐标，不再重复写端点字母
            if end_name not in pts3:
                ax.text(b[0] + 0.06, b[1] + 0.06, _clean_label(end_name), fontsize=13, color="#222")
            ax.text(b[0] * 0.62 + 0.04, b[1] * 0.62 - 0.18, "xyz"[i], fontsize=11, color="#666")

    # 辅助投影虚线：z 方向落到 xy 平面
    for name, p in pts3.items():
        if name == origin_name or abs(p[2]) < 1e-9:
            continue
        foot = proj((p[0], p[1], 0.0))
        _draw_segment(ax, foot, proj(p), "dashed", lw=1.0, color="#888")

    for seg in dsl.get("segments") or []:
        a = _resolve_pt(seg.get("from"), pts3)  # 先按字符串名查
        b = _resolve_pt(seg.get("to"), pts3)
        if a is None and seg.get("from") in pts3:
            a = pts3[seg["from"]]
        if b is None and seg.get("to") in pts3:
            b = pts3[seg["to"]]
        if a and b:
            _draw_segment(ax, proj(a), proj(b), seg.get("style", "solid"), lw=1.9)

    for name, p in pts3.items():
        if name == origin_name:
            continue
        q = proj(p)
        ax.plot(q[0], q[1], "o", ms=3.5, color="black", zorder=5)
        ax.text(q[0] + 0.08, q[1] + 0.08, _clean_label(name), fontsize=12, color="#222")
    q0 = proj(pts3[origin_name])
    ax.text(q0[0] - 0.14, q0[1] - 0.16, _clean_label(origin_name), fontsize=13, color="#222")
    _pending_anns3 = list(dsl.get("annotations") or [])

    allp = [proj(p) for p in pts3.values()] + ([proj(t[1]) for t in ends] if dsl.get("show_axes", True) else [])
    xs, ys = [p[0] for p in allp], [p[1] for p in allp]
    pad = 0.6
    ax.set_xlim(min(xs) - pad, max(xs) + pad)
    ax.set_ylim(min(ys) - pad - 1.2, max(ys) + pad)
    _draw_annotations(ax, _pending_anns3, xs, ys)
    ax.set_aspect("equal", adjustable="box")
    ax.axis("off")


def render(dsl: dict, style: str = "textbook", dpi: int = 220):
    """渲染 DSL，返回 matplotlib.figure.Figure。"""
    resolved = resolve_scene(dsl)
    with _style_ctx(style):
        fig, ax = plt.subplots(figsize=(6.4, 5.0) if resolved["type"] == "plane" else (6.8, 5.2))
        fig.patch.set_facecolor("white")
        ax.set_facecolor("white")
        if dsl.get("title"):
            ax.set_title(str(dsl["title"]), fontsize=14, color="#222", pad=10)
        if resolved["type"] == "3d_coord":
            _draw_3d(ax, dsl, resolved)
        else:
            _draw_plane(ax, resolved)
        fig.tight_layout(pad=0.6)
        return fig


def render_to_file(dsl: dict, out_path: str, style: str = "textbook", dpi: int = 220) -> str:
    fig = render(dsl, style=style, dpi=dpi)
    fig.savefig(out_path, dpi=dpi, facecolor="white", bbox_inches="tight", pad_inches=0.12)
    plt.close(fig)
    return out_path
