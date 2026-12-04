"""
灰度全流程（真机）：20 道题 → AI 生成带 [[DSL:...]] 的多解法解析 → Matplotlib 代码渲染 → HTML 验收页。
Word 由 gray_word.mjs 复用生产链路 buildStructuredDocx 生成。
"""
from __future__ import annotations

import base64
import concurrent.futures
import json
import os
import re
import urllib.request
from pathlib import Path

from dsl import GEOMETRY_DSL_SYSTEM_PROMPT, extract_dsl_json

HERE = Path(__file__).resolve().parent
OUT = HERE / "gray_out"
OUT.mkdir(exist_ok=True)
QUESTIONS = json.loads((HERE / "gray_questions.json").read_text(encoding="utf-8"))


def env_key(name):
    for p in (HERE.parent / ".env.local",):
        if p.exists():
            for line in p.read_text(encoding="utf-8", errors="ignore").splitlines():
                if line.strip().startswith(name + "="):
                    return line.split("=", 1)[1].strip().strip('"').strip("'")
    return os.environ.get(name, "")


API_KEY = env_key("DEEPSEEK_API_KEY")
DSL_RE = re.compile(r"\[\[DSL:\s*(\{.*?\})\s*\]\]", re.S)

SYSTEM = GEOMETRY_DSL_SYSTEM_PROMPT + """

【本批次任务 · 多解法配图】
你是资深高中数学阅卷教师。为给定题目写出标准答案与解析。
严格输出一个 JSON 对象（无围栏、无解释）：
{"no": 题号, "answer": "最终答案（LaTeX）", "analysis": "解析文字，含 [[DSL: {...}]] 辅助图"}
要求：
1. 解析严格控制在 80~140 字（不含 DSL），先思路后步骤，公式用 $...$；一句话讲清解法（如几何法/坐标法/向量法）。宁短勿长，超字数视为失败。
2. 【DSL 必须前置】analysis 字段必须以 [[DSL: {...}]] 开头（第一个字符就是 [），然后再写解析文字；这样长解析绝不会截断 DSL。
3. 本题必须至少输出 1 个 DSL。若有多种解法，每种解法各配一个自己的 DSL（禁止共用、禁止省略）。DSL 之间用换行隔开，全部放在解析文字之前。
4. 几何规则图形用 regular_polygon 约束（sides/radius/center/rotation_deg），空间建系用 3d_coord + origin/axes/points。
5. 禁止生图 / Base64 / SVG；DSL 必须是合法 JSON（双引号、无注释、无尾逗号）。
6. 题目公式可能被 OCR 破坏，按数学常识合理补全；无法确定时 analysis 写「请核对原题」。
"""


def call_ai(q):
    payload = json.dumps({
        "model": "deepseek-chat",
        "messages": [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": f"题号：{q['id'][:8]}\n题干：{q['content'][:600]}\n"
                                       f"知识点的：{q.get('knowledge_point','')}\n难度：{q.get('difficulty','')}\n"
                                       f"原解析片段（供参考，不要照抄乱码）：{q.get('analysis','')[:200]}"},
        ],
        "temperature": 0.15, "max_tokens": 6500,
    }).encode("utf-8")
    req = urllib.request.Request(
        "https://api.deepseek.com/chat/completions", data=payload,
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + API_KEY},
        method="POST")
    with urllib.request.urlopen(req, timeout=150) as r:
        return json.loads(r.read().decode("utf-8"))["choices"][0]["message"]["content"]


def render_dsl(dsl, style="textbook"):
    payload = json.dumps({"dsl": dsl, "style": style, "validate": True}).encode("utf-8")
    req = urllib.request.Request("http://127.0.0.1:8804/render", data=payload,
                                 headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read().decode("utf-8"))
    except Exception as e:
        return {"ok": False, "error": str(e)}


def process(idx_q):
    idx, q = idx_q
    no = idx + 1
    try:
        raw = call_ai(q)
    except Exception as e:
        return {"no": no, "id": q["id"], "content": q["content"], "answer": "无法确定",
                "analysis": "（解析生成失败，请核对原题）", "figures": [], "error": str(e)[:120]}
    # 解析 JSON（容忍围栏）
    s = raw.replace("```json", "").replace("```", "").strip()
    start, end = s.find("{"), s.rfind("}")
    try:
        obj = json.loads(s[start:end + 1]) if start >= 0 else {}
    except Exception:
        obj = {}
    analysis = str(obj.get("analysis") or "").strip()
    answer = str(obj.get("answer") or "无法确定").strip()
    figures = []
    stats = {"rendered": 0, "failed": 0}

    def sub(m):
        try:
            dsl = extract_dsl_json(m.group(1))
            r = render_dsl(dsl, "textbook")
            if r.get("ok"):
                stats["rendered"] += 1
                fid = f"g{no}_f{stats['rendered']}"
                figures.append({"id": fid, "dataUrl": "data:image/png;base64," + r["png_base64"],
                                "source": "dsl", "caption": "代码精绘几何图", "dsl": dsl,
                                "validation": r.get("validation")})
                return f"[[FIG:{fid}]]"
        except Exception:
            pass
        stats["failed"] += 1
        return "（辅助图渲染失败，请核对原题）"

    analysis_md = DSL_RE.sub(sub, analysis)
    print(f"[{no:02d}/20] id={q['id'][:8]} DSL渲染={stats['rendered']} 失败={stats['failed']} 解析={len(analysis)}字")
    return {"no": no, "id": q["id"], "content": q["content"], "answer": answer,
            "analysis": analysis_md, "figures": figures, "stats": stats}


