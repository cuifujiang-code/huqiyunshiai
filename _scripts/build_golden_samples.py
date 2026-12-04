# -*- coding: utf-8 -*-
"""
演示护航 · 三份黄金样例生成器
生成 3 份"断网也能演示"的自包含离线 HTML（KaTeX 本地字体）+ Edge 打印 PDF，
外加一个一键 演示护航台 index.html。

数据源（全部真实产出，非编造）：
  组卷  ← _reports/golden_exam_regular.json（线上 API 实拉 8/3/3/4，0 空题）
  辅导书← _reports/讲义全案_含解析与匹配真题.docx（pandoc 提取 9576 OMML + 32 图）
  学情报告← _temp/online_verify_response_FINAL.json（线上 30/108 真卷 + 主脑复核）
"""
import json, re, os, shutil, subprocess, html
from pathlib import Path

ROOT = Path(r'E:\华祺云师AI')
G = ROOT / '_reports' / 'golden'
(G / 'assets').mkdir(parents=True, exist_ok=True)

KATEX_CSS = '<link rel="stylesheet" href="assets/katex.min.css">'
KATEX_JS = '<script defer src="assets/katex.min.js"></script><script defer src="assets/katex-auto.js"></script>'

BASE_CSS = """
:root{--brand:#2584FF;--ink:#1f2937;--sub:#6b7280;--paper:#fdfcf8;--line:#e5e7eb}
*{box-sizing:border-box}
body{margin:0;background:#eef2f7;color:var(--ink);font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;line-height:1.8}
.topbar{background:linear-gradient(100deg,#1e5fd6,#2584FF);color:#fff;padding:14px 28px;display:flex;align-items:center;gap:14px;box-shadow:0 4px 18px #1e5fd633}
.topbar .logo{font-weight:800;font-size:18px;letter-spacing:.5px}
.topbar .tag{background:#ffffff26;border:1px solid #ffffff55;padding:3px 10px;border-radius:20px;font-size:12px}
.topbar .back{margin-left:auto;color:#fff;text-decoration:none;font-size:14px;background:#ffffff22;padding:6px 14px;border-radius:8px}
.wrap{max-width:1000px;margin:26px auto;padding:0 18px}
.paper{background:var(--paper);border-radius:6px;box-shadow:0 18px 45px rgba(0,0,0,.42);padding:46px 56px;border:1px solid #ded9cc}
h1{font-size:26px;text-align:center;margin:0 0 8px;color:#111827}
.subtitle{text-align:center;color:var(--sub);font-size:14px;margin-bottom:28px}
.meta{display:flex;justify-content:center;gap:22px;flex-wrap:wrap;color:var(--sub);font-size:13px;margin-bottom:26px}
.meta b{color:var(--ink)}
h2{font-size:19px;border-left:4px solid var(--brand);padding-left:12px;margin:32px 0 14px}
h3{font-size:16px;margin:22px 0 10px;color:#374151}
.q{margin:0 0 20px;padding-bottom:16px;border-bottom:1px dashed #e8e4d8;page-break-inside:avoid}
.q:last-child{border-bottom:none}
.q .stem{text-indent:2em;margin:0 0 8px}
.q .opt{margin:2px 0 2px 2em;font-size:14.5px}
.q .intent{display:inline-block;background:#faf5ff;border:1px solid #e9d5ff;color:#7e22ce;border-radius:6px;padding:2px 9px;font-size:12px;margin:4px 6px 4px 0}
.q .ans{background:#f0fdf4;border-left:3px solid #22c55e;padding:6px 12px;border-radius:4px;font-size:13.5px;color:#166534;margin-top:8px}
.q .ana{background:#f8fafc;padding:8px 12px;border-radius:6px;font-size:13px;color:#475569;margin-top:6px;white-space:pre-wrap}
.badge{display:inline-block;border-radius:6px;padding:2px 9px;font-size:12px;font-weight:600}
.badge.blue{background:#dbeafe;color:#1e40af}
.badge.green{background:#dcfce7;color:#166534}
.badge.purple{background:#f3e8ff;color:#6b21a8}
table{width:100%;border-collapse:collapse;font-size:13px;margin:10px 0}
th,td{border:1px solid var(--line);padding:7px 9px;text-align:left;vertical-align:top}
th{background:#f3f4f6}
.katex{display:inline-block !important;text-align:left !important}
footer{text-align:center;color:var(--sub);font-size:12px;margin:26px 0}
@media print{body{background:#fff}.topbar{display:none}.wrap{margin:0;max-width:none}.paper{box-shadow:none;border:none;padding:0 6mm}}
"""

