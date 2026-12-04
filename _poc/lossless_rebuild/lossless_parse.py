# -*- coding: utf-8 -*-
"""
无损解析与重建引擎（OOXML 直读版）
=====================================================
不依赖 mammoth、不依赖 AI 结构化：
  1. 按 <w:p> 顺序遍历，段内按 run/object/drawing 真实顺序重建
  2. MathType OLE 公式 → latex_map 的 $LaTeX$（行内节点 inlineMath）
  3. OMML <m:oMath> → 简易 LaTeX（本稿仅 8 个）
  4. 位图 <a:blip> → image 节点，按「题后 1~2 段」绑定到最近例题
  5. 标题靠文本正则「第N讲 / 例N： / 一、 / （一）」识别，不靠样式
输出 Tiptap JSON doc。
"""
import sys, io, os, re, json, html, zipfile, base64, collections
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

HERE = os.path.dirname(os.path.abspath(__file__))
DOCX = r"F:\崔福江\2027届高考复习讲义\立体几何中档及培优.docx"
LATEX_MAP_JSON = os.path.join(HERE, 'latex_map.json')

# ---------- 读取 latex_map ----------
lm = json.load(open(LATEX_MAP_JSON, encoding='utf-8'))['map']
# key 形如 'word/media/image2.wmf'；value 形如 '$ABC-A_{1}...$'
latex_by_media = {}
for k, v in lm.items():
    name = os.path.basename(k)          # image2.wmf
    latex_by_media[name] = v

z = zipfile.ZipFile(DOCX)
xml = z.read('word/document.xml').decode('utf-8', errors='replace')
rels = z.read('word/_rels/document.xml.rels').decode('utf-8', errors='replace')
relmap = dict(re.findall(r'Id="(rId\d+)"[^>]*Target="([^"]+)"', rels))
media_names = set(os.path.basename(n) for n in z.namelist() if n.startswith('word/media/'))

# ---------- 正则 ----------
RE_PARA = re.compile(r'<w:p(?:\s[^>]*)?>([\s\S]*?)</w:p>|<w:p(?:\s[^>]*)?/>')
# 段内 token：object / drawing / run / 其它（保序）
RE_TOKEN = re.compile(r'<w:object[\s\S]*?</w:object>|<w:pict[\s\S]*?</w:pict>|<w:drawing[\s\S]*?</w:drawing>|<w:r(?:\s[^>]*)?>[\s\S]*?</w:r>|<m:oMathPara[\s\S]*?</m:oMathPara>|<m:oMath[\s\S]*?</m:oMath>', re.I)
RE_T = re.compile(r'<w:t(?:\s[^>]*)?>([\s\S]*?)</w:t>', re.I)
RE_BLIP = re.compile(r'<a:blip[^>]*r:embed="(rId\d+)"', re.I)
RE_IMAGEDATA = re.compile(r'<v:imagedata[^>]*r:id="(rId\d+)"', re.I)
RE_OLE = re.compile(r'<o:OLEObject[^>]*r:id="(rId\d+)"', re.I)
RE_TAB = re.compile(r'<w:tab\s*/?>', re.I)
RE_BR = re.compile(r'<w:br\s*/?>', re.I)

CHAPTER_RE = re.compile(r'^第\s*\d+\s*讲[：:．.]?\s*(.*)$')
EXAMPLE_RE = re.compile(r'^例\s*(\d+)?\s*[：:．.]?\s*(.*)$')
SUBQ_RE = re.compile(r'^[（(]\s*(\d+)\s*[）)]\s*(.*)$')
SECTION_RE = re.compile(r'^[一二三四五六七八九十]+[、．.]\s*(\S.*)$')

def unescape(s):
    return html.unescape(s).replace('\u00a0', ' ')

