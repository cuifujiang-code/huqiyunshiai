#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本地验证：试卷 Markdown + exam_template → docx（Pandoc OMML + 卷头 + 密封线）"""
import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OFFICE = os.path.join(ROOT, 'teacher-api', 'server', 'office')
sys.path.insert(0, OFFICE)

import report_docx_service as svc  # noqa: E402

TEMPLATE = os.path.join(ROOT, '_templates', 'exam_template.docx')
OUT = os.path.join(ROOT, '_reports', '走查', 'exam_template_test.docx')
os.makedirs(os.path.dirname(OUT), exist_ok=True)

MD = """# 2026届高三数学单元测试卷

[[EXAM_HEADER]]

## 一、选择题：本题共 4 小题，每小题 5 分，共 20 分。

1. 已知函数 $f(x)=x^2+2x$，则 $f'(1)$ 的值为（　）

| | |
|---|---|
| A. $1$ | B. $2$ |
| C. $3$ | D. $4$ |

2. 如图，正方体 $ABCD-A_1B_1C_1D_1$ 中，$E$ 为棱 $BB_1$ 的中点，则 $\\frac{AE}{EC_1}$ 的值为（　）

| | |
|---|---|
| A. $\\frac{1}{2}$ | B. $\\frac{\\sqrt{2}}{2}$ |
| C. $\\sqrt{2}$ | D. $2$ |

## 二、解答题：本题共 1 小题，共 12 分。

3. 已知数列 $\\{a_n\\}$ 满足 $a_1=1$，$a_{n+1}=2a_n+1$。
（1）求证：$\\{a_n+1\\}$ 是等比数列；
（2）求 $\\{a_n\\}$ 的前 $n$ 项和 $S_n$。
"""

stat = svc.markdown_to_docx(MD, OUT, layout={}, reference_doc=TEMPLATE)
print('STAT', stat)

with zipfile.ZipFile(OUT) as z:
    doc = z.read('word/document.xml').decode('utf-8')
    styles = z.read('word/styles.xml').decode('utf-8')
    names = z.namelist()

print('OMML_FORMULAS', doc.count('<m:oMath'))
print('EXAM_TOKEN_LEFT', doc.count('[[EXAM_HEADER]]'))
print('SEAL_LINE', '密…………封' in doc or '密' in doc and '封' in doc and '线' in doc)
print('INFO_TABLE', doc.count('<w:tbl>'))
print('SONG_FONT', '宋体' in styles)
print('SECT_MARGIN_LR_1247', 'w:left="1247"' in doc)
print('HAS_HEADER_PART', 'word/header1.xml' in names)
print('BODY_BYTES', stat.get('bytes'))
print('OUT', OUT)
