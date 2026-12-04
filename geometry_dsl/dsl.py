"""
geometry_dsl/dsl.py —— 几何 DSL v1：AI 只输出拓扑与约束，代码负责全部坐标计算。

设计铁律
--------
1. AI 永远不输出图片，也不为规则图形编造顶点像素坐标；
   规则图形（正多边形/圆/坐标系）只输出 sides、radius、center、rotation 等约束，
   顶点由 dsl.resolve_scene() 用数学公式精确生成。
2. 解析里每出现一处「如图」，AI 必须紧跟一个 [[DSL: {...}]] 代码块；
   split_analysis() 把文字与 DSL 拆成交错片段，供前端/Word 图文混排。
3. 3d_coord 场景按用户约定输出 origin / axes / points，渲染层做斜二测投影。
"""
from __future__ import annotations

import json
import math
import re
from typing import Any

VERSION = "1.0"


# ---------------------------------------------------------------------------
# 给大模型的 Prompt（视觉拆题 & 解析生成共用）
# ---------------------------------------------------------------------------
GEOMETRY_DSL_SYSTEM_PROMPT = """你是「K12 数学几何拓扑提取器」。你只输出结构化 JSON DSL，绝不输出图片、SVG、坐标像素图或任何绘图指令。

【硬约束】
1. 正多边形、圆、坐标系等规则图形：只输出约束参数（sides / radius / center / rotation_deg / axes / origin），
   顶点坐标由后端代码用三角函数精确计算，禁止你逐点编造坐标。
2. 只有约束无法表达的自由点（如题目明确给出的 A(1,2,3)）才写进 points。
3. 图中印刷的字母、数值、垂直/平行/相切/中点等关系必须写进 labels / segments / marks；
   无法可靠判断的虚实线，放入 segments 且 style="unknown"，并在 annotations 里写「请核对虚实线」。
4. 输出必须是合法 JSON（无注释、无尾逗号），字段严格按下面 schema。

【plane 场景 schema】
{
  "version": "1.0",
  "type": "plane",
  "title": "可选标题",
  "view": {
    "xlim": [-3, 3], "ylim": [-3, 3],
    "axes": {"show": true, "arrow": true, "xlabel": "x", "ylabel": "y", "origin": "O", "ticks": [-2,-1,1,2]},
    "grid": false
  },
  "constructs": [
    {"id":"hex", "kind":"regular_polygon", "sides":6, "center":[0,0], "radius":2,
     "rotation_deg":0, "labels":["A","B","C","D","E","F"], "closed":true},
    {"kind":"circumcircle", "of":"hex"}
  ],
  "points": {"M": [1, 1]},
  "segments": [{"from":"A","to":"D","style":"dashed","label":"AD"}],
  "marks": [{"kind":"angle","center":"O","p1":"A","p2":"B","label":"60°"}],
  "annotations": [{"text":"正六边形 ABCDEF","at":[0,-2.6],"ha":"center"}]
}
style 取值：solid / dashed / unknown。

【3d_coord 场景 schema】（空间直角坐标系）
{
  "version": "1.0",
  "type": "3d_coord",
  "origin": "C",
  "axes": ["CB", "CD", "CP"],
  "points": {"A": [1,2,3], "B": [2,0,0], "D": [0,2,0], "P": [0,0,2]},
  "segments": [{"from":"A","to":"B","style":"solid"}],
  "annotations": [{"text":"以 C 为原点建立空间直角坐标系","at":[0,-1.5]}]
}
axes 中 "CB" 表示 x 轴正方向为 C→B，"CD" 为 y 轴，"CP" 为 z 轴。

【立体几何示意图（重要）】
题目没有给出坐标系、但需要画棱锥 / 棱柱 / 正方体 / 长方体时，请用 3d_coord：
- origin 取底面一个顶点（如 A），axes 取该顶点出发的三条棱（如 ["AB","AD","AP"]）；
- points 按棱长比例给出三维坐标：底面 z=0，顶点 z=高；
- 渲染器按标准斜二测投影（x 水平、y 斜 45°、z 垂直），会自动呈现立体感；
- 不要用 plane 画立体图形（投影会让棱线交叉，触发自交断言而渲染失败）。

【多解法解析规则】
解析中每提到一次「如图」「见下图」「如图所示」，必须紧接着输出一个辅助图 DSL：
  文字段落…如图。
  [[DSL: {"version":"1.0","type":"plane", ...}]]
法一、法二若用了不同方法（如几何法 / 坐标法），必须各自输出自己的 DSL，禁止共用或省略。
"""

ANALYSIS_DSL_PATTERN = re.compile(r"\[\[DSL:\s*(\{.*?\})\s*\]\]", re.S)


