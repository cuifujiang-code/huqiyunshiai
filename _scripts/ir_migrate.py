#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ir_migrate.py — 把现有 questions.json 扩展为组卷 IR v1。

输出：
  <out>/questions_ir.json        全量（golden_dataset 10 题）
  <out>/question_sample.json     单题样例（第一题，字段全部展开）
  <out>/IR_MIGRATION_REPORT.md   迁移说明（每题的 figures/assets/source 统计）

IR v1 字段见 IR_SCHEMA_V1.md（同目录）。
"""
import argparse
import hashlib
import json
import os
import re

IMG_RE = re.compile(r'<img\b[^>]*src=["\']([^"\']+)["\'][^>]*>', re.I)
QNO_RE = re.compile(r'^\s*(\d{1,3})\s*[.．、]')


def strip_imgs(html):
    return IMG_RE.sub('', html or '').strip()


def extract_imgs(html, role, qid, figures, assets):
    n = 0
    text = html or ''
    for m in IMG_RE.finditer(text):
        src = m.group(1)
        n += 1
        fid = f"{qid}_fig_{role}_{n}"
        figures.append({
            "id": fid, "role": role, "src": src, "mime": "image/png",
            "alt": "题图" if role == "stem" else ("选项图" if role == "option" else "解析图"),
            "origin": "original", "verified": True,
        })
        assets.append({
            "id": f"{fid}_asset", "kind": "image", "url": src,
            "sha256": None, "note": "原图资产，不重画；远程序列化由下载器落盘后补 sha256",
        })
    return text, n


def migrate_one(q, idx):
    qid = q.get("id") or f"q{idx:03d}"
    html = q.get("content_html") or ""
    # 题号：优先从内容前缀/analysis 中取
    m = QNO_RE.match(strip_imgs(html))
    no = int(m.group(1)) if m else int(q.get("no") or idx + 1)
    figures, assets = [], []
    stem_html, n_stem = extract_imgs(html, "stem", qid, figures, assets)
    options = []
    for i, opt in enumerate(q.get("options") or []):
        if isinstance(opt, str):
            attrs = {}
            otext = opt
            key = chr(65 + i)
        else:
            attrs = opt
            key = attrs.get("key") or chr(65 + i)
            otext = attrs.get("text") or attrs.get("text_html") or ""
        ofig_start = len(figures)
        otext, n_opt = extract_imgs(otext, "option", f"{qid}_opt{i}", figures, assets)
        options.append({
            "key": key, "text_md": otext.strip(),
            "figures": [f["id"] for f in figures[ofig_start:]],
        })
    analysis_text = q.get("analysis") or ""
    analysis_text, _ = extract_imgs(analysis_text, "analysis", qid, figures, assets)
    answer_text = q.get("answer") or ""
    answer_text, _ = extract_imgs(answer_text, "analysis", qid, figures, assets) if IMG_RE.search(answer_text) else (answer_text, 0)

    source = {
        "file": q.get("source_file") or "golden_dataset/questions.json",
        "page": q.get("source_page"),
        "question_no": no,
        "paper_id": q.get("paper_id") or q.get("case_id") or "golden_dataset",
        "source_type": q.get("source_type") or "dataset",
        "note": q.get("note") or "",
    }
    ir = {
        "id": qid,
        "no": no,
        "case_id": q.get("case_id"),
        "subject": q.get("subject") or "数学",
        "grade": q.get("grade") or "",
        "question_type": q.get("question_type") or ("选择题" if options else "解答题"),
        "knowledge_point": q.get("knowledge_point") or "",
        "stem": {
            "text_md": strip_imgs(stem_html),
            "html": stem_html,
            "figures": [f["id"] for f in figures if f["role"] == "stem"],
        },
        "options": options,
        "answer": {"text_md": strip_imgs(answer_text),
                   "figures": [f["id"] for f in figures if f["role"] == "analysis"]},
        "analysis": {"text_md": strip_imgs(analysis_text),
                     "figures": [f["id"] for f in figures if f["role"] == "analysis"]},
        "explanation": {"text_md": q.get("explanation") or ""},  # 详解（可选，W 渲染器用）
        "figures": figures,
        "assets": assets,
        "source": source,
        "meta": {
            "has_figure": bool(figures),
            "force_missing_figure": bool(q.get("force_missing_figure")),
            "migrated_from": "questions.json",
            "ir_version": "1.0",
        },
    }
    return ir


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default=r"E:\华祺云师AI\_eval\golden_dataset\questions.json")
    ap.add_argument("--out", default=r"E:\华祺云师AI\_eval\round3_acceptance\ir")
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    src = json.load(open(args.input, encoding="utf-8"))
    if isinstance(src, dict):
        src = src.get("questions") or []
    irs = [migrate_one(q, i) for i, q in enumerate(src)]
    json.dump(irs, open(os.path.join(args.out, "questions_ir.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    if irs:
        json.dump(irs[0], open(os.path.join(args.out, "question_sample.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    lines = ["# IR 迁移报告（questions.json → questions_ir.json）", "",
             f"- 输入：`{args.input}`", f"- 输出：`{args.out}`", f"- 题数：{len(irs)}", "",
             "| no | id | 类型 | figures(stem/option/analysis) | assets | source.file/page |",
             "|---|---|---|---|---|---|"]
    for ir in irs:
        roles = {r: sum(1 for f in ir["figures"] if f["role"] == r) for r in ("stem", "option", "analysis")}
        lines.append(f"| {ir['no']} | {ir['id'][:8]} | {ir['question_type']} | "
                     f"{roles['stem']}/{roles['option']}/{roles['analysis']} | {len(ir['assets'])} | "
                     f"{ir['source']['file']}/{ir['source']['page']} |")
    open(os.path.join(args.out, "IR_MIGRATION_REPORT.md"), "w", encoding="utf-8").write("\n".join(lines) + "\n")
    print(f"[ok] migrated {len(irs)} questions → {args.out}")


if __name__ == "__main__":
    main()
