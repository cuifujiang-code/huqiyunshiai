# -*- coding: utf-8 -*-
"""ir_migrate.py v2 — 支持现有 questions.json（golden 10 题）与「18 题 JSON」试卷两种来源。"""
import argparse
import json
import os
import re

IMG_RE = re.compile(r'<img\b[^>]*src=["\']([^"\']+)["\'][^>]*>', re.I)
QNO_RE = re.compile(r'^\s*(\d{1,3})\s*[.．、]')


def clean_paper_title(raw):
    """标题清洗：去掉 Unknown_、文件名残留、年份/地区前缀与扩展名。"""
    t = str(raw or "")
    t = t.replace("\\", "/").split("/")[-1]
    t = re.sub(r"\.(docx|pdf|json)$", "", t, flags=re.I)
    t = re.sub(r"Unknown[_\s]*", "", t)
    parts = [seg.strip() for seg in re.split(r"[_]", t) if seg.strip()]
    keep = []
    for seg in parts:
        if re.match(r"^\d{4}\s*年.*试卷", seg):
            continue
        keep.append(seg)
    out = "".join(keep) if keep else t
    # 再去掉「2023年浙江宁波试卷 」这类地区/年份前缀（标题里可能是空格而非下划线）
    out = re.sub(r"^\d{4}\s*年[^，。]*?试卷\s*", "", out)
    out = re.sub(r"Unknown[_\s]*", "", out)
    out = re.sub(r"^[\s_]+|[\s_]+$", "", out)
    out = re.sub(r"\s{2,}", " ", out)
    return out or "数学试卷"


def strip_imgs(html):
    return IMG_RE.sub('', html or '').strip()


def parse_options(raw):
    if isinstance(raw, list):
        return raw
    if isinstance(raw, str) and raw.strip().startswith('['):
        try:
            import ast
            v = ast.literal_eval(raw)
            return v if isinstance(v, list) else []
        except Exception:
            return []
    return []


def extract_imgs(html, role, qid, figures, assets):
    n = 0
    for m in IMG_RE.finditer(html or ''):
        src = m.group(1)
        n += 1
        fid = f"{qid}_fig_{role}_{n}"
        figures.append({"id": fid, "role": role, "src": src, "mime": "image/png",
                        "alt": "题图", "origin": "original", "verified": True})
        assets.append({"id": f"{fid}_asset", "kind": "image", "url": src,
                       "sha256": None, "note": "原图资产，不重画"})
    return html, n


def migrate_golden(q, idx):
    qid = q.get("id") or f"q{idx:03d}"
    html = q.get("content_html") or ""
    m = QNO_RE.match(strip_imgs(html))
    no = int(m.group(1)) if m else int(q.get("no") or idx + 1)
    figures, assets = [], []
    stem_html, _ = extract_imgs(html, "stem", qid, figures, assets)
    options = []
    for i, opt in enumerate(parse_options(q.get("options"))):
        if isinstance(opt, str):
            otext, key = opt, chr(65 + i)
        else:
            key = opt.get("key") or chr(65 + i)
            otext = opt.get("text") or opt.get("text_html") or ""
        start = len(figures)
        otext, _ = extract_imgs(otext, "option", f"{qid}_opt{i}", figures, assets)
        options.append({"key": key, "text_md": otext.strip(), "figures": [f["id"] for f in figures[start:]]})
    analysis_text = q.get("analysis") or ""
    analysis_text, _ = extract_imgs(analysis_text, "analysis", qid, figures, assets)
    return _pack(qid, no, q, stem_html, options, q.get("answer") or "", analysis_text, figures, assets,
                 {"file": q.get("source_file") or "golden_dataset/questions.json", "page": q.get("source_page"),
                  "question_no": no, "paper_id": q.get("paper_id") or "golden_dataset", "source_type": "dataset",
                  "note": q.get("note") or ""})