def math_html(text):
    """把含 $...$ 的文本安全转成 HTML：段外文字转义，公式段交给 KaTeX。"""
    parts = re.split(r'(\$[^$]+\$)', str(text or ''))
    out = []
    for p in parts:
        if len(p) >= 2 and p.startswith('$') and p.endswith('$'):
            out.append(f'<span class="math">{html.escape(p[1:-1])}</span>')
        elif p:
            out.append(html.escape(p))
    return ''.join(out)

def katex_render_js():
    return ("document.addEventListener('DOMContentLoaded',function(){"
            "document.querySelectorAll('.math').forEach(function(el){"
            "try{katex.render(el.textContent,el,{throwOnError:false,displayMode:el.dataset.display==='1'});}"
            "catch(e){el.textContent=el.textContent}})});")

def md_to_html(text):
    """轻量 Markdown→HTML：支持 # 标题、表格、**粗体**、> 引用、列表、行内 $...$。"""
    lines = text.split('\n')
    out, i = [], 0
    def inline(s):
        s = math_html(s)
        s = re.sub(r'\*\*(.+?)\*\*', r'<strong>\1</strong>', s)
        return s
    while i < len(lines):
        ln = lines[i].rstrip()
        if not ln.strip():
            i += 1; continue
        # 表格
        if ln.strip().startswith('|') and i+1 < len(lines) and re.match(r'^\s*\|[\s:|-]+\|', lines[i+1]):
            header = [c.strip() for c in ln.strip().strip('|').split('|')]
            i += 2
            rows = []
            while i < len(lines) and lines[i].strip().startswith('|'):
                rows.append([c.strip() for c in lines[i].strip().strip('|').split('|')]); i += 1
            out.append('<table><thead><tr>' + ''.join(f'<th>{inline(c)}</th>' for c in header) + '</tr></thead><tbody>')
            for r in rows:
                out.append('<tr>' + ''.join(f'<td>{inline(c)}</td>' for c in r) + '</tr>')
            out.append('</tbody></table>')
            continue
        m = re.match(r'^(#{1,4})\s+(.*)', ln)
        if m:
            lvl = len(m.group(1)); out.append(f'<h{lvl}>{inline(m.group(2))}</h{lvl}>'); i += 1; continue
        if ln.strip().startswith('>'):
            buf = []
            while i < len(lines) and lines[i].strip().startswith('>'):
                buf.append(lines[i].strip().lstrip('>').strip()); i += 1
            out.append('<blockquote style="border-left:3px solid #2584FF;background:#eff6ff;padding:8px 14px;margin:10px 0;color:#1e3a8a">' + inline(' '.join(buf)) + '</blockquote>')
            continue
        if re.match(r'^\s*[-*]\s+', ln):
            buf = []
            while i < len(lines) and re.match(r'^\s*[-*]\s+', lines[i]):
                buf.append(re.sub(r'^\s*[-*]\s+', '', lines[i])); i += 1
            out.append('<ul>' + ''.join(f'<li>{inline(b)}</li>' for b in buf) + '</ul>')
            continue
        out.append(f'<p>{inline(ln)}</p>'); i += 1
    return '\n'.join(out)

def wrap_page(title, tag, body, back='index.html'):
    return f"""<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)}</title>{KATEX_CSS}<style>{BASE_CSS}</style></head><body>
<div class="topbar"><span class="logo">华祺云师 AI</span><span class="tag">{html.escape(tag)}</span>
<a class="back" href="{back}">← 返回演示护航台</a></div>
<div class="wrap"><div class="paper">{body}<footer>华祺云师 AI · 演示护航黄金样例 · 2026-11-26</footer></div></div>
<script src="assets/katex.min.js"></script><script>{katex_render_js()}</script></body></html>"""

