"""只对缺图的题重试 DSL 生成+渲染（最多 2 轮），把灰度配图率拉高。"""
from __future__ import annotations

import concurrent.futures
import json
import re

import gray_pipeline as g

RESULT = g.OUT / "gray_result.json"
items = json.loads(RESULT.read_text(encoding="utf-8"))


def retry(it):
    if it["figures"]:
        return it
    q = g.QUESTIONS[it["no"] - 1]
    # 强化 prompt：只要 1 个 DSL，放在最前，字面 JSON（不嵌套在 JSON 字符串里）
    raw = g.call_ai(q)
    s = raw.replace("```json", "").replace("```", "").strip()
    start, end = s.find("{"), s.rfind("}")
    try:
        obj = json.loads(s[start:end + 1])
        analysis = str(obj.get("analysis") or "")
        answer = str(obj.get("answer") or it["answer"])
    except Exception:
        return it
    figures = []
    stats = {"rendered": 0, "failed": 0}

    def sub(m):
        try:
            dsl = g.extract_dsl_json(m.group(1))
            r = g.render_dsl(dsl, "textbook")
            if r.get("ok"):
                stats["rendered"] += 1
                fid = f"g{it['no']}_r{stats['rendered']}"
                figures.append({"id": fid, "dataUrl": "data:image/png;base64," + r["png_base64"],
                                "source": "dsl", "caption": "代码精绘几何图", "dsl": dsl,
                                "validation": r.get("validation")})
                return f"[[FIG:{fid}]]"
        except Exception:
            pass
        stats["failed"] += 1
        return "（辅助图渲染失败，请核对原题）"

    new_analysis = g.DSL_RE.sub(sub, analysis)
    print(f"[RETRY {it['no']:02d}] 渲染={stats['rendered']} 失败={stats['failed']}")
    return {**it, "answer": answer, "analysis": new_analysis, "figures": figures, "stats": stats}


with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
    items = list(ex.map(retry, items))
items.sort(key=lambda x: x["no"])
RESULT.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
g.build_html(items)
print(f"[DONE] 有图题 {sum(1 for i in items if i['figures'])}/20，图总数 {sum(len(i['figures']) for i in items)}")
