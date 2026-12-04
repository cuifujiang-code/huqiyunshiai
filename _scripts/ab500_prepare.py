# -*- coding: utf-8 -*-
"""
500 题 A/B 测试 · 分层抽题
从本地已清洗队列抽取 500 道干净题干：
  新定义 60 / 立几动点 110 / 导数压轴 110 / 常规 220
输出 _reports/agent/ab500_questions.json
"""
import json, glob, os, re, random, hashlib

ROOT = r'D:/华祺云师_考情卷库/_reports/batch/import_queue'
OUT = r'E:/华祺云师AI/_reports/agent/ab500_questions.json'
os.makedirs(os.path.dirname(OUT), exist_ok=True)

BAD = re.compile(r'【详解】|【分析】|【解答】|【解析】|参考答案|评分标准|得分细则|解析:|解:|命题说明|多维细目表')
RE_NEWDEF = re.compile(r'新定义|定义一种|定义新运算|牛顿列|不动点|稳定点|规定[:：]')
RE_SOLID = re.compile(r'二面角|动点|法向量|翻折|折叠|空间向量|棱柱|棱锥|正方体|轨迹|点P|点M')
RE_DERIV = re.compile(r'导数|恒成立|极值点|零点个数|分离参数|f.{0,3}\(.x.\).*≥|求实数.{0,4}取值范围')

def clean(c):
    c = (c or '').strip()
    c = re.sub(r'\s+', ' ', c)
    return c

buckets = {'newdef': [], 'solid': [], 'deriv': [], 'normal': []}
seen = set()
files = glob.glob(os.path.join(ROOT, '*.json'))
for f in files:
    try:
        d = json.load(open(f, encoding='utf-8'))
    except Exception:
        continue
    fname = os.path.basename(f)
    for q in (d.get('questions') or []):
        c = clean(q.get('content'))
        if not (100 <= len(c) <= 1600):
            continue
        if BAD.search(c):
            continue
        # 排除纯选项碎片/答案碎片
        if c.count('$') < 2 and len(c) < 150:
            continue
        h = hashlib.md5(c[:300].encode('utf-8')).hexdigest()
        if h in seen:
            continue
        seen.add(h)
        item = {
            'id': h[:12],
            'source': fname,
            'content': c[:1600],
            'knowledge_point': clean(q.get('knowledge_point'))[:60],
            'question_type': clean(q.get('question_type'))[:30],
            'difficulty': clean(q.get('difficulty'))[:20],
        }
        text = c + ' ' + item['knowledge_point']
        if RE_NEWDEF.search(text):
            buckets['newdef'].append(item)
        elif RE_SOLID.search(text):
            buckets['solid'].append(item)
        elif RE_DERIV.search(text):
            buckets['deriv'].append(item)
        else:
            buckets['normal'].append(item)

random.seed(20261126)
for k in buckets:
    random.shuffle(buckets[k])

QUOTA = {'newdef': 60, 'solid': 110, 'deriv': 110, 'normal': 220}
picked = []
for k, n in QUOTA.items():
    pool = buckets[k]
    take = pool[:n]
    picked.extend(take)
    print(f'{k:8} available={len(pool):5} picked={len(take)}')

random.shuffle(picked)
# 分层标注
for it in picked:
    text = it['content'] + ' ' + it['knowledge_point']
    if RE_NEWDEF.search(text):
        it['tier'] = 'newdef'
    elif RE_SOLID.search(text):
        it['tier'] = 'solid'
    elif RE_DERIV.search(text):
        it['tier'] = 'deriv'
    else:
        it['tier'] = 'normal'

json.dump(picked, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(f'\n[TOTAL] {len(picked)} -> {OUT}')
from collections import Counter
print('tiers:', dict(Counter(it['tier'] for it in picked)))
print('sample:')
for it in picked[:2]:
    print(' ', it['tier'], '|', it['content'][:100])
