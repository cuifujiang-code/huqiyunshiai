#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""latex_omml.py — 用 pandoc 把 LaTeX 批量转成 Word 原生 OMML（双击可编辑公式对象）。

- 批量：一次 pandoc 调用转多条公式（每行一条），按 document.xml 里 m:oMath 出现顺序映射；
- 输出：list[str] OMML XML 片段（可直接插入 python-docx 段落 XML）。
"""
import os
import re
import subprocess
import tempfile
import zipfile

PANDOC_CANDIDATES = [
    r'C:\ProgramData\chocolatey\bin\pandoc.exe',
    r'C:\Users\Administrator\AppData\Local\Pandoc\pandoc.exe',
    'pandoc',
]


def _pandoc():
    for c in PANDOC_CANDIDATES:
        if os.path.isfile(c) or c == 'pandoc':
            try:
                subprocess.run([c, '--version'], capture_output=True, check=True, timeout=20)
                return c
            except Exception:
                continue
    raise RuntimeError('pandoc 不可用')


OMATH_RE = re.compile(r'<m:oMath[ >].*?</m:oMath>', re.S)


def latex_list_to_omml(latex_list):
    """把 LaTeX 字符串列表批量转成 OMML 片段列表（保持顺序）。"""
    uniq = []
    for s in latex_list:
        if s not in uniq:
            uniq.append(s)
    if not uniq:
        return {},
    md = '\n\n'.join(f'${s}$' for s in uniq) + '\n'
    with tempfile.TemporaryDirectory() as td:
        md_path = os.path.join(td, 'f.md')
        docx_path = os.path.join(td, 'f.docx')
        open(md_path, 'w', encoding='utf-8').write(md)
        subprocess.run([_pandoc(), '-f', 'markdown', '-t', 'docx', md_path, '-o', docx_path],
                       check=True, capture_output=True, timeout=180)
        with zipfile.ZipFile(docx_path) as z:
            xml = z.read('word/document.xml').decode('utf-8', 'replace')
    found = OMATH_RE.findall(xml)
    if len(found) < len(uniq):
        raise RuntimeError(f'pandoc OMML 数量不符：期望 {len(uniq)}，实际 {len(found)}')
    M_NS = "http://schemas.openxmlformats.org/officeDocument/2006/math"
    W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    out = {}
    for k, xml in zip(uniq, found[:len(uniq)]):
        out[k] = xml.replace("<m:oMath", f'<m:oMath xmlns:m="{M_NS}" xmlns:w="{W_NS}"', 1)
    return out


if __name__ == '__main__':
    import sys
    m = latex_list_to_omml([r'\frac{x^2}{a^2}+\frac{y^2}{b^2}=1', r'\sqrt{3}'])
    print({k: v[:120] for k, v in m.items()})
