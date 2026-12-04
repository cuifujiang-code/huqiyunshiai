import csv, json, re
mp = json.load(open('/tmp/img_migrate_map.json', encoding='utf-8'))
rows = list(csv.reader(open('/tmp/qa_affected.tsv', encoding='utf-8', newline=''), delimiter='\t'))
print('ROWS', len(rows))
full_urls = set(mp.keys())
exact_match = 0
truncated = 0
other = 0
samples = []
for rec in rows:
    if len(rec) < 2: continue
    c = rec[1]
    urls = re.findall(r'https://mvcdpeddwugpenvsegim\.supabase\.co/[^\s"\'<>]+', c)
    for u in urls:
        u2 = u.rstrip('.;，。）"\'')
        if u2 in full_urls:
            exact_match += 1
        else:
            # 是否为某个完整 URL 的前缀
            if any(k.startswith(u2) and len(u2) < len(k) for k in list(full_urls)[:200]):
                truncated += 1
                if len(samples) < 3:
                    samples.append((rec[0], len(u2), u2[-40:]))
            else:
                other += 1
                if len(samples) < 6:
                    samples.append((rec[0], len(u2), u2[-40:]))
print('exact_match', exact_match, 'truncated_prefix', truncated, 'other', other)
for s in samples:
    print('SAMPLE', s)
# 完整URL的典型长度
print('typical full url len', len(list(full_urls)[0]))
