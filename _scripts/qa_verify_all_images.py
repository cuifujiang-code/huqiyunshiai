#!/usr/bin/env python3
"""全量验证题库外链图片：逐个 GET，校验 HTTP 状态 + Content-Type + 图片魔数。
只把真正打不开 / 非图片的 URL 判为死链。输出 JSON 报告。
"""
import json, sys, urllib.request, urllib.error, ssl, time
from concurrent.futures import ThreadPoolExecutor, as_completed

URLS_FILE = '/tmp/img_urls.txt'
OUT_FILE = '/tmp/img_verify_result.json'
CTX = ssl.create_default_context()
CTX.check_hostname = False
CTX.verify_mode = ssl.CERT_NONE
UA = 'Mozilla/5.0 (compatible; QA-ImageVerifier/1.0)'

MAGICS = [
    (b'\x89PNG\r\n\x1a\n', 'png'),
    (b'\xff\xd8\xff', 'jpeg'),
    (b'GIF87a', 'gif'), (b'GIF89a', 'gif'),
    (b'RIFF', 'webp'),
    (b'BM', 'bmp'),
]

def check(url):
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=15, context=CTX) as resp:
                status = resp.status
                ct = resp.headers.get('Content-Type', '')
                head = resp.read(16)
            fmt = next((n for m, n in MAGICS if head.startswith(m)), None)
            ok = status == 200 and (('image/' in ct) or fmt is not None) and fmt is not None
            return {'url': url, 'status': status, 'ct': ct, 'fmt': fmt, 'ok': bool(ok),
                    'magic': head[:8].hex()}
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504) and attempt < 2:
                time.sleep(0.8 * (attempt + 1)); continue
            return {'url': url, 'status': e.code, 'ct': '', 'fmt': None, 'ok': False, 'reason': 'http_error'}
        except Exception as e:
            if attempt < 2:
                time.sleep(0.8 * (attempt + 1)); continue
            return {'url': url, 'status': 0, 'ct': '', 'fmt': None, 'ok': False, 'reason': type(e).__name__}
    return {'url': url, 'status': 0, 'ok': False, 'reason': 'exhausted'}

def main():
    urls = [l.strip() for l in open(URLS_FILE, encoding='utf-8') if l.strip()]
    print(f'URL_TOTAL={len(urls)}', flush=True)
    results = []
    with ThreadPoolExecutor(max_workers=16) as ex:
        futs = {ex.submit(check, u): u for u in urls}
        for i, f in enumerate(as_completed(futs), 1):
            results.append(f.result())
            if i % 300 == 0:
                print(f'PROGRESS={i}/{len(urls)}', flush=True)
    ok = [r for r in results if r['ok']]
    bad = [r for r in results if not r['ok']]
    report = {
        'total': len(results),
        'ok_count': len(ok),
        'bad_count': len(bad),
        'bad': bad,
        'by_host': {},
    }
    for r in results:
        host = r['url'].split('/')[2] if '//' in r['url'] else 'unknown'
        d = report['by_host'].setdefault(host, {'ok': 0, 'bad': 0})
        d['ok' if r['ok'] else 'bad'] += 1
    with open(OUT_FILE, 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print('=== SUMMARY ===', flush=True)
    print(json.dumps({'total': report['total'], 'ok': report['ok_count'],
                      'bad': report['bad_count'], 'by_host': report['by_host']},
                     ensure_ascii=False), flush=True)
    print('=== BAD SAMPLES ===', flush=True)
    for r in bad[:20]:
        print(f"{r.get('status')} | {r.get('reason','')} | {r['url']}", flush=True)

if __name__ == '__main__':
    main()
