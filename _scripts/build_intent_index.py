#!/usr/bin/env python3
"""
把清洗产物 intent_store.json 与题库 _all_questions.json join，
生成轻量「考察意图索引」intent_index.json，供组卷按标签选题。

输出结构：
{
  "generatedAt": "...",
  "total": N,
  "questions": [
    { "md5", "method", "intent", "depth", "tier", "stem", "kp", "grade", "term",
      "question_type", "options", "answer", "analysis" }
  ]
}
题库目前只有题干 s（无独立答案/解析），options 从题干里的 A./B. 尽力解析。
"""
import json, re, os
from pathlib import Path
from datetime import datetime

ROOT = Path(r'E:/华祺云师AI')
INTENT = ROOT / '_reports/agent/intent_store.json'
QBANK = Path(r'D:/华祺云师_考情卷库/_temp/_all_questions.json')
OUT = ROOT / '_reports/agent/intent_index.json'

intent = json.load(open(INTENT, encoding='utf-8'))
bank = {q['md5']: q for q in json.load(open(QBANK, encoding='utf-8'))}

def guess_type(stem):
    if re.search(r'A[.．、]\s*B[.．、]', stem):
        return '选择题'
    if '填空' in stem or re.search(r'____|▲|\(\s*\)', stem):
        return '填空题'
    return '解答题'

def parse_options(stem):
    # 从题干尾部抽取 A. B. C. D. 选项（若存在）
    parts = re.split(r'(?=(?:^|\s)A[.．、])', stem)
    if len(parts) < 2:
        return []
    tail = 'A' + ''.join(parts[1:]) if not parts[0].startswith('A') else ''.join(parts)
    opts = re.findall(r'([A-D])[.．、]\s*([^A-D]{1,80}?)(?=\s*[A-D][.．、]|$)', tail)
    return [{'key': k, 'text': v.strip()} for k, v in opts][:4]

questions = []
for md5, rec in intent.items():
    if not rec.get('ok'):
        continue
    q = bank.get(md5, {})
    stem = q.get('s') or rec.get('stem') or ''
    stem = re.sub(r'【公式】', '', stem).strip()
    if not stem:
        continue
    questions.append({
        'md5': md5,
        'method': rec.get('method') or '',
        'intent': rec.get('intent') or '',
        'depth': rec.get('depth') or 0,
        'tier': rec.get('tier') or '',
        'stem': stem[:1200],
        'kp': q.get('kp') or rec.get('kp') or '',
        'grade': q.get('g') or rec.get('grade') or '',
        'term': q.get('t') or rec.get('term') or '',
        'question_type': guess_type(stem),
        'options': parse_options(stem),
        'answer': '',     # 题库当前无独立答案字段
        'analysis': '',
        'answer_note': '答案/解析需从原卷解析版回填（题库当前仅题干）',
    })

OUT.write_text(json.dumps({
    'generatedAt': datetime.now().isoformat(timespec='seconds'),
    'total': len(questions),
    'questions': questions,
}, ensure_ascii=False), encoding='utf-8')

from collections import Counter
print(f'[index] 写入 {len(questions)} 题 -> {OUT}  {OUT.stat().st_size/1024:.0f}KB')
print('[index] TOP方法:', Counter(x['method'] for x in questions).most_common(6))
