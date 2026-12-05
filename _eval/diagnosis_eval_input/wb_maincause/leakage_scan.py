#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""提示词泄漏扫描：规则/提示词不得含评测题原文或「题号+答案」。

FAIL 条件：
  1) 规则/提示词与 10 道评测题的 stem / standard_answer / student_process
     存在连续相同片段 >= 20 字（忽略空白与全半角破折号差异）；
  2) 规则/提示词中出现「题号」且邻近（±80 字）出现该题答案 token
     （人工主因/次因代码，或标准答案给出的选项字母）。

只读扫描，不调用接口、不改被扫描文件。输出 leakage_scan.json / LEAKAGE_SCAN.md。
"""
import difflib
import hashlib
import json
import os
import re
import sys
from datetime import datetime

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = r'E:\华祺云师AI'
EVAL = r'E:\华祺云师AI\_eval\diagnosis_eval_input\real01_04_student_process.json'
HUMAN = r'E:\华祺云师AI\_eval\diagnosis_eval_input\calibration_10_human.json'
MIN_CHARS = 20
WINDOW = 80


def norm(text):
    """归一化：去空白、统一破折号/引号、小写。返回 (文本, 原文字节下标映射)。"""
    repl = {'−': '-', '—': '-', '–': '-', '“': '"', '”': '"', '‘': "'", '’': "'"}
    chars, idx = [], []
    for i, ch in enumerate(str(text or '')):
        if ch.isspace():
            continue
        c = repl.get(ch, ch).lower()
        chars.append(c)
        idx.append(i)
    return ''.join(chars), idx


def find_prompt_files():
    """扫描规则/提示词来源：含 mainCause 且含规则/提示词特征的 js/mjs/ts。"""
    out = set()
    for base in ('teacher-api/server', 'teacher-api/api'):
        for dirpath, _, files in os.walk(os.path.join(ROOT, base)):
            for fn in files:
                if not fn.endswith(('.js', '.mjs', '.ts')):
                    continue
                p = os.path.join(dirpath, fn)
                try:
                    s = open(p, encoding='utf-8', errors='replace').read()
                except OSError:
                    continue
                if 'mainCause' in s and re.search(r'分类规则|诊断规则|PROMPT|prompt|规则', s):
                    out.add(p)
    explicit = os.path.join(ROOT, 'teacher-api', 'server', 'paperTools', 'diagnoseService.js')
    if os.path.exists(explicit):
        out.add(explicit)
    return sorted({os.path.normpath(p) for p in out})


def answer_tokens(item, human):
    toks = set()
    for k in ('mainCause', 'secondaryCause'):
        v = str(human.get(k) or '').strip()
        if v:
            toks.add(v.lower())
    std = str(item.get('standard_answer') or '')
    for m in re.finditer(r'(?:答案选|答案为|答案|选)\s*([A-D])', std):
        toks.add(m.group(1).lower())
    return {t for t in toks if len(t) >= 1}


def scan_file(path, items, human_by_no):
    raw = open(path, encoding='utf-8', errors='replace').read()
    np, idx_map = norm(raw)
    findings = []
    for no, item in items.items():
        human = human_by_no[no]
        for field in ('stem', 'standard_answer', 'student_process'):
            ns, _ = norm(item.get(field) or '')
            if len(ns) < MIN_CHARS:
                continue
            m = difflib.SequenceMatcher(None, np, ns, autojunk=False).find_longest_match(0, len(np), 0, len(ns))
            if m.size >= MIN_CHARS:
                a0, a1 = idx_map[m.a], idx_map[m.a + m.size - 1]
                line = raw.count('\n', 0, a0) + 1
                findings.append({
                    'kind': 'verbatim_overlap', 'no': no, 'field': field,
                    'chars': m.size, 'line': line, 'file': path,
                    'matched': ns[m.b:m.b + m.size][:120],
                })
        # 题号 + 答案
        toks = answer_tokens(item, human)
        for pat in (rf'第0*{no}题', rf'pp0*{no}', rf'q0*{no}\b'):
            for m in re.finditer(pat, np):
                lo, hi = max(0, m.start() - WINDOW), min(len(np), m.end() + WINDOW)
                win = np[lo:hi]
                hit = sorted(t for t in toks if t in win)
                if hit:
                    a0 = idx_map[m.start()]
                    findings.append({
                        'kind': 'question_number_with_answer', 'no': no,
                        'tokens': hit, 'line': raw.count('\n', 0, a0) + 1,
                        'file': path, 'matched': np[lo:hi][:160],
                    })
    return {
        'file': path,
        'sha256': hashlib.sha256(open(path, 'rb').read()).hexdigest(),
        'findings': findings,
    }


def main():
    items = json.load(open(EVAL, encoding='utf-8'))[:10]
    items = {i: r for i, r in enumerate(items, 1)}
    human = {int(r['no']): r for r in json.load(open(HUMAN, encoding='utf-8'))['items']}
    override = os.environ.get('LEAK_SCAN_FILES', '').strip()
    files = [p.strip() for p in override.split(',') if p.strip()] if override else find_prompt_files()
    if not files:
        print('BLOCKED: 未找到规则/提示词文件')
        return 2
    scanned = [scan_file(p, items, human) for p in files]
    findings = [f for s in scanned for f in s['findings']]
    result = {
        'generated_at': datetime.now().astimezone().isoformat(),
        'status': 'FAIL' if findings else 'PASS',
        'criteria': {
            'verbatim_chars_threshold': MIN_CHARS,
            'question_number_answer_window_chars': WINDOW,
            'fields': ['stem', 'standard_answer', 'student_process'],
        },
        'files_scanned': len(scanned),
        'files': scanned,
        'finding_count': len(findings),
        'findings': findings,
    }
    json.dump(result, open(os.path.join(HERE, 'leakage_scan.json'), 'w', encoding='utf-8'),
              ensure_ascii=False, indent=2)
    lines = [
        '# 提示词泄漏扫描',
        '',
        f"结论：**{result['status']}**　｜　阈值：原文连续 ≥{MIN_CHARS} 字，或题号+答案（±{WINDOW} 字）",
        f"扫描文件 {len(scanned)} 个，命中 {len(findings)} 处。生成时间：{result['generated_at']}",
        '',
        '| 文件 | SHA256 | 命中数 |',
        '| --- | --- | --- |',
    ]
    for s in scanned:
        lines.append(f"| {s['file']} | `{s['sha256'][:16]}…` | {len(s['findings'])} |")
    lines += ['', '| 类型 | 题号 | 字段/token | 字数 | 行号 | 命中片段 |',
              '| --- | --- | --- | --- | --- | --- |']
    for f in findings:
        detail = f.get('field') or '/'.join(f.get('tokens') or [])
        lines.append(f"| {f['kind']} | {f['no']} | {detail} | {f.get('chars', '-')} | "
                     f"{f['line']} | {str(f['matched'])[:100]} |")
    open(os.path.join(HERE, 'LEAKAGE_SCAN.md'), 'w', encoding='utf-8').write('\n'.join(lines) + '\n')
    print('STATUS', result['status'], 'findings', len(findings), 'files', len(scanned))
    for f in findings[:20]:
        print(f['kind'], 'Q' + str(f['no']), f.get('field') or f.get('tokens'), 'line', f['line'])
    return 0


if __name__ == '__main__':
    sys.exit(main())
