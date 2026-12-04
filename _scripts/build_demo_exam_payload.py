#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把线上真实题目组装成组卷导出 payload（模拟老师组卷）"""
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, '_reports', '走查')

with open(os.path.join(OUT_DIR, 'demo_choice.json'), encoding='utf-8') as f:
    choice = json.load(f) or []
with open(os.path.join(OUT_DIR, 'demo_answer.json'), encoding='utf-8') as f:
    answer = json.load(f) or []


def to_q(q, number):
    return {
        'id': q.get('id'),
        'number': number,
        'content': q.get('content') or '',
        'options': q.get('options') or [],
        'answer': q.get('answer') or '',
        'analysis': q.get('analysis') or '',
        'knowledge_point': q.get('knowledge_point') or '',
        'question_type': q.get('question_type') or '',
    }


payload = {
    'teacherId': 'a0000000-0000-4000-8000-000000009999',
    'title': '2026届高三数学单元测试卷',
    'meta': {
        'subject': '数学',
        'grade': '高三',
        'duration': 120,
        'totalScore': 150,
    },
    'sections': [
        {
            'title': '一、选择题：本题共 3 小题，每小题 5 分，共 15 分。',
            'question_type': '单选题',
            'questions': [to_q(q, i + 1) for i, q in enumerate(choice)],
        },
        {
            'title': '二、解答题：本题共 2 小题，共 24 分。解答应写出文字说明、证明过程或演算步骤。',
            'question_type': '解答题',
            'questions': [to_q(q, len(choice) + i + 1) for i, q in enumerate(answer)],
        },
    ],
    'download': {
        'format': 'docx',
        'answerPosition': '卷尾',
        'includeAnalysis': True,
        'includeKnowledgePoint': False,
        'includeVideoQr': False,
        'paperSize': 'A4',
        'fontSize': '小四',
    },
}

out = os.path.join(OUT_DIR, 'demo_exam_payload.json')
with open(out, 'w', encoding='utf-8') as f:
    json.dump(payload, f, ensure_ascii=False)

print('PAYLOAD', out)
print('CHOICE', len(choice), 'ANSWER', len(answer))
for sec in payload['sections']:
    print('SECTION', sec['title'][:20], 'Q', len(sec['questions']))
