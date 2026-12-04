#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
精确识别题库 content 中「$...$ 定界符之外」的裸 LaTeX 命令，生成保守修复 SQL。

策略（逐字符状态机，避免误伤 $...$ 内的合法公式）：
1. 扫描 content，跳过 $$...$$ 与 $...$ 区间内的所有内容；
2. 在区间外，匹配 \command 及其后紧随的合法 LaTeX 主体（下标/上标/花括号/参数）；
3. 仅当裸命令「连续成段」或「明确是公式」时才包裹，绝不破坏中文叙述；
4. 生成 UPDATE ... SET content = <修复后>, search_text = <重建> WHERE id = <uuid>。

默认 --dry-run 只输出统计与样本；--apply 生成 SQL 文件。
"""
import re
import sys
import json
import subprocess

PSQL = "sudo -u postgres psql -d teacherapi -t -A -F '\t'"

# 允许的裸命令白名单（这些在题库里大量以裸态出现，且是明确公式）
LATEX_CMD = (
    'frac|dfrac|tfrac|sqrt|theta|sigma|mu|lambda|alpha|beta|gamma|delta|epsilon|'
    'pi|omega|Omega|Delta|Sigma|Phi|varphi|varphi|tan|cot|sec|csc|sin|cos|ln|lg|log|'
    'lim|int|sum|prod|infty|cdot|times|pm|mp|leq|geq|leq|neq|ne|approx|sim|'
    'vec|overrightarrow|overline|hat|bar|tilde|underline|angle|circ|parallel|perp|'
    'subset|subseteq|supset|supseteq|in|notin|cup|cap|emptyset|varnothing|'
    'Rightarrow|Rightarrow|Leftarrow|Leftrightarrow|to|mapsto|prime|partial|nabla|'
    'text|mathrm|mathbf|mathbb|operatorname|begin|end|left|right|quad|qquad'
)
CMD_RE = re.compile(r'\\(?:' + LATEX_CMD + r')\b')


def psql(sql):
    r = subprocess.run(
        ['ssh', '-i', r'D:\360安全浏览器下载\huaqiyunshiai.pem',
         '-o', 'StrictHostKeyChecking=no', 'ubuntu@106.54.29.9',
         "sudo -u postgres psql -d teacherapi -t -A -F '\t' -c " + json.dumps(sql, ensure_ascii=False)],
        capture_output=True, text=True, timeout=180,
    )
    if r.returncode != 0:
        raise RuntimeError(r.stderr[-1000:])
    return r.stdout


def outside_dollars(text):
    """产出 (char, is_outside) 序列，跳过 $...$ 与 $$...$$"""
    out = []
    i, n = 0, len(text)
    inside = False
    display = False
    while i < n:
        c = text[i]
        if c == '\\':
            out.append((c, not inside))
            if i + 1 < n:
                out.append((text[i+1], not inside))
            i += 2
            continue
        if c == '$':
            if i + 1 < n and text[i+1] == '$':
                inside = not inside
                display = inside
                out.append(('$', False)); out.append(('$', False))
                i += 2
                continue
            inside = not inside
            out.append(('$', False))
            i += 1
            continue
        out.append((c, not inside))
        i += 1
    return out


def find_bare_spans(text):
    """返回需要包裹的裸命令区间 [(start,end)]，仅区间外的命令"""
    seq = outside_dollars(text)
    # 重建字符串与 outside 掩码
    s = ''.join(c for c, _ in seq)
    mask = [o for _, o in seq]
    spans = []
    for m in CMD_RE.finditer(s):
        a, b = m.start(), m.end()
        if not mask[a]:
            continue
        # 向后吸收主体：花括号组、下标上标、数字、命令参数
        j = b
        while j < len(s):
            c = s[j]
            if c == '{':
                depth = 0
                while j < len(s):
                    if s[j] == '{': depth += 1
                    elif s[j] == '}':
                        depth -= 1
                        j += 1
                        if depth == 0: break
                    j += 1
                continue
            if c in '^_' and j + 1 < len(s):
                j += 1
                if s[j] == '{':
                    depth = 0
                    while j < len(s):
                        if s[j] == '{': depth += 1
                        elif s[j] == '}':
                            depth -= 1
                            j += 1
                            if depth == 0: break
                        j += 1
                else:
                    j += 1
                continue
            if c.isdigit() or c.isalpha():
                j += 1
                continue
            break
        spans.append((a, j))
    return s, spans


def fix_content(text):
    """保守修复：只包裹「完全无 $」题干中的裸命令段；混合题干跳过（避免误伤）"""
    if '$' in text:
        return text, False, 0  # 混合题干一律跳过，交给前端渲染器兜底
    s, spans = find_bare_spans(text)
    if not spans:
        return text, False, 0
    # 合并相邻/重叠区间
    merged = []
    for a, b in spans:
        if merged and a <= merged[-1][1] + 1:
            merged[-1] = (merged[-1][0], max(merged[-1][1], b))
        else:
            merged.append((a, b))
    parts = []
    last = 0
    for a, b in merged:
        parts.append(s[last:a])
        seg = s[a:b].strip()
        parts.append('$' + seg + '$')
        last = b
    parts.append(s[last:])
    fixed = ''.join(parts)
    return fixed, fixed != text, len(merged)


def main():
    apply = '--apply' in sys.argv
    # 取所有无 $ 且含反斜杠命令的题
    sql = ("SELECT id, content FROM teacher_question_bank "
           "WHERE content NOT LIKE '%$%' AND content LIKE '%\\%%' "
           "ORDER BY created_at DESC")
    rows = []
    raw = psql(sql)
    for line in raw.splitlines():
        if '\t' not in line:
            continue
        rid, content = line.split('\t', 1)
        rows.append((rid, content))
    print(f'[scan] 无$且含反斜杠的题: {len(rows)}')

    fixes = []
    skipped = 0
    for rid, content in rows:
        fixed, changed, n = fix_content(content)
        if changed:
            fixes.append((rid, content, fixed, n))
        else:
            skipped += 1
    print(f'[plan] 可修复: {len(fixes)}  跳过(无裸命令/混合): {skipped}')

    # 打印前 5 条样本
    for rid, old, new, n in fixes[:5]:
        print(f'--- {rid} ({n}段) ---')
        print('OLD:', old[:200])
        print('NEW:', new[:200])

    if not apply:
        print('\n[DRY-RUN] 未写库。加 --apply 生成 SQL。')
        return

    def q(s):
        return "'" + s.replace("'", "''") + "'"

    out = ['-- 自动生成：裸 LaTeX 保守包裹修复', 'BEGIN;']
    for rid, old, new, n in fixes:
        out.append(f"UPDATE teacher_question_bank SET content = {q(new)}, "
                   f"search_text = regexp_replace(regexp_replace({q(new)}, '<[^>]+>', ' ', 'g'), '\\s+', ' ', 'g') "
                   f"WHERE id = '{rid}' AND content = {q(old)};")
    out.append('COMMIT;')
    path = '_scripts/qa_bare_latex_fix.sql'
    with open(path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(out))
    print(f'\n[apply] SQL 已生成: {path}  ({len(fixes)} 条 UPDATE)')


if __name__ == '__main__':
    main()
