#!/usr/bin/env python3
"""端到端处理剩余 639 道 supabase 题：提取URL→验证→下载→生成替换SQL(b64)。"""
import csv, json, re, os, hashlib, urllib.request, ssl, time, base64
from concurrent.futures import ThreadPoolExecutor, as_completed

TSV = '/tmp/qa_affected.tsv'
DEST = '/var/teacher-api/storage/exam-papers/figures'
OUT_SQL = '/tmp/qa_replace_remaining.sql'
CTX = ssl.create_default_context(); CTX.check_hostname = False; CTX.verify_mode = ssl.CERT_NONE
UA = 'Mozilla/5.0 (compatible; QA/1.0)'
MAGICS = [(b'\x89PNG\r\n\x1a\n','png'),(b'\xff\xd8\xff','jpg'),(b'GIF87a','gif'),(b'GIF89a','gif'),(b'RIFF','webp'),(b'BM','bmp')]
URL_RE = re.compile(r'https://mvcdpeddwugpenvsegim\.supabase\.co/[^\s"\'<>\\]+')

def fname(url):
    base = url.rsplit('/',1)[-1].split('?')[0] or 'img'
    h = hashlib.md5(url.encode()).hexdigest()[:8]
    return 'sb_' + h + '_' + ''.join(c for c in base if c.isalnum() or c in '._-')[:60]

def fetch(url):
    fn = fname(url); dest = os.path.join(DEST, fn)
    if os.path.exists(dest) and os.path.getsize(dest) > 64:
        return url, True, 'cached'
    for a in range(3):
        try:
            r = urllib.request.Request(url, headers={'User-Agent': UA})
            with urllib.request.urlopen(r, timeout=30, context=CTX) as resp:
                if resp.status != 200: raise ValueError('status '+str(resp.status))
                data = resp.read()
            if len(data) < 64 or not any(data.startswith(m) for m,_ in MAGICS):
                raise ValueError('bad image')
            with open(dest+'.tmp','wb') as f: f.write(data)
            os.replace(dest+'.tmp', dest)
            return url, True, str(len(data))
        except Exception as e:
            if a < 2: time.sleep(1+a); continue
            return url, False, str(e)

def main():
    rows = list(csv.reader(open(TSV, encoding='utf-8', newline=''), delimiter='\t'))
    # 提取所有唯一 URL
    urls = set()
    for rec in rows:
        if len(rec) >= 2:
            for u in URL_RE.findall(rec[1]):
                urls.add(u.rstrip('.;，。）'))
    print('UNIQUE_URLS', len(urls), flush=True)
    # 并发下载
    results = {}
    with ThreadPoolExecutor(max_workers=20) as ex:
        futs = [ex.submit(fetch, u) for u in urls]
        for f in as_completed(futs):
            u, ok, info = f.result(); results[u] = (ok, info)
    ok_n = sum(1 for v in results.values() if v[0])
    bad = [(u,v) for u,v in results.items() if not v[0]]
    print('DOWNLOAD_OK', ok_n, 'BAD', len(bad), flush=True)
    for u,v in bad[:5]: print('BAD', u, v, flush=True)
    # 构建有效映射（仅成功下载的）
    mp = {u: 'https://huqiyunshiai.online/storage/exam-papers/figures/' + fname(u)
          for u,(ok,_) in results.items() if ok}
    # 生成替换 SQL
    updates = []
    for rec in rows:
        if len(rec) < 2: continue
        qid, content = rec[0], rec[1]
        new = content; n = 0
        for old, repl in mp.items():
            if old in new:
                new = new.replace(old, repl); n += 1
        if n: updates.append((qid, new, n))
    print('ROWS_TO_UPDATE', len(updates), 'TOTAL_REPL', sum(r[2] for r in updates), flush=True)
    lines = ['\\pset pager off', '\\set ON_ERROR_STOP on',
             'CREATE TEMP TABLE qa_repl2 (id uuid, content_b64 text);']
    for i in range(0, len(updates), 40):
        chunk = updates[i:i+40]
        vals = ','.join("('{}','{}')".format(
            r[0], base64.b64encode(r[1].encode()).decode()) for r in chunk)
        lines.append('INSERT INTO qa_repl2(id,content_b64) VALUES ' + vals + ';')
    lines.append("""
UPDATE teacher_question_bank t
   SET content = convert_from(decode(r.content_b64,'base64'),'UTF8')
  FROM qa_repl2 r WHERE t.id = r.id;
SELECT count(*) AS sb_remaining FROM teacher_question_bank
 WHERE content LIKE '%mvcdpeddwugpenvsegim.supabase.co%';
""")
    open(OUT_SQL,'w',encoding='utf-8').write('\n'.join(lines))
    print('SQL_WRITTEN', OUT_SQL, flush=True)

if __name__ == '__main__':
    main()
