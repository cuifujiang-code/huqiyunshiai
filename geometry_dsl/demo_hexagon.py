"""
Demo：AI 输出几何 DSL JSON → 后端 Matplotlib 精确渲染。

用法：
  python demo_hexagon.py              # 用 examples/ 里保存的 AI 输出样本
  python demo_hexagon.py --ai         # 真调 DeepSeek 现场生成 DSL（需 .env.local 的 DEEPSEEK_API_KEY）
  python demo_hexagon.py --ai-save    # 真调并覆盖 examples/ 样本

产出（out/）：
  01_hexagon_textbook.png   教材风：正六边形 + 坐标系，顶点由代码按三角函数算出
  02_hexagon_sketch.png     粉笔草图风：同一数学精度，xkcd 手绘笔触
  03_3d_coord_textbook.png  C 为原点、CB/CD/CP 为轴的 3D 坐标系
  04_analysis_solution1.png / 05_analysis_solution2.png   多解法解析里各自配图
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from dsl import ANALYSIS_DSL_PATTERN, GEOMETRY_DSL_SYSTEM_PROMPT, extract_dsl_json, split_analysis, resolve_scene
from renderer import render_to_file

OUT = HERE / "out"
EXAMPLES = HERE / "examples"

QUESTION = """题目：在正六边形 ABCDEF 中，O 为中心，外接圆半径为 2。
(1) 用几何法求 ∠AOB 并说明 AD 与外接圆的关系；
(2) 以 C 为原点，CB、CD、CP 分别为 x、y、z 轴建立空间直角坐标系，若 A(1,2,3)，写出向量 CA。

【输出格式硬要求】不要输出任何解释文字。严格输出两段，每段形如：
法一（几何法）：……如图。
[[DSL: {法一的 plane 场景 JSON，view.axes.show 必须为 true，ticks 取 [-2,-1,1,2]}]]
法二（坐标法）：……如图。
[[DSL: {法二的 3d_coord 场景 JSON}]]
两段 DSL 都必须用 [[DSL: ...]] 完整包裹；正六边形只用 regular_polygon 约束，禁止逐点写顶点坐标。"""


def read_env_key(name: str) -> str:
    for env in (HERE.parent / ".env.local", HERE.parent.parent / ".env.local"):
        if not env.exists():
            continue
        for line in env.read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.strip().startswith(name + "="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    return os.environ.get(name, "")


def call_deepseek(question: str) -> str:
    """真链路第一步：让大模型输出 DSL JSON（绝不让它画图）。"""
    key = read_env_key("DEEPSEEK_API_KEY")
    if not key:
        raise RuntimeError("未找到 DEEPSEEK_API_KEY")
    payload = json.dumps({
        "model": "deepseek-chat",
        "messages": [
            {"role": "system", "content": GEOMETRY_DSL_SYSTEM_PROMPT},
            {"role": "user", "content": question},
        ],
        "temperature": 0.05,
        "max_tokens": 3000,
    }).encode("utf-8")
    req = urllib.request.Request(
        "https://api.deepseek.com/chat/completions",
        data=payload,
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + key},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=90) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    return body["choices"][0]["message"]["content"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ai", action="store_true", help="真调 DeepSeek 生成 DSL")
    ap.add_argument("--ai-save", action="store_true", help="真调并保存为 examples 样本")
    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    EXAMPLES.mkdir(parents=True, exist_ok=True)

    hex_path = EXAMPLES / "hexagon_coord.json"
    d3_path = EXAMPLES / "hexagon_3d.json"

    if args.ai or args.ai_save:
        print("[AI] 调用 DeepSeek，要求只输出结构化 DSL JSON ...")
        raw = call_deepseek(QUESTION)
        (OUT / "ai_raw_response.txt").write_text(raw, encoding="utf-8")
        print("[AI] 原始输出已保存 out/ai_raw_response.txt，前 240 字：")
        print(raw[:240].replace("\n", " "))
        # 从多解法文本里取第一个与第二个 DSL
        blocks = [m.group(1) for m in ANALYSIS_DSL_PATTERN.finditer(raw)]
        if len(blocks) >= 2:
            dsl1, dsl2 = extract_dsl_json(blocks[0]), extract_dsl_json(blocks[1])
        else:
            dsl1 = extract_dsl_json(raw)
            dsl2 = json.loads(d3_path.read_text(encoding="utf-8"))
        if args.ai_save:
            hex_path.write_text(json.dumps(dsl1, ensure_ascii=False, indent=2), encoding="utf-8")
            d3_path.write_text(json.dumps(dsl2, ensure_ascii=False, indent=2), encoding="utf-8")
        print("[AI] DSL 解析成功：", dsl1.get("type"), "/", dsl2.get("type"))
    else:
        dsl1 = json.loads(hex_path.read_text(encoding="utf-8"))
        dsl2 = json.loads(d3_path.read_text(encoding="utf-8"))

    # 校验：约束必须存在；代码算出 6 个顶点坐标
    scene = resolve_scene(dsl1)
    vs = [c for c in scene["constructs"] if c["kind"] == "regular_polygon"][0]["vertices"]
    assert len(vs) == 6, "正六边形顶点数不对"
    assert abs(vs[0][0] - 2.0) < 1e-9 and abs(vs[0][1]) < 1e-9, "首顶点应为 (2,0)"
    assert abs(vs[1][1] - 3 ** 0.5) < 1e-9, "第二顶点 y 应为 √3"
    print("[CHECK] 代码计算顶点：", [(round(x, 4), round(y, 4)) for x, y in vs])

    jobs = [
        (dsl1, "textbook", "01_hexagon_textbook.png"),
        (dsl1, "sketch", "02_hexagon_sketch.png"),
        (dsl2, "textbook", "03_3d_coord_textbook.png"),
        (dsl2, "sketch", "04_3d_coord_sketch.png"),
    ]
    for dsl, style, name in jobs:
        path = render_to_file(dsl, str(OUT / name), style=style)
        print("[RENDER]", style, "->", path)

    # 多解法解析图文穿插：文字 → DSL → 文字 → DSL
    analysis = (
        "法一（几何法）：连接 AD、BE 交于 O，正六边形被分成 6 个全等正三角形，如图。\n"
        + "[[DSL:" + json.dumps(dsl1, ensure_ascii=False) + "]]\n"
        + "法二（坐标法）：以 C 为原点建立空间直角坐标系，如图，向量 CA = (1,2,3)。\n"
        + "[[DSL:" + json.dumps(dsl2, ensure_ascii=False) + "]]"
    )
    segments = split_analysis(analysis)
    print("[SPLIT] 解析片段：", [s["kind"] for s in segments])
    for i, seg in enumerate([s for s in segments if s["kind"] == "dsl"], 1):
        render_to_file(seg["content"], str(OUT / f"05_analysis_solution{i}.png"), style="sketch")
        print("[RENDER] analysis solution", i)

    print("\n[DONE] 样例图目录：", OUT)


if __name__ == "__main__":
    main()
