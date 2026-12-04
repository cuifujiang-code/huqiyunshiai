# -*- coding: utf-8 -*-
"""
全量跑批完成后的脏题清洗（幂等）。

只处理本次跑批新入库的题目（source_type LIKE 'zj%' 且 created_at >= --since），
不改变此前已按 is_dirty=true 打标过滤的 7,278 道历史脏题。

动作：
  1) 把新入库且 is_dirty=true 的题归档到 teacher_question_bank_invalid
  2) 从活跃题库删除这些题
  3) 校验：新入库题 is_dirty=true 数必须为 0

用法：python zj_dirty_cleanup.py --since 2026-11-29 [--apply]
  不带 --apply 时只做只读预演。
"""
from __future__ import annotations

import argparse
import subprocess
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

SSH_KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"
REMOTE = "ubuntu@106.54.29.9"


def psql(sql: str) -> str:
    r = subprocess.run(
        ["ssh", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", REMOTE,
         "sudo -u postgres psql -d teacherapi -At -c " + '"' + sql.replace("\n", " ") + '"'],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180)
    if r.returncode != 0:
        raise RuntimeError(r.stderr[-500:])
    return (r.stdout or "").strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", default="2026-11-29")
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()
    since = args.since.replace("'", "")

    where = f"source_type LIKE 'zj%' AND created_at >= '{since}'"
    cnt = psql(f"SELECT count(*) FROM teacher_question_bank WHERE {where}")
    dirty = psql(f"SELECT count(*) FROM teacher_question_bank WHERE {where} AND is_dirty = true")
    print(f"NEW_QUESTIONS={cnt} NEW_DIRTY={dirty} SINCE={since}")
    if not args.apply:
        print("DRY_RUN_ONLY（加 --apply 才会真正清洗）")
        return
    if int(dirty or 0) == 0:
        print("NO_DIRTY_TO_CLEAN")
        return

    sql = f"""
    BEGIN;
    INSERT INTO teacher_question_bank_invalid (
      id, teacher_id, subject, grade, knowledge_point, question_type, difficulty,
      content, options, answer, analysis, source, tags, visibility, source_type,
      topic_tag, search_text, latex_blocks, content_md5, is_invalid,
      created_at, updated_at, invalid_reason, archived_at)
    SELECT id, teacher_id, subject, grade, knowledge_point, question_type, difficulty,
      content, options, answer, analysis, source, tags, visibility, source_type,
      topic_tag, search_text, latex_blocks, content_md5, is_invalid,
      created_at, updated_at, '跑批后脏题清洗', NOW()
    FROM teacher_question_bank
    WHERE {where} AND is_dirty = true
    ON CONFLICT (id) DO NOTHING;
    DELETE FROM teacher_question_bank WHERE {where} AND is_dirty = true;
    COMMIT;
    """
    print(psql(sql)[-300:])
    print("REMAIN_DIRTY", psql(f"SELECT count(*) FROM teacher_question_bank WHERE {where} AND is_dirty = true"))


if __name__ == "__main__":
    main()
