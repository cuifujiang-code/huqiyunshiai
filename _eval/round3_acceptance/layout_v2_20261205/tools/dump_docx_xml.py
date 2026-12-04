# -*- coding: utf-8 -*-
"""导出 reference-paper.docx 关键段落的 pPr/rPr 原始 XML 与图片/表格信息（只读）。"""
import json
import zipfile

import docx

P = r'E:\华祺云师AI\_eval\refs\reference-paper.docx'
d = docx.Document(P)
body = d.element.body

keys = [6, 7, 8, 24, 35, 39, 40, 41, 43]
out = {}
for i in keys:
    para = d.paragraphs[i]
    jc = para._p.find('.//{http://schemas.openxmlformats.org/wordprocessingml/2006/main}jc')
    ppr = para._p.pPr
    out[i] = {
        'text': para.text[:60],
        'pPr_xml': ppr.xml if ppr is not None else None,
        'rPr_first_run': para.runs[0]._r.rPr.xml if para.runs and para.runs[0]._r.rPr is not None else None,
        'jc': jc.get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val') if jc is not None else None,
    }

# 文档默认样式/正文样式
styles = {}
for name in ('Normal', 'Heading1', 'Heading2'):
    try:
        st = d.styles[name]
        styles[name] = st.element.xml
    except KeyError:
        styles[name] = None

# 图片
with zipfile.ZipFile(P) as z:
    media = [n for n in z.namelist() if n.startswith('word/media/')]
    docxml = z.read('word/document.xml').decode('utf-8', 'replace')

out['media_files'] = media
out['oMath_count'] = docxml.count('<m:oMath')
out['drawing_count'] = docxml.count('<w:drawing')
out['pict_count'] = docxml.count('<w:pict')
out['textbox_count'] = docxml.count('w:txbxContent')
out['tables'] = []
for t in d.tables:
    out['tables'].append([[c.text.strip()[:30] for c in r.cells] for r in t.rows])

print(json.dumps({'paragraphs': out, 'styles': styles}, ensure_ascii=False, indent=1))