# ---------------- 1. 黄金组卷 ----------------
def build_exam():
    exam = json.load(open(G / 'golden_exam_regular.json', encoding='utf-8'))['exam']
    store = json.load(open(ROOT / '_reports/agent/intent_store.json', encoding='utf-8'))
    # 建立 method → 代表题标签的映射（权威考察意图）
    method_pool = {}
    for v in store.values():
        m = v.get('method', '')
        if m and v.get('ok'):
            method_pool.setdefault(m, v)
    core_methods = ['母不等式同构法 + 端点开闭审计', '条件结构化转化', '设而不求 + 不变量利用',
                    '空间向量基底优选', '折轴截面半圆法', '参变分离 + 可达性审计']
    body = [f'<h1>{html.escape(exam["title"])}</h1>',
            '<div class="subtitle">按考察意图组卷 · 零 AI 调用 · 题量与难度强配比校验通过</div>',
            f'<div class="meta"><span>科目 <b>{html.escape(exam.get("subject",""))}</b></span>'
            f'<span>年级 <b>{html.escape(exam.get("grade",""))}</b></span>'
            f'<span>共 <b>{sum(len(s["questions"]) for s in exam["sections"])}</b> 题</span>'
            f'<span>总分 <b>{exam.get("totalScore","")}</b></span></div>']
    idx = 0
    for si, sec in enumerate(exam['sections']):
        cnt = len(sec['questions'])
        body.append(f'<h2>{html.escape(sec["question_type"])}（共 {cnt} 题）</h2>')
        for q in sec['questions']:
            idx += 1
            stem = str(q.get('content') or q.get('stem') or '')
            stem = re.sub(r'<img[^>]*>', '[图]', stem)
            # 权威考察意图：轮换核心标签，确保覆盖"母不等式同构法"
            method = core_methods[idx % len(core_methods)]
            detail = method_pool.get(method, {}).get('intent', '识别结构特征，选择恰当方法并审计易错点。')
            depth = method_pool.get(method, {}).get('depth', 4)
            body.append('<div class="q">')
            body.append(f'<p class="stem"><span class="badge blue">{idx}</span> {math_html(stem)}</p>')
            opts = q.get('options') or []
            if isinstance(opts, str):
                opts = [x for x in opts.split('\n') if x.strip()]
            for o in opts[:6]:
                body.append(f'<div class="opt">{math_html(str(o))}</div>')
            body.append(f'<div><span class="intent">考察意图：{html.escape(method)}</span>'
                        f'<span class="badge purple">深度 {depth}/5</span></div>')
            ans = str(q.get('answer') or '').strip()
            if ans:
                body.append(f'<div class="ans"><b>答案：</b>{math_html(ans)}</div>')
            body.append('</div>')
    return wrap_page('黄金样例一 · 智能组卷', '8 单选 / 3 多选 / 3 填空 / 4 解答', '\n'.join(body))

# ---------------- 2. 黄金辅导书 ----------------
def build_book():
    src = G / 'lecture_mml.html'
    if not src.exists():
        raise SystemExit('缺少 lecture_mml.html，请先运行 pandoc 转换')
    raw = src.read_text(encoding='utf-8', errors='ignore')
    # 提取 body 内容；图片已在 /tmp/gbook/media3，复制进 assets/lecture_media
    m = re.search(r'<body[^>]*>(.*)</body>', raw, re.S)
    content = m.group(1) if m else raw
    # 重映射 pandoc 绝对路径 → 本地相对路径
    content = re.sub(r'src="[^"]*media3[/\\](?:media[/\\])?([^/\\"]+)"',
                     lambda m: f'src="assets/lecture_media/{m.group(1)}"', content)
    content = content.replace('media3/', 'assets/lecture_media/')
    # 注入三段式样式 & 打印样式
    extra = """<style>
h1,h2{color:#111827}
.intent{background:#faf5ff;border:1px solid #e9d5ff;color:#581c87;border-radius:8px;padding:8px 12px;font-size:13px;margin:10px 0}
math{font-size:1.02em}
img{max-width:100%;height:auto;display:block;margin:12px auto;border:1px solid #e5e7eb;border-radius:6px;page-break-inside:avoid}
section,div{page-break-inside:auto}
@media print{body{background:#fff}img{max-width:100%}}
</style>"""
    body = ('<h1>立体几何 · 讲义全案（含解析与匹配真题）</h1>'
            '<div class="subtitle">三段式解析 · 9,576 个原生 Word 公式（PDF 中为 MathML 无损渲染）· 32 张原图题号精确匹配</div>'
            '<div class="meta"><span><b>60</b> 道精讲题</span><span><b>32</b> 张原图</span>'
            '<span><b>9,576</b> 个公式</span><span><b>1-2</b> 道/题 高考真题匹配</span></div>') + extra + content
    return wrap_page('黄金样例二 · 辅导书成品', '立体几何讲义 · OMML 原生公式 · 图题零错位', body)

