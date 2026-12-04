# -*- coding: utf-8 -*-
"""
无损解析引擎（生产接口版）
stdin JSON: {"command":"parse","docx_path":"...","include_images":true}
stdout JSON: {"ok":true,"tiptap":{...},"stats":{...},"assets":{"image7.png":"<base64>",...}}

与 formula_latex.py 同目录部署；formula_map 用内存直调，避免中间文件。
"""
import sys, io, os, re, json, zipfile, base64, html, tempfile

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, 'formula_service'))
from formula_latex import extract_latex_map  # 已跑通的 MTEF→LaTeX

# ---------- 正则 ----------
RE_PARA = re.compile(r'<w:p(?:\s[^>]*)?>([\s\S]*?)</w:p>|<w:p(?:\s[^>]*)?/>')
RE_FINE = re.compile(
    r'<w:object[\s\S]*?</w:object>|<w:pict[\s\S]*?</w:pict>|<w:drawing[\s\S]*?</w:drawing>'
    r'|<m:oMathPara[\s\S]*?</m:oMathPara>|<m:oMath[\s\S]*?</m:oMath>'
    r'|<w:t(?:\s[^>]*)?>[\s\S]*?</w:t>|<w:tab\s*/?>|<w:br\s*/?>', re.I)
RE_T = re.compile(r'<w:t(?:\s[^>]*)?>([\s\S]*?)</w:t>', re.I)
RE_BLIP = re.compile(r'<a:blip[^>]*r:embed="(rId\d+)"', re.I)
RE_IMAGEDATA = re.compile(r'<v:imagedata[^>]*r:id="(rId\d+)"', re.I)
RE_RID = re.compile(r'r:id="(rId\d+)"')
CHAPTER_RE = re.compile(r'^第\s*\d+\s*讲[：:．.]?\s*(.*)$')
EXAMPLE_RE = re.compile(r'^例\s*(\d+)?\s*[：:．.]?\s*(.*)$')
SUBQ_RE = re.compile(r'^[（(]\s*(\d+)\s*[）)]\s*(.*)$')
# 小节标题：不吞正文，只提升层级（正文文本仍完整保留在 heading 节点里）
SUBHEAD_RE = re.compile(
    r'^(?:[一二三四五六七八九十]+[、．.]|（[一二三四五六七八九十]+）|\([一二三四五六七八九十]+\)'
    r'|考点[一二三四五六七八九十\d]+|专题[一二三四五六七八九十\d]+'
    r'|第\s*\d+\s*[章节节]\s*[：:．.]?|知识(?:梳理|点|清单)|方法(?:梳理|归纳)|题型[一二三四五六七八九十\d]+)'
    r'\s*[:：．.]?\s*\S{1,36}$'
)
BAD_HEAD_RE = re.compile(r'证明|求[：:出解]|如图|【公式待补】|[？?。]$')

def unescape(s):
    return html.unescape(s).replace('\u00a0', ' ')

