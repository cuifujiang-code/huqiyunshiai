#!/usr/bin/env python3
"""把 supabase 图片迁到本站 /storage/exam-papers/figures/。
幂等：已存在且非空的文件跳过。输出 URL 映射 JSON: {supabase_url: online_url}。
"""
import json, os, urllib.request, ssl, hashlib, time
from concurrent.futures import ThreadPoolExecutor, as_completed

URLS_FILE = '/tmp/img_urls.txt'
DEST_DIR = '/var/teacher-api/storage/exam-papers/figures'
MAP_FILE = '/tmp/img_migrate_map.json'
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
UA = 'Mozilla/5.0 (compatible; QA-ImageMigrator/1.0)'
MAGICS = [(b'\x89PNG\r\n\x1a\n', 'png'), (b'\xff\xd8\xff', 'jpg'),
          (b'GIF87a', 'gif'), (b'GIF89a', 'gif'), (b'RIFF', 'webp'), (b'BM', 'bmp')]

def fname_for(url):
    # URL 末段文件名 + URL 哈希前8位，避免不同目录同名冲突
    base = url.rsplit('/', 1)[-1].split('?')[0] or 'img'
    h = hashlib.md5(url.encode()).hexdigest()[:8]
    safe = ''.join(c for c in base if c.isalnum() or c in '._-')[:60]
    return f'sb_{h}_{safe}'

def migrate(url):
    fn = fname_for(url)
    dest = os.path.join(DEST_DIR, fn)
    if os.path.exists(dest) and os.path.getsize(dest) > 64:
        return {'url': url, 'file': fn, 'ok': True, 'cached': True}
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=30, context=CTX) as resp:
                if resp.status != 200:
                    raise ValueError(f'status {resp.status}')
                data = resp.read()
            if len(data) < 64 or not any(data.startswith(m) for m, _ in MAGICS):
                raise ValueError('not a valid image')
            tmp = dest + '.tmp'
            with open(tmp, 'wb') as f:
                f.write(data)
            os.replace(tmp, dest)
            return {'url': url, 'file': fn, 'ok': True, 'cached': False, 'bytes': len(data)}
        except Exception as e:
            if attempt < 2:
                time.sleep(1.0 * (attempt + 1)); continue
            return {'url': url, 'file': fn, 'ok': False, 'reason': f'{type(e).__name__}: {e}'}

def main():
    urls = [l.strip() for l in open(URLS_FILE, encoding='utf-8')
            if l.strip() and 'supabase.co' in l]
    print(f'SUPABASE_URLS={len(urls)}', flush=True)
    os.makedirs(DEST_DIR, exist_ok=True)
    results = []
    with ThreadPoolExecutor(max_workers=20) as ex:
        futs = [ex.submit(migrate, u) for u in urls]
        for i, f in enumerate(as_completed(futs), 1):
            results.append(f.result())
            if i % 300 == 0:
                print(f'PROGRESS={i}/{len(urls)}', flush=True)
    ok = [r for r in results if r['ok']]
    bad = [r for r in results if not r['ok']]
    mp = {r['url']: f'https://huqiyunshiai.online/storage/exam-papers/figures/{r["file"]}'
          for r in ok}
    with open(MAP_FILE, 'w', encoding='utf-8') as f:
        json.dump(mp, f, ensure_ascii=False, indent=2)
    total_bytes = sum(r.get('bytes', 0) for r in ok if not r.get('cached'))
    print('=== SUMMARY ===', flush=True)
    print(json.dumps({'total': len(results), 'ok': len(ok), 'bad': len(bad),
                      'downloaded_bytes': total_bytes,
                      'downloaded_mb': round(total_bytes / 1024 / 1024, 1)},
                     ensure_ascii=False), flush=True)
    for r in bad[:20]:
        print('BAD', r['url'], r.get('reason'), flush=True)

if __name__ == '__main__':
    main()