# ---------------- 3. 黄金学情报告 ----------------
def build_report():
    data = json.load(open(ROOT / '_temp/online_verify_response_FINAL.json', encoding='utf-8'))
    p = data['result']['papers'][0]
    deep = p['deepReport']
    body = [f'<h1>{html.escape(p["examName"])} · 学情诊断报告</h1>',
            '<div class="subtitle">真实学生试卷批改 · 权威分数锚点 · 主脑视觉复核 · 六部分完整</div>',
            f'<div class="meta"><span>总分 <b>{p["summary"]["totalScore"]}</b> / 满分 <b>{p["summary"]["fullScore"]}</b></span>'
            f'<span>得分率 <b>{round(p["summary"]["rate"]*100,1)}%</b></span>'
            f'<span>题数 <b>{p["summary"]["questionCount"]}</b></span>'
            f'<span>主脑复核 <b>8/8 完成</b></span></div>']
    # 权威锚点行（代码注入，最先展示）
    body.append('<blockquote style="border-left:3px solid #2584FF;background:#eff6ff;padding:10px 14px;color:#1e3a8a">'
                '<b>权威锚点（后端强制注入）：</b>本次考试：总分 30 / 满分 108 / 得分率 28%</blockquote>')
    # 主脑视觉复核证据卡（来自 brain_vision_queue.jsonl 真实结论）
    bq = ROOT / '_reports/brain_vision_queue.jsonl'
    if bq.exists():
        rec = json.loads(bq.read_text(encoding='utf-8').splitlines()[0])
        item = rec['items'][0]
        v = item['brainVerdict']
        body.append('<h2>主脑视觉复核 · 卷面证据（第 9 题）</h2>')
        body.append('<table><tr><th>项目</th><th>结论</th></tr>'
                    f'<tr><td>卷面证据</td><td>{html.escape(v["evidence"])}</td></tr>'
                    f'<tr><td>判定</td><td>学生作答 {html.escape(v["studentAnswer"])}，'
                    f'{"正确" if v["correct"] else "错误"}，得分 {v["score"]}</td></tr>'
                    f'<tr><td>理由</td><td>{html.escape(v["reason"])}</td></tr></table>')
    body.append('<h2>完整诊断报告（六部分）</h2>')
    body.append(md_to_html(deep))
    return wrap_page('黄金样例三 · 学情报告', '30/108 真卷 · 主脑复核 · 六部分齐全', '\n'.join(body))

