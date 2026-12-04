# -*- coding: utf-8 -*-
"""题库净化最终战报：只读核对口径 + 抽取 5 道随机达标题供真机截图。"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.path.insert(0, str(Path(__file__).resolve().parent))

import qa_death_sentence as qa  # noqa: E402

OUT = Path(__file__).resolve().parents[1] / "_reports" / "qa_final_report_data.json"

COUNT_SQL = """
SELECT row_to_json(t) FROM (
  SELECT
    (SELECT count(*) FROM teacher_question_bank) AS physical_total,
    (SELECT count(*) FROM teacher_question_bank
       WHERE COALESCE(is_dirty,false)=false AND COALESCE(is_invalid,false)=false) AS active_clean,
    (SELECT count(*) FROM teacher_question_bank WHERE COALESCE(is_dirty,false)=true) AS dirty_hidden,
    (SELECT count(*) FROM teacher_question_bank_dead) AS dead_archived,
    (SELECT count(*) FROM teacher_question_bank t
       WHERE EXISTS (SELECT 1 FROM qa_dead_ids d WHERE d.id=t.id)) AS dead_residual
) t;
"""

# 随机抽 5 道：公域、干净、含图片且含公式、题干长度适中
SAMPLE_SQL = r"""
SELECT COALESCE(json_agg(row_to_json(x)),'[]'::json) FROM (
  SELECT id, content, subject, question_type, visibility
  FROM teacher_question_bank
  WHERE COALESCE(is_dirty,false)=false AND COALESCE(is_invalid,false)=false
    AND visibility='public' AND subject='数学'
    AND content ~ '<img' AND content ~ '\$'
    AND char_length(content) BETWEEN 80 AND 1800
    AND length(coalesce(search_text,'')) > 60
  ORDER BY random() LIMIT 5
) x;
"""

CANDIDATE_COUNT_SQL = r"""
SELECT count(*) FROM teacher_question_bank
WHERE COALESCE(is_dirty,false)=false AND COALESCE(is_invalid,false)=false
  AND visibility='public' AND subject='数学'
  AND content ~ '<img' AND content ~ '\$'
  AND char_length(content) BETWEEN 80 AND 1800
  AND length(coalesce(search_text,'')) > 60;
"""


def keyword_candidates(content: str) -> list[str]:
    """从原始题干里挑连续片段（保留空格/公式）：search_text 即原文拼接。"""
    out = []
    for size in (16, 24, 32):
        for start in range(0, min(len(content) - size, 120), 8):
            chunk = content[start:start + size]
            if "\n" in chunk or "\r" in chunk or "'" in chunk or chunk.strip() != chunk:
                continue
            out.append(chunk)
    return out


def sql_literal(text: str) -> str:
    return "'" + text.replace("'", "''").replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "'"


def pick_keyword(qid: str, content: str) -> str:
    for kw in keyword_candidates(content)[:24]:
        try:
            n, hit = qa.psql(
                f"SELECT count(*)::text||'|'||(count(*) FILTER (WHERE id='{qid}'))::text "
                f"FROM teacher_question_bank WHERE search_text ILIKE '%' || {sql_literal(kw)} || '%'"
            ).splitlines()[0].split("|")
        except Exception:
            continue
        if int(hit) == 1 and int(n) == 1:
            return kw
    # 兜底：用最长中文段（不保证唯一，但页面仍会显示目标题）
    runs = re.findall(r"[\u4e00-\u9fff]{6,}", content)
    return (max(runs, key=len)[:12] if runs else re.sub(r"\s+", "", content)[:16])


def main() -> None:
    counts = json.loads(qa.psql(COUNT_SQL).splitlines()[0])
    probe = {}
    for line in qa.psql(qa.probe_sql()).splitlines():
        if "|" in line:
            k, v = line.split("|", 1)
            probe[k] = int(v)
    deadlinks = qa.check_deadlinks()
    candidate_count = int(qa.psql(CANDIDATE_COUNT_SQL).splitlines()[0])
    rows = json.loads(qa.psql(SAMPLE_SQL).splitlines()[0])
    samples = []
    for i, r in enumerate(rows, 1):
        samples.append({
            "no": i,
            "id": r["id"],
            "keyword": pick_keyword(r["id"], r["content"]),
            "subject": r.get("subject", ""),
            "question_type": r.get("question_type", ""),
            "snippet": re.sub(r"<[^>]+>", " ", r["content"])[:180],
            "has_img": "<img" in r["content"],
            "has_formula": "$" in r["content"],
        })
    data = {
        "counts": counts,
        "probe": probe,
        "deadlinks": len(deadlinks),
        "candidate_count": candidate_count,
        "samples": samples,
    }
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    print("COUNTS", json.dumps(counts, ensure_ascii=False))
    print("PROBE", json.dumps(probe, ensure_ascii=False))
    print("DEADLINKS", len(deadlinks), "CANDIDATES", candidate_count)
    for s in samples:
        print("SAMPLE", s["no"], s["id"], s["keyword"], s["snippet"][:70].replace("\n", " "))
    print("SAVED", OUT)


if __name__ == "__main__":
    main()