def migrate_paper18(paper, q, idx):
    qid = f"zj_{idx+1:03d}"
    no = int(str(q.get("question_number") or q.get("sort_order") or idx + 1).strip() or idx + 1)
    raw = q.get("content") or q.get("content_html") or ""
    figures, assets = [], []
    stem_html, _ = extract_imgs(raw, "stem", qid, figures, assets)
    has_placeholder = str(q.get("has_image_placeholder")).strip().lower() in ("true", "1", "yes")
    if has_placeholder or ((q.get("geometry_desc") or "").strip() and not figures):
        figures.append({"id": f"{qid}_fig_stem_placeholder", "role": "stem", "src": "",
                        "mime": "", "alt": "题图", "origin": "original", "verified": False,
                        "placeholder": True, "note": "原题标注含图，但源 JSON 无图资产（占位）"})
    options = []
    for i, opt in enumerate(parse_options(q.get("options"))):
        otext = opt if isinstance(opt, str) else (opt.get("text") or "")
        key = (opt.get("key") if isinstance(opt, dict) and opt.get("key") else chr(65 + i))
        start = len(figures)
        otext, _ = extract_imgs(otext, "option", f"{qid}_opt{i}", figures, assets)
        options.append({"key": key, "text_md": re.sub(r'^[A-H]\s*[.．、]\s*', '', otext).strip(),
                        "figures": [f["id"] for f in figures[start:]]})
    analysis_text = q.get("analysis") or ""
    analysis_text, _ = extract_imgs(analysis_text, "analysis", qid, figures, assets)
    clean_title = clean_paper_title(paper.get("title") or paper.get("sourceFile") or os.path.basename(args_input))
    src = {"file": paper.get("sourceFile") or "paper18.json", "page": None,
           "question_no": no, "paper_id": clean_title,
           "source_type": "dataset", "note": f"sort_order={q.get('sort_order')}"}
    return _pack(qid, no, q, stem_html, options, q.get("answer") or "", analysis_text, figures, assets, src)


def _pack(qid, no, q, stem_html, options, answer, analysis, figures, assets, source):
    return {
        "id": qid, "no": no, "case_id": q.get("case_id"), "subject": q.get("subject") or "数学",
        "grade": q.get("grade") or "", "question_type": q.get("question_type") or ("选择题" if options else "解答题"),
        "knowledge_point": q.get("knowledge_point") or "",
        "stem": {"text_md": strip_imgs(stem_html), "html": stem_html,
                 "figures": [f["id"] for f in figures if f["role"] == "stem"]},
        "options": options,
        "answer": {"text_md": strip_imgs(answer), "figures": [f["id"] for f in figures if f["role"] == "analysis"]},
        "analysis": {"text_md": strip_imgs(analysis), "figures": [f["id"] for f in figures if f["role"] == "analysis"]},
        "explanation": {"text_md": q.get("explanation") or ""},
        "figures": figures, "assets": assets, "source": source,
        "meta": {"has_figure": bool(figures), "force_missing_figure": False,
                 "migrated_from": "questions.json|paper18.json", "ir_version": "1.0"},
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", default=r"E:\华祺云师AI\_eval\golden_dataset\questions.json")
    ap.add_argument("--out", default=r"E:\华祺云师AI\_eval\round3_acceptance\ir")
    ap.add_argument("--tag", default="")
    args = ap.parse_args()
    global args_input
    args_input = args.input
    os.makedirs(args.out, exist_ok=True)
    src = json.load(open(args.input, encoding="utf-8"))
    if isinstance(src, dict) and isinstance(src.get("questions"), list):
        paper, questions = src, src["questions"]
        irs = [migrate_paper18(paper, q, i) for i, q in enumerate(questions)]
        paper_title = paper.get("title") or ""
    else:
        questions = src if isinstance(src, list) else (src.get("questions") or [])
        irs = [migrate_golden(q, i) for i, q in enumerate(questions)]
        paper_title = ""
    tag = args.tag or ("paper18" if paper_title else "golden")
    out_json = os.path.join(args.out, f"questions_ir_{tag}.json")
    json.dump(irs, open(out_json, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    json.dump(irs[0], open(os.path.join(args.out, f"question_sample_{tag}.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    lines = [f"# IR 迁移报告（{tag}）", "",
             f"- 输入：`{args.input}`", f"- 试卷标题：{paper_title or '（无）'}",
             f"- 题数：{len(irs)}", "",
             "| no | id | 类型 | figures(stem/option/analysis) | assets | source.file/page |",
             "|---|---|---|---|---|---|"]
    for ir in irs:
        roles = {r: sum(1 for f in ir["figures"] if f["role"] == r) for r in ("stem", "option", "analysis")}
        lines.append(f"| {ir['no']} | {ir['id']} | {ir['question_type']} | {roles['stem']}/{roles['option']}/{roles['analysis']} | "
                     f"{len(ir['assets'])} | {ir['source']['file']}/{ir['source']['page']} |")
    open(os.path.join(args.out, f"IR_MIGRATION_REPORT_{tag}.md"), "w", encoding="utf-8").write("\n".join(lines) + "\n")
    print(f"[ok] migrated {len(irs)} questions → {out_json}")


if __name__ == "__main__":
    main()