def build_html(items):
    cards = []
    for it in items:
        figs = {f["id"]: f["dataUrl"] for f in it["figures"]}
        analysis = re.sub(r"\[\[FIG:([^\]]+)\]\]",
                          lambda m: f'<img class="geo" src="{figs.get(m.group(1), "")}" alt="几何精绘图"/>',
                          it["analysis"])
        nfig = len(it["figures"])
        tag = f'代码精绘配图 ×{nfig}' if nfig else '无配图（原图缺失）'
        card = """<article class="card">
  <div class="num">第 __NO__ 题 <span class="tag">__TAG__</span></div>
  <div class="stem">__STEM__</div>
  <div class="ans"><b>答案：</b>__ANS__</div>
  <div class="analysis"><b>解析（图文穿插）：</b><br/>__ANALYSIS__</div>
</article>"""
        for k, v in (("__NO__", str(it["no"])), ("__TAG__", tag),
                     ("__STEM__", it["content"][:320]), ("__ANS__", it["answer"][:260]),
                     ("__ANALYSIS__", analysis)):
            card = card.replace(k, v)
        cards.append(card)
    katex_css = (HERE.parent / "node_modules/katex/dist/katex.min.css").as_uri()
    katex_js = (HERE.parent / "node_modules/katex/dist/katex.min.js").as_uri()
    template = """<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>几何 DSL 代码成图 · 20 题灰度验收</title>
<link rel="stylesheet" href="__KATEX_CSS__"><script src="__KATEX_JS__"></script>
<style>
body{background:#f6f7f9;font-family:"Microsoft YaHei",sans-serif;color:#1f2430;margin:0;padding:24px;}
h1{font-size:24px;margin:0 0 6px}.sub{color:#667;margin-bottom:20px;font-size:13px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(440px,1fr));gap:16px}
.card{background:#fff;border:1px solid #e3e6eb;border-radius:10px;padding:16px 18px;box-shadow:0 2px 8px #00000008}
.num{font-weight:700;color:#2b5a9e;margin-bottom:8px}.tag{font-size:11px;font-weight:400;background:#eaf2ff;color:#2b5a9e;padding:2px 8px;border-radius:10px;margin-left:8px}
.stem{font-size:13px;color:#444;line-height:1.6;max-height:100px;overflow:auto}
.ans{font-size:13px;color:#2c6e49;background:#f2faf5;padding:8px 10px;border-radius:6px;margin:10px 0}
.analysis{font-size:13px;line-height:1.75;color:#333}
img.geo{display:block;max-width:100%;height:auto;margin:12px auto;border:1px solid #e8e8e8;border-radius:6px}
</style></head><body>
<h1>几何 DSL 代码成图 · 20 题灰度验收</h1>
<div class="sub">AI 只输出拓扑 DSL → Matplotlib 代码精算渲染 → 图文穿插解析 · 渲染失败自动留白警告</div>
<div class="grid">__CARDS__</div>
<script>
document.querySelectorAll('.stem,.ans,.analysis').forEach(function(el){
  el.innerHTML = el.innerHTML.replace(/\\$\\$([^$]+)\\$\\$/g, function(_,t){
    try{return katex.renderToString(t,{displayMode:true,throwOnError:false})}catch(e){return t}
  }).replace(/\\$([^$]+)\\$/g, function(_,t){
    try{return katex.renderToString(t,{throwOnError:false})}catch(e){return t}
  });
});
</script></body></html>"""
    html = template.replace("__KATEX_CSS__", katex_css).replace("__KATEX_JS__", katex_js).replace("__CARDS__", "\n".join(cards))
    (OUT / "gray_report.html").write_text(html, encoding="utf-8")


def main():
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        items = list(ex.map(process, enumerate(QUESTIONS)))
    items.sort(key=lambda x: x["no"])
    (OUT / "gray_result.json").write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    build_html(items)
    total_fig = sum(len(i["figures"]) for i in items)
    print(f"[DONE] {len(items)} 题，代码渲染图 {total_fig} 张 → {OUT}")


if __name__ == "__main__":
    main()