def parse_docx(docx_bytes, include_images=True):
    z = zipfile.ZipFile(io.BytesIO(docx_bytes))
    xml = z.read('word/document.xml').decode('utf-8', errors='replace')
    rels = z.read('word/_rels/document.xml.rels').decode('utf-8', errors='replace')
    relmap = dict(re.findall(r'Id="(rId\d+)"[^>]*Target="([^"]+)"', rels))
    media_names = set(os.path.basename(n) for n in z.namelist() if n.startswith('word/media/'))

    # MTEF → LaTeX（691/691 已验证）
    latex_map, fstats = extract_latex_map(docx_bytes)
    latex_by_media = {os.path.basename(k): v.strip() for k, v in latex_map.items()}

    def latex_from_object(block):
        rid = None
        m = RE_IMAGEDATA.search(block)
        if m: rid = m.group(1)
        if not rid:
            allr = RE_RID.findall(block)
            if allr: rid = allr[0]
        target = relmap.get(rid, '') if rid else ''
        return latex_by_media.get(os.path.basename(target))

    def omml_rough(block):
        ts = re.findall(r'<m:t[^>]*>([\s\S]*?)</m:t>', block)
        s = ''.join(unescape(t) for t in ts).strip()
        return f'${s}$' if s else None

    def inline_nodes(body, img_collector):
        content = []
        for tok in RE_FINE.finditer(body):
            s = tok.group(0); low = s.lower()
            if low.startswith('<w:object') or low.startswith('<w:pict'):
                tex = latex_from_object(s)
                content.append({'type': 'inlineMath', 'attrs': {'latex': tex}} if tex
                               else {'type': 'text', 'text': '【公式待补】'})
            elif low.startswith('<w:drawing'):
                for rid in RE_BLIP.findall(s):
                    name = os.path.basename(relmap.get(rid, ''))
                    if name in media_names: img_collector.append(name)
            elif low.startswith('<m:omath'):
                tex = omml_rough(s)
                if tex: content.append({'type': 'inlineMath', 'attrs': {'latex': tex}})
            elif low.startswith('<w:t'):
                m = RE_T.match(s)
                if m and m.group(1): content.append({'type': 'text', 'text': unescape(m.group(1))})
            elif low.startswith('<w:tab'):
                content.append({'type': 'text', 'text': '    '})
            elif low.startswith('<w:br'):
                content.append({'type': 'text', 'text': '\n'})
        merged = []
        for n in content:
            if n['type'] == 'text' and merged and merged[-1]['type'] == 'text':
                merged[-1]['text'] += n['text']
            else: merged.append(n)
        return merged

    def text_only(body):
        return ''.join(unescape(t) for t in RE_T.findall(body)).strip()

    doc_content = []
    pending_ex = None
    used_imgs = set()
    stats = {'paragraphs': 0, 'chapters': 0, 'subsections': 0, 'examples': 0, 'formulas': 0,
             'images': 0, 'subquestions': 0, 'text_chars': 0, 'formula_stats': fstats}

    for pm in RE_PARA.finditer(xml):
        body = pm.group(1) or ''
        stats['paragraphs'] += 1
        t = text_only(body)
        if not t and '<w:object' not in body and '<a:blip' not in body and '<w:pict' not in body:
            continue
        imgs = []
        inline = inline_nodes(body, imgs)
        stats['formulas'] += sum(1 for n in inline if n['type'] == 'inlineMath')
        stats['text_chars'] += sum(len(n.get('text','')) for n in inline)

        def add_images_to(target):
            for name in imgs:
                target.append({'type': 'image', 'attrs': {'src': f'/api/textbook-assets/{name}', 'alt': name}})
                used_imgs.add(name)
                stats['images'] += 1

        ch = CHAPTER_RE.match(t)
        ex = EXAMPLE_RE.match(t)
        sub = SUBQ_RE.match(t)
        if ch:
            stats['chapters'] += 1
            node = {'type': 'heading', 'attrs': {'level': 2}, 'content': inline}
            doc_content.append(node); pending_ex = None; continue
        if ex:
            stats['examples'] += 1
            # rawTitle 用重建后的完整文本（含 $LaTeX$），避免 OLE 掏空导致的"且，．"空洞
            full_inline = ''.join(
                n.get('text', '') if n['type'] == 'text'
                else '$' + n.get('attrs', {}).get('latex', '') + '$'
                for n in inline
            )
            ex_wrapper = {'type': 'exampleContainer', 'attrs': {
                'index': stats['examples'], 'label': f'例{ex.group(1) or stats["examples"]}',
                'rawTitle': full_inline[:80]},
                'content': [{'type': 'paragraph', 'content': inline}]}
            doc_content.append(ex_wrapper); pending_ex = ex_wrapper
            add_images_to(ex_wrapper['content']); continue
        # 小节标题提升层级（原文文本完整保留），不误伤含公式/证明/求的长段落
        if (SUBHEAD_RE.match(t) and '<w:object' not in body and '<m:oMath' not in body
                and not BAD_HEAD_RE.search(t) and len(t) <= 40):
            stats['subsections'] += 1
            doc_content.append({'type': 'heading', 'attrs': {'level': 3}, 'content': inline})
            pending_ex = None
            for name in imgs:
                doc_content.append({'type': 'image', 'attrs': {'src': f'/api/textbook-assets/{name}', 'alt': name}})
                used_imgs.add(name); stats['images'] += 1
            continue
        if not t and imgs:
            if pending_ex is not None:
                add_images_to(pending_ex['content'])
            else:
                # 无归属图也保留，且每图只落一个节点（旧版重复追加导致重复计数）
                for name in imgs:
                    doc_content.append({'type': 'image', 'attrs': {'src': f'/api/textbook-assets/{name}', 'alt': name}})
                    used_imgs.add(name); stats['images'] += 1
            continue
        if sub and pending_ex is not None:
            stats['subquestions'] += 1
            pending_ex['content'].append({'type': 'paragraph', 'attrs': {'subQuestion': int(sub.group(1))}, 'content': inline})
            add_images_to(pending_ex['content']); continue
        doc_content.append({'type': 'paragraph', 'content': inline})
        add_images_to(doc_content)

    assets = {}
    if include_images:
        for name in used_imgs:
            entry = 'word/media/' + name
            if entry in z.namelist():
                assets[name] = base64.b64encode(z.read(entry)).decode('ascii')

    return {'ok': True, 'tiptap': {'type': 'doc', 'content': doc_content},
            'stats': stats, 'assets': assets}

def main():
    raw = sys.stdin.read()
    req = json.loads(raw)
    cmd = req.get('command', 'parse')
    if cmd != 'parse':
        print(json.dumps({'ok': False, 'error': f'unknown command {cmd}'}, ensure_ascii=False))
        return
    path = req['docx_path']
    with open(path, 'rb') as f:
        data = f.read()
    try:
        result = parse_docx(data, include_images=req.get('include_images', True))
        print(json.dumps(result, ensure_ascii=False))
    except Exception as e:
        import traceback
        print(json.dumps({'ok': False, 'error': str(e), 'trace': traceback.format_exc()}, ensure_ascii=False))

if __name__ == '__main__':
    main()
