#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""real_accept_analyze.py — 真机 11 张验收三张表（A 内容完整度 / B 图形结果 / C 汇总）

输入：_eval/round3_acceptance/real_20261204/*_result.json
输出：同目录 real_accept_tables.md + real_accept_tables.json
"""
import glob
import json
import os
import re
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.environ.get("ROUND3_REAL_OUT") or os.path.join(REPO, "_eval", "round3_acceptance", "real_20261204")
REAL_DIR = os.path.join(REPO, "_eval", "round3_fixtures", "real")

QNO = re.compile(r"^\s*(?:#+\s*)?(\d+)\s*[.．、]\s*", re.M)
OPT = re.compile(r"(?:^|\s)([A-D])[.．、]\s*")
SUBQ = re.compile(r"(?:^|[\n。；;])\s*(?:[（(](\d{1,2})[）)])", re.M)

HANDWRITE_HINTS = re.compile(r"(解[:：]|答[:：]|证明[:：]|综上所述|由题意得|易知|可得|即证|如图所示作|辅助线)")


def split_questions(md):
    """按题号切块：返回 [{no, text}]"""
    blocks = []
    matches = list(QNO.finditer(md))
    for i, m in enumerate(matches):
        start = m.start()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(md)
        blocks.append({"no": m.group(1), "text": md[start:end]})
    return blocks


def check_question(q):
    t = q["text"]
    issues = []
    # 题干完整：去掉题号占位后至少有实质内容，且无截断标记
    body = QNO.sub("", t, count=0)
    if len(body.strip()) < 6:
        issues.append("题干过短")
    # 占位符必须格式完整，不能当成截断
    for bad in re.findall(r"\[\[FIG[^\]]*\]?\]?", body):
        if not re.fullmatch(r"\[\[FIG:[\w-]+\]\]", bad):
            issues.append("图形占位符残缺")
    for mark in ("□", "�", "无法识别", "内容缺失", "无法完整显示", "被遮挡"):
        if mark in body:
            issues.append(f"含截断/缺失标记「{mark}」")
    if re.search(r"（此处[^）]*未[^）]*）", body):
        issues.append("含页眉/标题未完整提示")
    # 公式缺字：$ 配对、{ } 配对、裸反斜杠
    if body.count("$") % 2 != 0:
        issues.append("公式 $ 未配对")
    if body.count("{") != body.count("}"):
        issues.append("LaTeX 花括号不配对")
    # 只标真正的缺字：空 \text{} / 末尾孤立反斜杠 / 替换字符（LaTeX 的 \, \; \! 属正常）
    if re.search(r"\\text\{\s*\}", body) or re.search(r"\\\s*$", body):
        issues.append("公式存在残缺控制符")
    # 选项完整：若有选项，必须 A-D 四个
    opts = OPT.findall(body)
    if opts:
        optset = set(opts)
        if "A" in optset and optset != set("ABCD"):
            issues.append(f"选项不全（{''.join(sorted(optset))}）")
    # 小问完整：存在 (1) 就应连续
    subs = [int(x) for x in SUBQ.findall(body)]
    if subs:
        expect = list(range(1, len(subs) + 1))
        if subs != expect:
            issues.append(f"小问编号不连续 {subs}")
    return issues, {"opts": len(opts), "subs": subs}


def analyze_result(res):
    md = str(res.get("markdown") or res.get("message") or "")
    st = res.get("stats") or {}
    qs = split_questions(md)
    per_q = []
    form_issues = []
    opt_issues = []
    sub_issues = []
    hand_issues = []
    for q in qs:
        issues, info = check_question(q)
        flags = {"no": q["no"], "issues": issues}
        for i in issues:
            if "公式" in i:
                form_issues.append(f"第{q['no']}题:{i}")
            elif "选项" in i:
                opt_issues.append(f"第{q['no']}题:{i}")
            elif "小问" in i:
                sub_issues.append(f"第{q['no']}题:{i}")
            else:
                form_issues.append(f"第{q['no']}题:{i}")
        if HANDWRITE_HINTS.search(q["text"]):
            hand_issues.append(f"第{q['no']}题:疑似手写/解答语句")
        per_q.append(flags)
    expect = str(res.get("batch", {}).get("content") or "")
    check = {
        "题号": [q["no"] for q in qs],
        "题干完整": "Y" if not any("题干" in i for q in per_q for i in q["issues"]) else "N",
        "选项完整": "Y" if not opt_issues and qs else "N",
        "小问完整": "Y" if not sub_issues else "N",
        "公式缺字": "N" if not form_issues else "Y",
        "手写混入": "N" if not hand_issues else "Y",
        "issues": {"form": form_issues[:8], "opt": opt_issues[:8], "sub": sub_issues[:8], "hand": hand_issues[:8]},
        "questionCount": st.get("questionCount"),
        "mdLen": len(md),
    }
    return check, qs


def figure_rows(res):
    st = res.get("stats") or {}
    md = str(res.get("markdown") or "")
    page = res.get("batch", {}).get("page")
    rows = []
    for f in res.get("figures") or []:
        fid = f.get("id")
        # 题号：用占位符在 markdown 中的位置，找前面最近的题号
        pos = md.find(f"[[FIG:{fid}]]")
        qno = "?"
        if pos >= 0:
            before = md[:pos]
            ms = list(QNO.finditer(before))
            if ms:
                qno = ms[-1].group(1)
        ftype = (f.get("redraw") or {}).get("shape") or ""
        if not ftype:
            src = str(f.get("source") or "")
            if src == "tight-visual":
                ftype = "1:1复刻"
            elif src == "standard-redraw":
                ftype = "标准重绘"
            elif src == "redrawn-commander":
                ftype = "主控重绘"
            elif src == "figure-missing":
                ftype = "缺失"
            else:
                ftype = src or "?"
        unverified = 0
        wrong = 0
        missing = 0
        if (f.get("redraw") or {}).get("unverified") is True:
            unverified += 1
            wrong += 1
        if f.get("source") == "figure-missing":
            missing += 1
        rows.append({"page": page, "qno": qno, "type": ftype,
                     "source": f.get("source"), "wrong": wrong, "unverified": unverified,
                     "missing": missing,
                     "hasImg": bool(f.get("hasImg")), "caption": f.get("caption") or ""})
    return rows, st


def main():
    files = sorted(glob.glob(os.path.join(OUT, "*_result.json")))
    if not files:
        raise SystemExit("[fail] 无 *_result.json，先跑 real_batch_accept.py")
    manifest = json.load(open(os.path.join(REAL_DIR, "manifest.json"), encoding="utf-8"))
    mby_id = {p["id"]: p for p in manifest["photos"]}
    rows_a, rows_b, out = [], [], []
    for path in files:
        res = json.load(open(path, encoding="utf-8"))
        pid = res.get("batch", {}).get("id") or os.path.basename(path).split("_")[0]
        check, qs = analyze_result(res)
        figs, st = figure_rows(res)
        meta = mby_id.get(pid, {})
        rows_a.append({
            "id": pid, "src": meta.get("source", ""), "page": meta.get("page"),
            "content": meta.get("content", ""), "notes": meta.get("notes", ""),
            "题号": ",".join(check["题号"]) or "—",
            "题干完整": check["题干完整"], "选项完整": check["选项完整"],
            "小问完整": check["小问完整"], "公式缺字": check["公式缺字"],
            "手写混入": check["手写混入"], "issues": check["issues"],
            "figures": figs, "stats": {k: st.get(k) for k in (
                "figureCount", "failedFigures", "tightVisualFigures", "standardRedrawFigures",
                "commanderRedrawFigures", "unverifiedSchematicFigures", "originalCropFigures")},
        })
        for r in figs:
            r["id"] = pid
            rows_b.append(r)
        out.append(rows_a[-1])

    # ---- 表 A ----
    lines = ["# 真机 11 张 · 内容完整度（表 A）", "",
             "| 照片 | 来源/页 | 题号 | 题干完整 | 选项完整 | 小问完整 | 公式缺字 | 手写混入 |",
             "|---|---|---|---|---|---|---|---|"]
    for r in rows_a:
        lines.append(f"| {r['id']} | {r['src']} / p{r['page']} | {r['题号']} | {r['题干完整']} | {r['选项完整']} | {r['小问完整']} | {r['公式缺字']} | {r['手写混入']} |")
    # ---- 表 B ----
    lines += ["", "# 真机 11 张 · 图形结果（表 B）", "",
              "| 照片 | 页 | 题号 | 图型 | source | 错图数 | 缺失 | 未验证数 |",
              "|---|---|---|---|---|---|---|---|"]
    for r in rows_b:
        lines.append(f"| {r['id']} | p{r['page']} | {r['qno']} | {r['type']} | {r['source']} | {r['wrong']} | {r.get('missing',0)} | {r['unverified']} |")
    if not rows_b:
        lines.append("| — | — | — | 本批未检出图形 | — | 0 | 0 |")
    # ---- 表 C ----
    n = len(rows_a)
    content_ok = sum(1 for r in rows_a if r["题干完整"] == "Y" and r["选项完整"] == "Y" and r["小问完整"] == "Y" and r["公式缺字"] == "N")
    hand_ok = sum(1 for r in rows_a if r["手写混入"] == "N")
    wrong_total = sum(r["wrong"] for r in rows_b)
    missing_total = sum(r.get("missing", 0) for r in rows_b)
    unv_total = sum(r["unverified"] for r in rows_b)
    delivered = sum(1 for r in rows_b if r["hasImg"] and r["source"] != "figure-missing")
    expected = len(rows_b)
    rate = f"{delivered}/{expected}" if expected else "0/0"
    lines += ["", "# 汇总（表 C）", "",
              f"- 内容完整：**{content_ok}/{n}**（要求 {n}/{n}）",
              f"- 手写混入：**{n - hand_ok}/{n} 张有疑似**（要求 0）",
              f"- 错图：**{wrong_total}**（要求 0）",
              f"- 缺失图：**{missing_total}**（计入出图率，不属错图）",
              f"- 未验证：**{unv_total}**（要求 0）",
              f"- 出图率：**{rate}**"]
    report = "\n".join(lines) + "\n\n## 每张明细（issues）\n\n" + "\n".join(
        f"- {r['id']}: form={r['issues']['form']} opt={r['issues']['opt']} sub={r['issues']['sub']} hand={r['issues']['hand']} stats={r['stats']}"
        for r in rows_a) + "\n"
    with open(os.path.join(OUT, "real_accept_tables.md"), "w", encoding="utf-8") as f:
        f.write(report)
    with open(os.path.join(OUT, "real_accept_tables.json"), "w", encoding="utf-8") as f:
        json.dump({"A": rows_a, "B": rows_b, "C": {
            "content_ok": content_ok, "total": n, "hand_bad": n - hand_ok,
            "wrong": wrong_total, "missing": missing_total, "unverified": unv_total,
            "delivered": delivered, "expected": expected}}, f, ensure_ascii=False, indent=1)
    print(report)


if __name__ == "__main__":
    main()
