# -*- coding: utf-8 -*-
"""extract_diagnosis_records.py — 从 46 份 diagnosis_records 报告抽取逐题记录并去重。

输出：diagnosis_records_dedup.json（字段：paper_id,no,stem,standard_answer,student_process,process_source）
标签完全不带（不写 error_cause/evidence/correct 等）。
"""
import hashlib
import json
import os
import re

OUT = r"E:\华祺云师AI\_eval\diagnosis_eval_input"
raw = json.load(open(os.path.join(OUT, "_raw_diagnosis_reports.json"), encoding="utf-8"))

records = []
for rep in raw:
    r = rep.get("report") or {}
    title = str(r.get("title") or "数学诊断")
    for q in r.get("wrongQuestions") or []:
        stem = str(q.get("content") or "").strip()
        if not stem or len(stem) < 8:
            continue
        # 去掉试卷页眉/考试说明行，保留题目正文
        lines = [ln for ln in stem.split("\n") if ln.strip()]
        while lines and re.search(r"(考试时间|满分|本大题共|试卷|诊断测试卷)", lines[0]) and len(lines) > 1:
            lines.pop(0)
        stem = "\n".join(lines).strip()
        # 过滤只有大题标题/试卷说明、没有实际题干的记录
        if re.match(r"^[一二三四五六七八九十]+、", stem) and len(stem) < 60:
            continue
        if len(stem) < 15:
            continue
        student = str(q.get("studentAnswer") or "").strip()
        correct = str(q.get("correctAnswer") or "").strip()
        # 题号：优先从 qid 或题干开头解析
        m = re.match(r"^q(\d+)$", str(q.get("id") or ""), re.I)
        no = int(m.group(1)) if m else None
        m2 = re.match(r"^(\d{1,2})\s*[.．、]", stem)
        if m2:
            no = int(m2.group(1))
            stem = re.sub(r"^\s*\d{1,2}\s*[.．、]\s*", "", stem, count=1)
        # 标准答案占位清理
        if correct in ("（试卷未给出）", "（未提供）", "无", "None", ""):
            correct = ""
        records.append({
            "paper_id": f"diagnosis_records/{title[:24]}",
            "source_report": rep.get("id"),
            "no": no if no is not None else 0,
            "stem": stem,
            "standard_answer": correct,
            "student_process": student,
        })

# 去重：按题干规范化后哈希（忽略空白/标点）
def key_of(stem):
    s = re.sub(r"\s+", "", stem)
    s = re.sub(r"[\u3000，。；：、（）()【】]", "", s)
    return hashlib.sha256(s.encode("utf-8")).hexdigest()[:16]

uniq = {}
for r in records:
    k = key_of(r["stem"])
    if k not in uniq:
        uniq[k] = dict(r, paper_id="diagnosis_records_dedup", process_source="diagnosis_records")
    else:
        # 保留有标准答案与更长学生答案的版本
        cur = uniq[k]
        if (not cur["standard_answer"] and r["standard_answer"]) or len(r["student_process"]) > len(cur["student_process"]):
            merged = dict(cur)
            merged["standard_answer"] = r["standard_answer"] or cur["standard_answer"]
            merged["student_process"] = r["student_process"] or cur["student_process"]
            merged["no"] = r["no"] or cur["no"]
            uniq[k] = merged

items = sorted(uniq.values(), key=lambda x: (x["no"], x["stem"][:20]))
# 字段顺序固定
items = [{"paper_id": x["paper_id"], "no": x["no"], "stem": x["stem"],
          "standard_answer": x["standard_answer"], "student_process": x["student_process"],
          "process_source": "diagnosis_records"} for x in items]
json.dump(items, open(os.path.join(OUT, "diagnosis_records_dedup.json"), "w", encoding="utf-8"),
          ensure_ascii=False, indent=1)
print(json.dumps({"total_extracted": len(records), "unique": len(items),
                  "with_standard_answer": sum(1 for x in items if x["standard_answer"]),
                  "student_process_nonempty": sum(1 for x in items if x["student_process"])}, ensure_ascii=False))
