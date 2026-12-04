import csv, json, re
mp = json.load(open('/tmp/img_migrate_map.json', encoding='utf-8'))
print('MAP_COUNT', len(mp))
print('MAP sample:', list(mp.keys())[0])
with open('/tmp/qa_affected.tsv', encoding='utf-8', newline='') as f:
    rec = next(csv.reader(f, delimiter='\t'))
c = rec[1]
# 提取 content 里所有 supabase URL（到引号/空格/标签结束）
urls = re.findall(r'https://mvcdpeddwugpenvsegim\.supabase\.co/[^\s"\'<>]+', c)
print('found urls in content:', len(urls))
for u in urls[:3]:
    u2 = u.rstrip('.;，。）')
    print('  url:', u2[:110])
    print('  in map?', u2 in mp)
    # 试去尾部括号
    print('  in map (strip paren)?', u2.rstrip(')') in mp)
print('content len', len(c))