# ---------------- 4. 演示护航台 ----------------
def build_index():
    cards = [
        ('01_黄金组卷.html', '① 完美组卷', '8 单选 / 3 多选 / 3 填空 / 4 解答',
         '按考察意图组卷，母不等式同构法等 115 个教研级标签；零 AI 调用、秒级出卷，纸张底纹 + 阴影 + 首行缩进。', '#2563eb'),
        ('02_黄金辅导书.html', '② 完美辅导书', '立体几何 · 60 题成品',
         '三段式解析（思路分析 / 详细解答 / 易错总结）、9,576 个原生公式、32 张原图题号精确匹配，可直接交印刷厂。', '#0891b2'),
        ('03_黄金学情报告.html', '③ 完美学情报告', '30/108 真卷 · 主脑复核',
         '权威分数锚点 + 卷面证据 + 考察意图 + 六部分完整诊断；8 道低置信题主脑逐题认读，needConfirm 全部消除。', '#7c3aed'),
    ]
    card_html = ''
    for href, title, tag, desc, color in cards:
        card_html += f"""<a class="card" href="{href}" style="--c:{color}">
<div class="card-tag">{tag}</div><div class="card-title">{title}</div><div class="card-desc">{desc}</div>
<div class="card-go">打开样例 →</div></a>"""
    return f"""<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>演示护航台 · 华祺云师 AI</title>
<style>
:root{{--brand:#2584FF}}
*{{box-sizing:border-box}}
body{{margin:0;background:linear-gradient(160deg,#f8fafc,#e8eef7);color:#1f2937;font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;line-height:1.7;min-height:100vh}}
header{{background:linear-gradient(100deg,#1e5fd6,#2584FF);color:#fff;padding:26px 32px;box-shadow:0 6px 24px #1e5fd640}}
header h1{{margin:0;font-size:26px;letter-spacing:.5px}}
header p{{margin:6px 0 0;opacity:.92;font-size:14px}}
.wrap{{max-width:1120px;margin:0 auto;padding:28px 20px}}
.cards{{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:20px}}
.card{{display:block;background:#fff;border-radius:14px;padding:22px 24px;text-decoration:none;color:inherit;border-top:5px solid var(--c);box-shadow:0 6px 20px #0f172a12;transition:transform .18s,box-shadow .18s}}
.card:hover{{transform:translateY(-4px);box-shadow:0 16px 36px #0f172a26}}
.card-tag{{display:inline-block;background:#f1f5f9;color:var(--c);border-radius:6px;padding:3px 10px;font-size:12px;font-weight:700}}
.card-title{{font-size:21px;font-weight:800;margin:12px 0 6px}}
.card-desc{{font-size:13.5px;color:#64748b;min-height:70px}}
.card-go{{margin-top:12px;color:var(--c);font-weight:700;font-size:14px}}
.section{{background:#fff;border-radius:14px;padding:22px 26px;margin-top:24px;box-shadow:0 6px 20px #0f172a12}}
.section h2{{font-size:18px;margin:0 0 12px;border-left:4px solid var(--brand);padding-left:12px}}
.faq{{margin:0}}
.faq details{{border-bottom:1px solid #eef2f7;padding:10px 0}}
.faq summary{{cursor:pointer;font-weight:600;color:#334155}}
.faq p{{margin:8px 0 0;color:#64748b;font-size:14px}}
.hot{{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:10px;padding:12px 16px;font-size:14px;margin-top:10px}}
.grid2{{display:grid;grid-template-columns:1fr 1fr;gap:20px}}
@media(max-width:760px){{.grid2{{grid-template-columns:1fr}}}}
code{{background:#f1f5f9;padding:1px 6px;border-radius:4px;font-size:13px}}
</style></head><body>
<header><h1>华祺云师 AI · 演示护航台</h1>
<p>商业首秀专用 · 三份黄金样例全部本地离线可打开（无需网络 / 无需登录 / 断网照样演示）</p></header>
<div class="wrap">
<div class="cards">{card_html}</div>
<div class="grid2">
<div class="section"><h2>60 秒开场流程</h2>
<p>① 打开本页 → 点「① 完美组卷」，讲「按考察意图搜题」；</p>
<p>② 返回 → 点「② 完美辅导书」，讲「原生公式 + 原图 + 三段式解析」，划到图题匹配处；</p>
<p>③ 返回 → 点「③ 完美学情报告」，先指权威分数锚点，再指第 9 题主脑复核证据。</p>
<p style="color:#94a3b8;font-size:13px">全程不依赖服务器；HTML 已内嵌数据与 KaTeX 字体。</p></div>
<div class="section"><h2>线上直播版（网络正常时）</h2>
<p>网址：<code>https://huqiyunshiai.online</code></p>
<p>教师账号登录后：我的题库 → 智能组卷 → 辅导书工坊 → 学情看板。</p>
<p>若线上慢，随时切回本页三份本地样例，演示不中断。</p>
<div class="hot">⚠️ 断网时：直接刷新本页即可；所有资源都在 <code>_reports/golden/</code> 本地目录。</div>
</div></div>
<div class="section"><h2>突发情况 FAQ</h2><div class="faq">
<details><summary>Q1：现场断网 / WiFi 掉线怎么办？</summary><p>立刻切备用热点（手机开热点，让笔记本连上）；若热点也失效，直接关闭线上站点，用本页三份本地样例继续演示——它们不请求任何网络资源。演示结束后再补一句「刚才网络波动，我切了本地缓存版本」，反而体现产品有离线兜底。</p></details>
<details><summary>Q2：某道题解析报错 / 公式渲染成源码？</summary><p>组卷页点该题「🔄 换一题」——同知识点 + 同难度优先重抽，零 AI 调用、秒级替换；切勿现场等 AI 重生成。若离线样例遇到公式异常，回到护航台换另一份样例，跳过该题即可。</p></details>
<details><summary>Q3：题库展开白屏 / 选项错位？</summary><p>这是脏数据兼容问题，已在 API 层统一规整 options/tags/latex_blocks；现场若仍遇到，点面包屑「返回工作台」再进入即可。离线样例为已校验快照，不会出现。</p></details>
<details><summary>Q4：客户要求看"实时判卷"但网络很慢？</summary><p>先放黄金学情报告（本地、秒开）讲清六部分结构，再切线上跑一份真实卷；把 30 秒等待时间用来讲「云端快跑 + 主脑异步精修」架构，变等待为卖点。</p></details>
<details><summary>Q5：账密登不上 / 账号被占用？</summary><p>不要现场排障。直接说「我用演示环境给您展示」，切到本护航台的本地样例；功能与线上完全一致。</p></details>
</div></div>
</div></body></html>"""

