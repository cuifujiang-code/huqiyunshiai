# -*- coding: utf-8 -*-
"""
题库全量质检 · 死刑判定（严格高置信，绝不误伤）

四死因：
  A 有图无语：数学题 + 几何关键词 + 「如图」类措辞 + 正文无 <img> 且无 [图片] 占位符
  B 公式崩坏：$ 未闭合 / $$ 未闭合 / \begin 裸奔
  C 幻觉乱码：无中文逻辑 + 下标变量/符号拼凑
  D 图片死链：<img src> 指向的本地文件不存在（服务器端检查）

用法：
  python qa_death_sentence.py --probe          只统计（只读）
  python qa_death_sentence.py --sample 20       抽检命中
  python qa_death_sentence.py --export          导出命中 ID 到 qa_deadlist.json
"""
from __future__ import annotations

import argparse
import base64
import json
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

SSH_KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"
REMOTE = "ubuntu@106.54.29.9"
OUT = Path(__file__).resolve().parent / "qa_deadlist.json"


def ssh(cmd: str, timeout: int = 300) -> str:
    r = subprocess.run(
        ["ssh", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=20", REMOTE, cmd],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if r.returncode != 0:
        raise RuntimeError(r.stderr[-800:])
    return (r.stdout or "").strip()


def psql(sql: str) -> str:
    b64 = base64.b64encode(sql.encode("utf-8")).decode("ascii")
    ssh(f"echo {b64} | base64 -d > /tmp/qa_death.sql")
    return ssh("sudo -u postgres psql -d teacherapi -At -F '|' -f /tmp/qa_death.sql")


FIG_HINT = r"(如图|下图|上图|图象如图|图像如图|见图|图中所示|如图所示)"
GEOM_KEYWORD = r"(正方体|长方体|棱柱|棱锥|四棱锥|三棱锥|正六边形|正三角形|三角形ABC|平行四边形|梯形|圆O|椭圆|双曲线|抛物线|几何体|二面角|空间直角坐标系|函数图象|函数图像|向量)"
NO_IMG = r"content !~ '<img' AND content !~ '\[图片' AND content !~ '\[附图'"
WHERE_BASE = "COALESCE(is_dirty,false)=false AND COALESCE(is_invalid,false)=false"

A = (f"subject='数学' AND content ~ '{FIG_HINT}' AND {NO_IMG} AND content ~ '{GEOM_KEYWORD}' "
     "AND content !~ '(证明[:：]|解[:：]|解析[:：]|答案[:：])'")
B = r"""(
  (length(content)-length(replace(content,'$','')))%2=1
  OR ((length(content)-length(replace(content,'$$',''))) / 2)%2=1
  OR (content ~ '\\begin' AND content !~ '\$')
)"""
C = (r"""(content !~ '[\u4e00-\u9fff]' AND (content ~ '[a-z]_[0-9]' OR content ~ '[{}|^\\]{3,}') AND length(content)>12)"""
     r""" AND content !~ '(^[A-D]．| [A-D]．|^\$|\\frac|\\sqrt|\\sin|\\cos)'""")


def probe_sql() -> str:
    return f"""
SELECT 'A_no_figure', count(*)::text FROM teacher_question_bank WHERE {WHERE_BASE} AND {A};
SELECT 'B_broken_formula', count(*)::text FROM teacher_question_bank WHERE {WHERE_BASE} AND {B};
SELECT 'C_hallucination', count(*)::text FROM teacher_question_bank WHERE {WHERE_BASE} AND {C};
SELECT 'union_ABC', count(*)::text FROM teacher_question_bank WHERE {WHERE_BASE} AND ({A} OR {B} OR {C});
SELECT 'total_active', count(*)::text FROM teacher_question_bank WHERE {WHERE_BASE};
"""


def export_sql() -> str:
    return f"""
SELECT id, 'A' FROM teacher_question_bank WHERE {WHERE_BASE} AND {A}
UNION SELECT id, 'B' FROM teacher_question_bank WHERE {WHERE_BASE} AND {B} AND NOT ({A})
UNION SELECT id, 'C' FROM teacher_question_bank WHERE {WHERE_BASE} AND {C} AND NOT ({A}) AND NOT ({B});
"""


def sample_sql(n: int) -> str:
    return f"""
SELECT id, reason, left(regexp_replace(content,'[\r\n\t]',' ','g'),220) FROM (
  SELECT id, 'A' AS reason, content FROM teacher_question_bank WHERE {WHERE_BASE} AND {A}
  UNION ALL SELECT id, 'B', content FROM teacher_question_bank WHERE {WHERE_BASE} AND {B}
  UNION ALL SELECT id, 'C', content FROM teacher_question_bank WHERE {WHERE_BASE} AND {C}
) t ORDER BY random() LIMIT {n};
"""


# ---------- D：图片死链（服务器端本地文件检查）----------
DEADLINK_SH = r"""
cd /var/teacher-api
sudo -u postgres psql -d teacherapi -At -c "SELECT id, content FROM teacher_question_bank WHERE COALESCE(is_dirty,false)=false AND content ~ '<img'" > /tmp/qa_img_rows.tsv
python3 - <<'PY'
import re, os, json
rows=[]
with open('/tmp/qa_img_rows.tsv',encoding='utf-8',errors='replace') as f:
    for line in f:
        parts=line.rstrip('\n').split('\t',1)
        if len(parts)!=2: continue
        qid,content=parts
        for m in re.finditer(r'<img[^>]+src=["\']([^"\']+)["\']',content,re.I):
            url=m.group(1)
            # 本站 storage 图 → 映射本地文件
            mm=re.search(r'/storage/exam-papers/(.+)$',url)
            if mm:
                fp='/var/teacher-api/storage/exam-papers/'+mm.group(1).split('?')[0]
                if not os.path.exists(fp):
                    rows.append({'id':qid,'url':url,'reason':'D'})
                    break
            elif url.startswith('http') and 'huqiyunshiai.online' not in url and 'supabase' not in url:
                rows.append({'id':qid,'url':url,'reason':'D'})
                break
with open('/tmp/qa_deadlinks.json','w',encoding='utf-8') as f:
    json.dump(rows,f,ensure_ascii=False)
print(len(rows))
PY
"""


def check_deadlinks() -> list[dict]:
    b64 = base64.b64encode(DEADLINK_SH.encode("utf-8")).decode("ascii")
    out = ssh(f"echo {b64} | base64 -d > /tmp/qa_deadlink.sh && bash /tmp/qa_deadlink.sh", timeout=600)
    raw = ssh("cat /tmp/qa_deadlinks.json", timeout=60)
    return json.loads(raw or "[]")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--probe", action="store_true")
    ap.add_argument("--sample", type=int, default=0)
    ap.add_argument("--export", action="store_true")
    ap.add_argument("--deadlink", action="store_true")
    args = ap.parse_args()

    if args.probe or not (args.sample or args.export or args.deadlink):
        print("=== 死刑判定探针（只读）===")
        for line in psql(probe_sql()).splitlines():
            if line.strip(): print("  " + line.strip())
    if args.sample:
        print(f"\n=== 抽检 {args.sample} 条 ===")
        for line in psql(sample_sql(args.sample)).splitlines():
            if line.strip(): print("  " + line.strip())
    if args.deadlink:
        print("\n=== 图片死链扫描 ===")
        dead = check_deadlinks()
        print(f"  死链题数: {len(dead)}")
        for d in dead[:5]: print("  ", d["id"], d["url"][:110])
    if args.export:
        rows = []
        for line in psql(export_sql()).splitlines():
            if "|" in line:
                qid, reason = line.split("|", 1)
                rows.append({"id": qid, "reason": reason})
        dead = check_deadlinks()
        seen = {r["id"] for r in rows}
        for d in dead:
            if d["id"] not in seen:
                rows.append(d); seen.add(d["id"])
        OUT.write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
        by = {}
        for r in rows: by[r["reason"]] = by.get(r["reason"], 0) + 1
        print(f"\n[EXPORT] {len(rows)} 条 → {OUT}  分类: {by}")


if __name__ == "__main__":
    main()
