# -*- coding: utf-8 -*-
"""OOXML 直读诊断：不依赖 mammoth / AI，统计原稿真实底数。"""
import sys, io, zipfile, re, json, html, collections

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
path = r"F:\崔福江\2027届高考复习讲义\立体几何中档及培优.docx"

z = zipfile.ZipFile(path)
names = z.namelist()
media = [n for n in names if n.startswith('word/media/')]
embeddings = [n for n in names if n.startswith('word/embeddings/')]
xml = z.read('word/document.xml').decode('utf-8', errors='replace')
rels = z.read('word/_rels/document.xml.rels').decode('utf-8', errors='replace')

# 公式对象：MathType OLE 用 <w:object>，Word 原生公式用 <m:oMath>
w_object = len(re.findall(r'<w:object[\s>]', xml))
m_omath = len(re.findall(r'<m:oMath[\s>]', xml))
v_imagedata = len(re.findall(r'<v:imagedata[\s>]', xml))
w_drawing = len(re.findall(r'<w:drawing[\s>]', xml))
w_pict = len(re.findall(r'<w:pict[\s>]', xml))
ole_objects = len(re.findall(r'<o:OLEObject[\s>]', xml))
w_p = len(re.findall(r'<w:p[\s>]', xml))

# rels 里图片 / OLE
rel_targets = re.findall(r'Target="([^"]+)"', rels)
rel_media = [t for t in rel_targets if re.search(r'/media/', t)]
rel_emb = [t for t in rel_targets if re.search(r'/embeddings/', t)]

# 正文文本（所有 w:t）
texts = re.findall(r'<w:t(?:\s[^>]*)?>([\s\S]*?)</w:t>', xml)
full = '\n'.join(html.unescape(t) for t in texts)

# 例题标记（多种写法）
ex_direct = re.findall(r'(?:例|例题|Example)\s*[:：]?\s*\d|【例\s*\d?】', full, re.I)
ex_cn = re.findall(r'例[一二三四五六七八九十]+', full)
sub_q = re.findall(r'[（(]\s*\d\s*[）)]\s*(?:证明|求|解|判断|求标|求坐|CV|求二面角|求证)', full)
keywords = {k: len(re.findall(k, full)) for k in ['证明', '如图', '求二面角', '建立空间直角坐标系', '棱柱', '垂直']}

# 段落级：含证明/求/如图 且长度>50 的段
paras = re.findall(r'<w:p[\s>][\s\S]*?</w:p>', xml)
long_q_paras = 0
para_texts = []
for p in paras:
    ts = re.findall(r'<w:t(?:\s[^>]*)?>([\s\S]*?)</w:t>', p)
    pt = html.unescape(''.join(ts)).strip()
    para_texts.append(pt)
    if len(pt) > 50 and re.search(r'证明|求|如图|如图', pt):
        long_q_paras += 1

out = {
    'file': path,
    'size': len(z.read('word/document.xml')),
    'xml_chars': len(xml),
    'text_chars': len(full),
    'paragraphs': w_p,
    'media_total': len(media),
    'media_wmf_emf': len([m for m in media if m.lower().endswith(('.wmf', '.emf'))]),
    'media_bitmap': len([m for m in media if m.lower().endswith(('.png', '.jpg', '.jpeg', '.gif', '.bmp'))]),
    'embeddings': len(embeddings),
    'w_object': w_object,
    'm_oMath': m_omath,
    'v_imagedata': v_imagedata,
    'w_drawing': w_drawing,
    'w_pict': w_pict,
    'ole_objects': ole_objects,
    'rel_media': len(rel_media),
    'rel_emb': len(rel_emb),
    'ex_direct_marks': len(ex_direct),
    'ex_direct_samples': ex_direct[:20],
    'ex_cn_marks': len(ex_cn),
    'ex_cn_samples': ex_cn[:20],
    'sub_question_marks': len(sub_q),
    'sub_question_samples': sub_q[:20],
    'long_q_paragraphs_gt50': long_q_paras,
    'keywords': keywords,
}
print(json.dumps(out, ensure_ascii=False, indent=2))

print('\n=== 前 40 个非空段落（截断80字）===')
n = 0
for pt in para_texts:
    if not pt:
        continue
    print(f'{n:03d}: {pt[:80]}')
    n += 1
    if n >= 40:
        break
