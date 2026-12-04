#!/usr/bin/env python3
"""读取 /tmp/qa_affected.tsv (id<TAB>content, CSV 引号包裹) + 映射表，
生成 base64 编码的批量 UPDATE SQL，规避引号/换行转义问题。
"""
import json, csv, base64

TSV = '/tmp/qa_affected.tsv'
MAP = '/tmp/img_migrate_map.json'
OUT = '/tmp/qa_replace_batch.sql'

def main():
    mp = json.load(open(MAP, encoding='utf-8'))
    rows = []
    with open(TSV, encoding='utf-8', newline='') as f:
        for rec in csv.reader(f, delimiter='\t'):
            if len(rec) < 2:
                continue
            qid, content = rec[0], rec[1]
            new = content
            n = 0
            for old, repl in mp.items():
                if old in new:
                    new = new.replace(old, repl)
                    n += 1
            if n > 0:
                rows.append((qid, new, n))
    print(f'AFFECTED_ROWS={len(rows)} total_replacements={sum(r[2] for r in rows)}')
    lines = [
        '\\pset pager off',
        '\\set ON_ERROR_STOP on',
        '-- 批量替换剩余 supabase URL（content 用 base64 编码，SQL 内 decode）',
        'CREATE TEMP TABLE qa_repl (id uuid, content_b64 text);',
    ]
    # 分批 INSERT，每批 50 行，避免单条语句过长
    for i in range(0, len(rows), 50):
        chunk = rows[i:i+50]
        vals = ','.join(
            "('{}',{})".format(r[0], "'" + base64.b64encode(r[1].encode()).decode() + "'")
            for r in chunk
        )
        lines.append(f'INSERT INTO qa_repl(id,content_b64) VALUES {vals};')
    lines.append("""
UPDATE teacher_question_bank t
   SET content = convert_from(decode(r.content_b64,'base64'),'UTF8')
  FROM qa_repl r
 WHERE t.id = r.id;
""")
    lines.append("""
SELECT count(*) AS sb_remaining FROM teacher_question_bank
 WHERE content LIKE '%mvcdpeddwugpenvsegim.supabase.co%';
""")
    with open(OUT, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    print(f'SQL_WRITTEN={OUT} lines={len(lines)}')

if __name__ == '__main__':
    main()