def latex_from_object(block):
    """从 <w:object> 取 imagedata 的 media 名，映射 latex。返回 latex 或 None。"""
    rid = None
    m = RE_IMAGEDATA.search(block)
    if m:
        rid = m.group(1)
    if not rid:
        allr = re.findall(r'r:id="(rId\d+)"', block)
        if allr:
            rid = allr[0]
    target = relmap.get(rid, '') if rid else ''
    name = os.path.basename(target)
    tex = latex_by_media.get(name)
    if tex:
        return tex.strip()
    return None

def omml_to_latex_rough(block):
    """OMML 极简提取（本稿仅 8 个）：取 <m:t> 文本拼起来。"""
    ts = re.findall(r'<m:t[^>]*>([\s\S]*?)</m:t>', block)
    s = ''.join(unescape(t) for t in ts).strip()
    return f'${s}$' if s else None

# 段内更细的 token：object/pict/drawing 可能嵌在 <w:r> 里，
# 所以先按「object / drawing / oMath / w:t / tab / br」逐个扫描，保序且不被 run 包裹吞掉。
RE_FINE = re.compile(
    r'<w:object[\s\S]*?</w:object>|<w:pict[\s\S]*?</w:pict>|<w:drawing[\s\S]*?</w:drawing>'
    r'|<m:oMathPara[\s\S]*?</m:oMathPara>|<m:oMath[\s\S]*?</m:oMath>'
    r'|<w:t(?:\s[^>]*)?>[\s\S]*?</w:t>|<w:tab\s*/?>|<w:br\s*/?>', re.I)

def inline_nodes_from_para(body):
    """返回 Tiptap 行内 content 数组 + 图片列表。按段内真实顺序。"""
    content = []
    images = []
    for tok in RE_FINE.finditer(body):
        s = tok.group(0)
        low = s.lower()
        if low.startswith('<w:object') or low.startswith('<w:pict'):
            tex = latex_from_object(s)
            if tex:
                content.append({'type': 'inlineMath', 'attrs': {'latex': tex}})
            else:
                content.append({'type': 'text', 'text': '【公式待补】'})
        elif low.startswith('<w:drawing'):
            for rid in RE_BLIP.findall(s):
                target = relmap.get(rid, '')
                name = os.path.basename(target)
                if name and name in media_names:
                    images.append(name)
        elif low.startswith('<m:omath'):
            tex = omml_to_latex_rough(s)
            if tex:
                content.append({'type': 'inlineMath', 'attrs': {'latex': tex}})
        elif low.startswith('<w:t'):
            m = RE_T.match(s)
            if m:
                txt = unescape(m.group(1))
                if txt:
                    content.append({'type': 'text', 'text': txt})
        elif low.startswith('<w:tab'):
            content.append({'type': 'text', 'text': '    '})
        elif low.startswith('<w:br'):
            content.append({'type': 'text', 'text': '\n'})
    # 合并相邻 text
    merged = []
    for n in content:
        if n['type'] == 'text' and merged and merged[-1]['type'] == 'text':
            merged[-1]['text'] += n['text']
        else:
            merged.append(n)
    return merged, images

def text_only_from_para(body):
    return ''.join(unescape(t) for t in RE_T.findall(body)).strip()

# ---------- 主解析 ----------
paras = []
for idx, pm in enumerate(RE_PARA.finditer(xml)):
    body = pm.group(1) or ''
    paras.append({'idx': idx, 'body': body})

doc_content = []
chapter_no = 0
example_no = 0
pending_example = None      # 待绑定图片的例题节点
stats = {'paragraphs': len(paras), 'chapters': 0, 'examples': 0,
         'formulas': 0, 'images_bound': 0, 'images_total': 0, 'text_chars': 0,
         'subquestions': 0, 'unbound_images': []}

def para_node(body, kind='paragraph'):
    inline, imgs = inline_nodes_from_para(body)
    stats['formulas'] += sum(1 for n in inline if n['type'] == 'inlineMath')
    stats['text_chars'] += sum(len(n.get('text', '')) for n in inline)
    node = {'type': kind, 'content': inline} if inline else {'type': kind}
    return node, imgs