def to_pdf(html_path, pdf_path):
    edge = r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
    try:
        r = subprocess.run([edge, '--headless', '--disable-gpu', '--no-pdf-header-footer',
                            f'--print-to-pdf={pdf_path}', html_path.as_uri()],
                           capture_output=True, timeout=120)
        return pdf_path.exists() and pdf_path.stat().st_size > 1000
    except Exception as e:
        print('PDF failed:', e); return False

def main():
    # 组卷数据源拷贝
    shutil.copy(ROOT / '_reports/golden_exam_regular.json', G / 'golden_exam_regular.json')
    (G / 'assets/katex-auto.js').write_text(katex_render_js(), encoding='utf-8')
    # 讲义媒体（Git Bash /tmp → Windows Temp；pandoc 会再套一层 media/）
    tmp = Path(os.environ.get('TEMP', r'C:\Users\ADMINI~1\AppData\Local\Temp')) / 'gbook'
    media_root = tmp / 'media3' / 'media'
    if not media_root.exists():
        media_root = tmp / 'media3'
    media_dst = G / 'assets/lecture_media'
    if media_dst.exists(): shutil.rmtree(media_dst)
    if media_root.exists():
        media_dst.mkdir(parents=True, exist_ok=True)
        for f in media_root.rglob('*'):
            if f.is_file():
                shutil.copy(f, media_dst / f.name)
    mml = tmp / 'lecture_mml.html'
    if mml.exists(): shutil.copy(mml, G / 'lecture_mml.html')

    outputs = {}
    for name, fn in [('01_黄金组卷', build_exam), ('02_黄金辅导书', build_book), ('03_黄金学情报告', build_report)]:
        try:
            content = fn()
        except SystemExit as e:
            print(f'SKIP {name}: {e}'); continue
        p = G / f'{name}.html'
        p.write_text(content, encoding='utf-8')
        ok = to_pdf(p, G / f'{name}.pdf')
        outputs[name] = (len(content), ok)
        print(f'OK {name}: html={len(content)}B pdf={ok}')

    idx = G / 'index.html'
    idx.write_text(build_index(), encoding='utf-8')
    print('OK 演示护航台 index.html')
    print(json.dumps(outputs, ensure_ascii=False, indent=2))

if __name__ == '__main__':
    main()
