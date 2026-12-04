# -*- coding: utf-8 -*-
"""
题库全量质检 · 第一步只读探针（绝不改动数据）

四条死刑指标：
  A 有图无语：题干含「如图/下图/图象如图」但正文无 <img> 且无 [图片] 占位符
  B 公式崩坏：$ 未闭合、$$ 未闭合、\begin 裸奔（无 $ 包裹）
  C 幻觉乱码：无中文逻辑，由 {} _ ^ 等符号拼凑
  D 图片死链：<img> 的 URL 无法访问（由 qa_deadlink_probe.py 单独做 HTTP 检查）

用法：python qa_probe.py [--limit N] [--sample]
"""
from __future__ import annotations

import argparse
import base64
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

SSH_KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"
REMOTE = "ubuntu@106.54.29.9"


def ssh(cmd: str, timeout: int = 180) -> str:
    r = subprocess.run(
        ["ssh", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=20", REMOTE, cmd],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if r.returncode != 0:
        raise RuntimeError(r.stderr[-800:])
    return (r.stdout or "").strip()


def psql_file(sql: str) -> str:
    """用 base64 传 SQL，规避中文/引号转义地狱。"""
    b64 = base64.b64encode(sql.encode("utf-8")).decode("ascii")
    ssh(f"echo {b64} | base64 -d > /tmp/qa_probe.sql")
    return ssh("sudo -u postgres psql -d teacherapi -At -F '|' -f /tmp/qa_probe.sql", timeout=300)


# 四条 SQL 片段。注意：content 里的 <img> 与 [图片:N] 占位符都要算「有图」。
SQL_A = r"""
(content ~ '(如图|下图|上图|图象如图|图像如图|见图|图中所示)' 
 AND content !~ '<img' 
 AND content !~ '\[图片')
"""

SQL_B = r"""
(
  -- $ 个数为奇数（未闭合）
  (length(content) - length(replace(content, '$', ''))) % 2 = 1
  -- $$ 未闭合：$$ 出现次数为奇数
  OR ((length(content) - length(replace(content, '$$', ''))) / 2) % 2 = 1
  -- \begin 裸奔：有 \begin 但没有 $
  OR (content ~ '\\begin' AND content !~ '\$')
)
"""

SQL_C = r"""
(
  content !~ '[\u4e00-\u9fff]'   -- 完全没有汉字
  AND (
    content ~ '[a-z]_[0-9]'      -- c_0 类下标变量
    OR content ~ '[{}|^\\]{3,}'  -- 大量符号拼凑
  )
  AND length(content) > 12
)
"""

SQL_HAS_IMG = r"content ~ '<img'"


def build_probe_sql(limit: int = 0) -> str:
    lim = f"LIMIT {limit}" if limit else ""
    return f"""
SELECT 'total', count(*)::text FROM teacher_question_bank;
SELECT 'active_not_dirty', count(*)::text FROM teacher_question_bank WHERE COALESCE(is_dirty,false)=false;
SELECT 'A_figure_no_words', count(*)::text FROM teacher_question_bank WHERE COALESCE(is_dirty,false)=false AND {SQL_A};
SELECT 'B_broken_formula', count(*)::text FROM teacher_question_bank WHERE COALESCE(is_dirty,false)=false AND {SQL_B};
SELECT 'C_hallucination', count(*)::text FROM teacher_question_bank WHERE COALESCE(is_dirty,false)=false AND {SQL_C};
SELECT 'has_img', count(*)::text FROM teacher_question_bank WHERE COALESCE(is_dirty,false)=false AND {SQL_HAS_IMG};
SELECT 'A_and_active_hint', count(*)::text FROM teacher_question_bank
  WHERE COALESCE(is_dirty,false)=false AND {SQL_A} AND {SQL_HAS_IMG};
SELECT 'union_ABC', count(*)::text FROM teacher_question_bank
  WHERE COALESCE(is_dirty,false)=false AND ({SQL_A} OR {SQL_B} OR {SQL_C});
"""


def build_sample_sql(limit: int = 12) -> str:
    return f"""
SELECT id, left(regexp_replace(content,'[\r\n\t]',' ','g'),180)
FROM teacher_question_bank
WHERE COALESCE(is_dirty,false)=false AND ({SQL_A} OR {SQL_B} OR {SQL_C})
ORDER BY random() LIMIT {limit};
"""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--sample", action="store_true")
    args = ap.parse_args()
    print("=== 全量探针（只读）===")
    for line in psql_file(build_probe_sql(args.limit)).splitlines():
        if line.strip():
            print("  " + line.strip())
    if args.sample:
        print("\n=== 命中样本（只读）===")
        for line in psql_file(build_sample_sql()).splitlines():
            if line.strip():
                print("  " + line.strip())


if __name__ == "__main__":
    main()
