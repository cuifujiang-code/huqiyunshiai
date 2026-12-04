#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 figureBackfill.js 生成的函数图 PNG 上传到服务器，并回写题库 content（幂等）。
- PNG scp 到 /var/teacher-api/storage/exam-papers/figures/
- SQL: 仅对 content 仍无 img 的题目，把 <img> 追加到题干末尾
"""
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(r"E:\华祺云师AI")
GEN = ROOT / "_reports/figure_fix/generated"
REMOTE = "ubuntu@106.54.29.9"
KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"
REMOTE_DIR = "/var/teacher-api/storage/exam-papers/figures"
SSH = ["ssh", "-i", KEY, "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=20", REMOTE]


def scp(src, dst):
    return subprocess.run(
        ["scp", "-i", KEY, "-o", "StrictHostKeyChecking=no", "-o", "ConnectTimeout=20", str(src), f"{REMOTE}:{dst}"],
        capture_output=True, text=True, timeout=120)


def main():
    manifest = json.loads((GEN / "manifest.json").read_text(encoding="utf-8"))
    if not manifest:
        print("NO_FIGURES")
        return 0
    print(f"UPLOADING {len(manifest)} figures")
    for item in manifest:
        r = scp(GEN / item["fileName"], f"{REMOTE_DIR}/{item['fileName']}")
        if r.returncode != 0:
            print("SCP_FAIL", item["fileName"], r.stderr[-200:])
            return 1
    # 生成幂等 SQL
    lines = ["\\set ON_ERROR_STOP on", "BEGIN;"]
    for item in manifest:
        img = item["imgTag"].replace("'", "''")
        qid = item["id"].replace("'", "''")
        lines.append(
            f"UPDATE teacher_question_bank SET content = content || ' {img}' "
            f"WHERE id = '{qid}' AND content !~* '<img|data:image';"
        )
    lines.append("COMMIT;")
    lines.append("SELECT 'figures_backfilled', count(*)::text FROM teacher_question_bank WHERE content LIKE '%/figures/%';")
    sql_path = GEN / "backfill.sql"
    sql_path.write_text("\n".join(lines), encoding="utf-8")
    # 上传英文临时路径再执行
    r = scp(sql_path, "/tmp/zj_figure_backfill.sql")
    if r.returncode != 0:
        print("SQL_SCP_FAIL", r.stderr[-200:])
        return 1
    r = subprocess.run(SSH + ["sudo -u postgres psql -d teacherapi -At -f /tmp/zj_figure_backfill.sql"],
                       capture_output=True, text=True, timeout=180)
    print("SQL_OUT", r.stdout.strip())
    if r.returncode != 0:
        print("SQL_ERR", r.stderr[-400:])
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