def extract_dsl_json(raw: str) -> dict:
    """从 AI 文本（可含 ```json 围栏或前后说明）中抽取 DSL JSON 对象。"""
    s = str(raw or "").replace("\ufeff", "").strip()
    s = re.sub(r"```(?:json|JSON)?", "", s).strip()
    start = s.find("{")
    if start < 0:
        raise ValueError("AI 未输出 DSL JSON")
    depth, end, in_str, esc = 0, -1, False, False
    for i in range(start, len(s)):
        c = s[i]
        if in_str:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = False
            continue
        if c == '"':
            in_str = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                end = i + 1
                break
    if end < 0:
        raise ValueError("AI 输出 DSL JSON 不完整")
    obj = json.loads(s[start:end])
    if not isinstance(obj, dict):
        raise ValueError("DSL 必须是 JSON 对象")
    if obj.get("type") not in ("plane", "3d_coord"):
        raise ValueError(f"未知 DSL type: {obj.get('type')}")
    return obj


def split_analysis(text: str) -> list[dict]:
    """把含 [[DSL: {...}]] 的解析拆成 [{'kind':'text'|'dsl', ...}]，供图文穿插渲染。"""
    out: list[dict] = []
    pos = 0
    for m in ANALYSIS_DSL_PATTERN.finditer(text or ""):
        if m.start() > pos:
            out.append({"kind": "text", "content": text[pos:m.start()].strip()})
        out.append({"kind": "dsl", "content": extract_dsl_json(m.group(1))})
        pos = m.end()
    if pos < len(text or ""):
        tail = text[pos:].strip()
        if tail:
            out.append({"kind": "text", "content": tail})
    return out


# ---------------------------------------------------------------------------
# 约束 → 精确坐标（核心：数学由代码算，不由 AI 猜）
# ---------------------------------------------------------------------------
def _num(v: Any, default: float = 0.0) -> float:
    try:
        f = float(v)
        return f if math.isfinite(f) else default
    except (TypeError, ValueError):
        return default


def resolve_scene(dsl: dict) -> dict:
    """把 DSL 解析为渲染器可直接消费的场景：points / segments / constructs / annotations。"""
    scene: dict[str, Any] = {
        "type": dsl.get("type", "plane"),
        "title": dsl.get("title", ""),
        "view": dsl.get("view") or {},
        "points": {},
        "constructs": [],
        "segments": dsl.get("segments") or [],
        "marks": dsl.get("marks") or [],
        "annotations": dsl.get("annotations") or [],
        "labeled": set(),
    }
    for k, v in (dsl.get("points") or {}).items():
        if isinstance(v, (list, tuple)) and len(v) >= 2:
            scene["points"][str(k)] = (_num(v[0]), _num(v[1]))
        elif isinstance(v, dict) and "x" in v and "y" in v:
            scene["points"][str(k)] = (_num(v["x"]), _num(v["y"]))

    polygons: dict[str, list[tuple[float, float]]] = {}
    for c in dsl.get("constructs") or []:
        kind = str(c.get("kind", ""))
        cid = str(c.get("id", ""))
        if kind == "regular_polygon":
            n = max(3, min(24, int(_num(c.get("sides"), 6))))
            cx, cy = _num((c.get("center") or [0, 0])[0]), _num((c.get("center") or [0, 0])[1])
            r = abs(_num(c.get("radius"), 1.0)) or 1.0
            rot = math.radians(_num(c.get("rotation_deg")))
            labels = c.get("labels") or []
            verts: list[tuple[float, float]] = []
            for i in range(n):
                theta = rot + 2 * math.pi * i / n
                x, y = cx + r * math.cos(theta), cy + r * math.sin(theta)
                verts.append((x, y))
                if i < len(labels) and labels[i]:
                    name = str(labels[i])
                    scene["points"][name] = (x, y)
                    scene["labeled"].add(name)
            polygons[cid] = verts
            scene["constructs"].append({"kind": "regular_polygon", "id": cid, "vertices": verts,
                                        "closed": bool(c.get("closed", True))})
        elif kind in ("circle", "circumcircle"):
            if kind == "circumcircle" and c.get("of") in polygons:
                vs = polygons[str(c["of"])]
                c0 = (sum(p[0] for p in vs) / len(vs), sum(p[1] for p in vs) / len(vs))
                r = max(math.dist(c0, p) for p in vs)
            else:
                cen = c.get("center") or [0, 0]
                c0 = (_num(cen[0]), _num(cen[1]))
                r = abs(_num(c.get("radius"), 1.0))
            scene["constructs"].append({"kind": "circle", "center": c0, "radius": r})
        elif kind == "segment":
            scene["constructs"].append({"kind": "segment", "from": c.get("from"), "to": c.get("to"),
                                        "style": c.get("style", "solid")})

    # 原点 O 若未定义，按 plane/3d 约定补上
    if "O" not in scene["points"] and scene["type"] == "plane":
        axes = (scene["view"].get("axes") or {})
        origin_label = str(axes.get("origin") or "O")
        if origin_label == "O":
            scene["points"]["O"] = (0.0, 0.0)
    return scene