for p in paras:
    body = p['body']
    t = text_only_from_para(body)
    if not t and '<w:object' not in body and '<a:blip' not in body:
        continue

    ch = CHAPTER_RE.match(t)
    ex = EXAMPLE_RE.match(t)
    sub = SUBQ_RE.match(t)
    sec = SECTION_RE.match(t)

    if ch:
        chapter_no += 1
        stats['chapters'] += 1
        node, imgs = para_node(body, 'heading')
        node['attrs'] = {'level': 2}
        doc_content.append(node)
        pending_example = None
        continue

    if ex:
        example_no += 1
        stats['examples'] += 1
        node, imgs = para_node(body, 'paragraph')
        # 例题整体：包一层 exampleContainer，题干 + 后续小问/图片在下方追加
        ex_wrapper = {
            'type': 'exampleContainer',
            'attrs': {'index': example_no, 'label': f'例{ex.group(1) or example_no}',
                      'rawTitle': t[:60]},
            'content': [node],
        }
        doc_content.append(ex_wrapper)
        pending_example = ex_wrapper
        stats['images_total'] += len(imgs)
        for name in imgs:
            ex_wrapper['content'].append({'type': 'image', 'attrs': {'src': f'/assets/{name}', 'alt': name}})
            stats['images_bound'] += 1
        continue

    # 纯图片段落 → 绑到最近例题
    if not t and '<a:blip' in body:
        _, imgs = inline_nodes_from_para(body)
        stats['images_total'] += len(imgs)
        if pending_example is not None:
            for name in imgs:
                pending_example['content'].append({'type': 'image', 'attrs': {'src': f'/assets/{name}', 'alt': name}})
                stats['images_bound'] += 1
        else:
            stats['unbound_images'].extend(imgs)
            # 无归属图片也保留，不吞
            for name in imgs:
                doc_content.append({'type': 'image', 'attrs': {'src': f'/assets/{name}', 'alt': name}})
        continue

    # (1)证明 / (2)求 小问 → 归到最近例题
    if sub and pending_example is not None:
        stats['subquestions'] += 1
        node, imgs = para_node(body, 'paragraph')
        node['attrs'] = {'subQuestion': int(sub.group(1))}
        pending_example['content'].append(node)
        stats['images_total'] += len(imgs)
        for name in imgs:
            pending_example['content'].append({'type': 'image', 'attrs': {'src': f'/assets/{name}', 'alt': name}})
            stats['images_bound'] += 1
        continue

    # 普通正文（含定理推导、方法总结）→ 一律保留
    node, imgs = para_node(body, 'paragraph')
    doc_content.append(node)
    stats['images_total'] += len(imgs)
    for name in imgs:
        doc_content.append({'type': 'image', 'attrs': {'src': f'/assets/{name}', 'alt': name}})
        stats['images_bound'] += 1

tiptap = {'type': 'doc', 'content': doc_content}
out_path = os.path.join(HERE, 'tiptap_lossless.json')
with open(out_path, 'w', encoding='utf-8') as f:
    json.dump(tiptap, f, ensure_ascii=False, indent=1)

print(json.dumps({'output': out_path, 'stats': stats}, ensure_ascii=False, indent=2))

# ---------- 打印前若干例题的重建结果（验证公式真的回来了）----------
print('\n=== 重建后的前 3 道例题（文字+公式+图）===')
n = 0
for node in doc_content:
    if node['type'] != 'exampleContainer':
        continue
    print(f"\n--- {node['attrs']['label']} : {node['attrs']['rawTitle']}")
    for c in node['content']:
        if c['type'] == 'paragraph':
            s = ''
            for x in c.get('content', []):
                if x['type'] == 'text':
                    s += x['text']
                elif x['type'] == 'inlineMath':
                    s += x['attrs']['latex']
            print('  段落:', s[:200])
        elif c['type'] == 'image':
            print('  配图:', c['attrs']['src'])
    n += 1
    if n >= 3:
        break
