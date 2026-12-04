# -*- coding: utf-8 -*-
"""探查 document.xml：段落样式、例题标记、图片/公式在段落中的排列规律。"""
import sys, io, zipfile, re, html, collections
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
path = r"F:\崔福江\2027届高考复习讲义\立体几何中档及培优.docx"
z = zipfile.ZipFile(path)
xml = z.read('word/document.xml').decode('utf-8', errors='replace')
rels = z.read('word/_rels/document.xml.rels').decode('utf-8', errors='replace')
relmap = dict(re.findall(r'Id="(rId\d+)"[^>]*Target="([^"]+)"', rels))

paras = re.findall(r'<w:p(?:\s[^>]*)?>[\s\S]*?</w:p>|<w:p(?:\s[^>]*)?/>', xml)
print('total paragraphs:', len(paras))

def pstyle(p):
    m = re.search(r'<w:pStyle[^>]*w:val="([^"]+)"', p)
    return m.group(1) if m else ''

def ptext(p):
    ts = re.findall(r'<w:t(?:\s[^>]*)?>([\s\S]*?)</w:t>', p)
    return html.unescape(''.join(ts)).strip()

styles = collections.Counter()
ex_rows = []
for i, p in enumerate(paras):
    st = pstyle(p)
    t = ptext(p)
    styles[st] += 1
    if re.match(r'^(第\s*\d+讲|例\s*\d|例题|例\b|[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）)', t):
        nobj = len(re.findall(r'<w:object', p))
        nimg = len(re.findall(r'<a:blip[^>]*r:embed="(rId\d+)"', p))
        ndraw = len(re.findall(r'<w:drawing', p))
        imgs = [relmap.get(x, '?') for x in re.findall(r'<a:blip[^>]*r:embed="(rId\d+)"', p)]
        ex_rows.append((i, st, t[:60], nobj, nimg, ndraw, imgs[:2]))

print('\n=== 段落样式分布 ===')
for st, c in styles.most_common(20):
    print(f'  {st or "(none)"}: {c}')

print(f'\n=== 标题/例题标记段落 共{len(ex_rows)}，前60 ===')
for r in ex_rows[:60]:
    print(f'  p{r[0]:04d} style={r[1]!r:14} obj={r[3]} img={r[4]} draw={r[5]} | {r[2]} | {r[6]}')

# 图片所在段落分布
print('\n=== 含位图(blip)段落分布 ===')
img_paras = []
for i, p in enumerate(paras):
    blips = re.findall(r'<a:blip[^>]*r:embed="(rId\d+)"', p)
    if blips:
        imgs = [relmap.get(x, '?') for x in blips]
        img_paras.append((i, ptext(p)[:40], imgs[:3]))
print('含位图段落数:', len(img_paras))
for r in img_paras[:25]:
    print(f'  p{r[0]:04d} | {r[1]!r} | {r[2]}')
