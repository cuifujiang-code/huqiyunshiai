# -*- coding: utf-8 -*-
"""import_author_questions.py — 作者题库幂等导入（生产）

用法（本地）：
  python _scripts/import_author_questions.py --sql <import.sql> --images <图片目录> [--source author_bank]

流程：
  1. 导入前 pg_dump 备份（/var/backups/teacherapi_pre_author_bank_<ts>.dump）
  2. SQL 加载到 staging schema（不改生产表，失败可回滚）
  3. 图片上传到 /var/teacher-api/uploads/author_bank/（不覆盖已有）
  4. staging → public.author_questions，按 content_hash/id 幂等（ON CONFLICT DO NOTHING）
  5. 输出条数 + 抽样 5 条 + 回滚方式
"""
import argparse
import hashlib
import os
import posixpath
import sys
import time

sys.path.insert(0, r"C:\Users\Administrator\WorkBuddy\2026-10-31-00-22-54\migrate")
from ssh_run import get_client  # noqa: E402

KEY = os.environ.get("ROUND3_KEY", r"D:\360安全浏览器下载\huaqiyunshiai.pem")
REMOTE_SQL = "/tmp/author_import.sql"
REMOTE_IMG = "/tmp/author_bank_images"
REMOTE_UPLOADS = "/var/teacher-api/uploads/author_bank"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sql", required=True)
    ap.add_argument("--images", required=True)
    ap.add_argument("--source", default="author_bank")
    ap.add_argument("--upsert", action="store_true", help="v2：按 id 更新 figure_path/stem/solution（不用 DO NOTHING）")
    args = ap.parse_args()
    if not os.path.isfile(args.sql):
        raise SystemExit(f"SQL 不存在: {args.sql}")
    if not os.path.isdir(args.images):
        raise SystemExit(f"图片目录不存在: {args.images}")

    cli = get_client(KEY)

    def ex(cmd, timeout=900):
        _in, out, err = cli.exec_command(cmd, timeout=timeout)
        return out.read().decode("utf-8", "replace"), err.read().decode("utf-8", "replace")

    ts = time.strftime("%Y%m%d_%H%M")
    backup = f"/var/backups/teacherapi_pre_author_bank_{ts}.dump"
    print(f"[1/5] 备份数据库 -> {backup}")
    o, e = ex(f"sudo -u postgres pg_dump -Fc teacherapi -f /tmp/{os.path.basename(backup)} && sudo mv /tmp/{os.path.basename(backup)} {backup}")
    if e.strip():
        raise SystemExit("备份失败: " + e.strip()[:300])

    print("[2/5] 上传 import.sql / 图片")
    sftp = cli.open_sftp()
    sftp.put(args.sql, REMOTE_SQL)
    ex(f"rm -rf {REMOTE_IMG} && mkdir -p {REMOTE_IMG}")
    for name in os.listdir(args.images):
        p = os.path.join(args.images, name)
        if os.path.isfile(p):
            sftp.put(p, posixpath.join(REMOTE_IMG, name))
    sftp.close()

    raw_sql = open(args.sql, encoding="utf-8", errors="replace").read()
    # 显式 public.author_questions 改写为 staging；隐式引用由 search_path 处理
    staged_sql = raw_sql.replace("public.author_questions", "author_import_staging.author_questions")
    sftp = cli.open_sftp()
    with sftp.open(REMOTE_SQL, "w") as f:
        f.write(staged_sql)
    sftp.close()

    print("[3/5] 建 staging 并执行 import.sql")
    prep = (
        "DROP SCHEMA IF EXISTS author_import_staging CASCADE;"
        "CREATE SCHEMA author_import_staging;"
        "CREATE TABLE author_import_staging.author_questions "
        "(LIKE public.author_questions INCLUDING DEFAULTS);"
    )
    o, e = ex(f"sudo -u postgres psql -d teacherapi -v ON_ERROR_STOP=1 -c \"{prep}\"")
    if e.strip():
        raise SystemExit("staging 创建失败: " + e.strip()[:300])
    o, e = ex(
        "sudo -u postgres psql -d teacherapi -v ON_ERROR_STOP=1 "
        f"-c \"SET search_path TO author_import_staging,public\" -f {REMOTE_SQL}"
    )
    if e.strip():
        raise SystemExit("import.sql 执行失败: " + e.strip()[:500])

    print("[4/5] 图片移入 uploads/author_bank（不覆盖）")
    ex(f"sudo mkdir -p {REMOTE_UPLOADS} && sudo cp -n {REMOTE_IMG}/* {REMOTE_UPLOADS}/ 2>/dev/null || true")
    ex(f"sudo chown -R $(id -u):$(id -g) /var/teacher-api/uploads")

    print("[5/5] staging → public（v1 幂等跳过 / v2 upsert 更新图路径）")
    where_sql = "" if args.upsert else "WHERE NOT EXISTS (SELECT 1 FROM public.author_questions q WHERE q.id = author_import_staging.author_questions.id)"
    conflict_sql = ("ON CONFLICT (id) DO UPDATE SET figure_path=EXCLUDED.figure_path, stem=EXCLUDED.stem, solution=EXCLUDED.solution, updated_at=now()"
                    if args.upsert else "ON CONFLICT DO NOTHING")
    merge = f"""
INSERT INTO public.author_questions
  (id, source, stem, options, solution, review, answer, figure_path, topic, type, style_tag, content_hash)
SELECT
  COALESCE(id, md5(coalesce(source,'')||'|'||coalesce(stem,'')||'|'||coalesce(options::text,'')||'|'||coalesce(answer,''))),
  COALESCE(NULLIF(source,''), '{args.source}'),
  stem, COALESCE(options,'[]'::jsonb), solution, review, answer,
  CASE WHEN figure_path IS NULL OR figure_path='' THEN NULL
       ELSE 'author_bank/' || regexp_replace(figure_path, '^.*/', '') END,
  topic, type, style_tag,
  md5(coalesce(source,'')||'|'||coalesce(stem,'')||'|'||coalesce(options::text,'')||'|'||coalesce(answer,''))
FROM author_import_staging.author_questions
WHERE stem IS NOT NULL AND stem <> ''
{where_sql}
{conflict_sql};
"""
    sftp = cli.open_sftp()
    with sftp.open("/tmp/author_merge.sql", "w") as f:
        f.write(merge)
    sftp.close()
    o, e = ex("sudo -u postgres psql -d teacherapi -v ON_ERROR_STOP=1 -f /tmp/author_merge.sql")
    if e.strip():
        raise SystemExit("merge 失败: " + e.strip()[:500])

    o, _ = ex("sudo -u postgres psql -d teacherapi -tA -F '|' -c \"select count(*) from author_questions\"")
    total = o.strip().splitlines()[-1] if o.strip() else "0"
    o2, _ = ex(
        "sudo -u postgres psql -d teacherapi -tA -F '|' -c "
        "\"select id,coalesce(source,''),left(stem,40),coalesce(topic,''),coalesce(type,''),coalesce(figure_path,'') "
        "from author_questions order by created_at desc limit 5\""
    )
    print("TOTAL", total)
    print("SAMPLE")
    print(o2.strip())
    print("BACKUP", backup)
    print("ROLLBACK: sudo -u postgres pg_restore --clean --if-exists -d teacherapi " + backup)
    print("OR: sudo -u postgres psql -d teacherapi -c \"DELETE FROM author_questions WHERE source='" + args.source + "'\"")
    cli.close()


if __name__ == "__main__":
    main()
