#!/usr/bin/env python3
"""读取映射表，生成数据库 URL 替换 SQL（分批事务，每 200 条一个 COMMIT）。"""
import json

MAP_FILE = '/tmp/img_migrate_map.json'
OUT_FILE = '/tmp/qa_replace_supabase_urls.sql'

def q(s):
    """SQL 单引号转义"""
    return "'" + s.replace("'", "''") + "'"

def main():
    mp = json.load(open(MAP_FILE, encoding='utf-8'))
    items = list(mp.items())
    print(f'MAP_COUNT={len(items)}')
    lines = [
        '\\pset pager off',
        '\\set ON_ERROR_STOP on',
        '-- 迁移 supabase 图片 URL → 本站 URL（幂等：只 UPDATE 仍含旧 URL 的行）',
        "CREATE TABLE IF NOT EXISTS qa_img_url_map (old_url text primary key, new_url text not null);",
    ]
    # 用临时映射表 + 单条 SQL 替换，避免 1568 条 UPDATE
    lines.append("TRUNCATE qa_img_url_map;")
    for i in range(0, len(items), 100):
        chunk = items[i:i+100]
        vals = ','.join(f'({q(old)},{q(new)})' for old, new in chunk)
        lines.append(f"INSERT INTO qa_img_url_map(old_url,new_url) VALUES {vals} ON CONFLICT DO NOTHING;")
    lines.append("""
-- 逐行替换：用 regexp_replace 无法直接按映射替换，改用 PL/pgSQL 游标
DO $$
DECLARE r record; n int; total int := 0;
BEGIN
  FOR r IN SELECT old_url, new_url FROM qa_img_url_map LOOP
    UPDATE teacher_question_bank
       SET content = replace(content, r.old_url, r.new_url)
     WHERE content LIKE '%' || r.old_url || '%';
    GET DIAGNOSTICS n = ROW_COUNT;
    total := total + n;
  END LOOP;
  RAISE NOTICE 'UPDATED_ROWS_TOTAL=%', total;
END $$;
""")
    lines.append("""
SELECT count(*) AS supabase_remaining FROM teacher_question_bank
 WHERE content LIKE '%mvcdpeddwugpenvsegim.supabase.co%';
SELECT count(*) AS online_fig_refs FROM teacher_question_bank
 WHERE content LIKE '%huqiyunshiai.online/storage/exam-papers/figures%';
""")
    with open(OUT_FILE, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    print(f'SQL_WRITTEN={OUT_FILE} lines={len(lines)}')

if __name__ == '__main__':
    main()
