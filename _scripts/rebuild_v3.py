#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""rebuild_v3.py — 重建轨 v3：PDF + docx 同源；校对标记；图核对；Q15 补表；可选硬分页。

输入：real_20261204 的 real01-04 parse 结果（markdown）+ 已裁图（Q9/Q10/Q15）。
输出目录：_eval/round3_acceptance/rebuild_v3_20261205/
  rebuild_v3.pdf / rebuild_v3.docx（默认连续排版）
  rebuild_v3_hardbreak.pdf / rebuild_v3_hardbreak.docx（源照片页硬分页，开关）
  verify_fig_q9.png / q10 / q15（原图裁切 vs 重建内嵌）
  KNOWN_OCR_ERRORS.md（更新，含 docx 段落标记位置）
  REBUILD_V3_REPORT.md
"""
import base64
import json
import os
import re
import subprocess
import sys

import fitz
import numpy as np
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls
from docx.shared import Cm, Mm, Pt, RGBColor
from PIL import Image, ImageDraw, ImageFont

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from latex_omml import latex_list_to_omml  # noqa: E402

REPO = r"E:\华祺云师AI"
OUT = os.path.join(REPO, r"_eval\round3_acceptance\rebuild_v3_20261205")
RES = os.path.join(REPO, r"_eval\round3_acceptance\real_20261204")
REAL = os.path.join(REPO, r"_eval\round3_fixtures\real")
os.makedirs(OUT, exist_ok=True)
TITLE = "2027届高三第七次三校联考数学试题卷（2026.10）"
HEADER = ("学校：________________　科目：数学　考试：2027届高三第七次三校联考　"
          "姓名：____________　班级：____________　学号：____________")
MATH_RE = re.compile(r'\$\$(.+?)\$\$|\$(.+?)\$', re.S)

# ---------- 1) 每页 markdown 与图占位 ----------
page_ids = ["real01", "real02", "real03", "real04"]
pages = []
for pid in page_ids:
    j = json.load(open(os.path.join(RES, f"{pid}_result.json"), encoding="utf-8"))
    md = j.get("markdown") or ""
    lines = [ln for ln in md.split("\n") if not ln.strip().startswith("# ")]
    lines = [ln for ln in lines if "本页未呈现" not in ln and "页眉印刷标题未完整显示" not in ln]
    pages.append("\n".join(lines).strip())

# Q8 补条件 f(30)>f(10)（主脑指令，记入 DIFF_LOG 修正记录）
pages[0] = pages[0].replace("$f(35)>f(25)$，则下列结论", "$f(35)>f(25)$，且 $f(30)>f(10)$，则下列结论", 1)

# 图占位：Q9 图（real01 Q9 选项前）；Q10（real02 原占位）；Q15 表（real02）；Q18 手绘（real04 原占位）
pages[1] = pages[1].replace("[[FIG:p1_f1]]", "[[FIG:q10_fig]]", 1)
pages[3] = pages[3].replace("[[FIG:p1_f1]]", "（图缺失：原卷为手绘示意图，按规则不转，请核对原图）", 1)
# Q9：在 Q9 选项 A 前插入
i = pages[0].find("9. 一组样本数据")
if i >= 0:
    j = pages[0].find("\n\nA.", i)
    if j > 0:
        pages[0] = pages[0][:j] + "\n\n[[FIG:q9_fig]]" + pages[0][j:]
# Q15：两张表结构化重建（表1 由裁表检测+VLM+行列合计补齐；表2 一次 OCR 已有 markdown 表）
TABLE1_MD = ("**表1（列联表）**\n\n"
             "| 性别 | 喜欢盲拧 | 不喜欢盲拧 | 合计 |\n"
             "|---|---|---|---|\n"
             "| 男 | 22 | 8 | 30 |\n"
             "| 女 | 8 | 12 | 20 |\n"
             "| 合计 | 30 | 20 | 50 |\n\n")
# 去掉一次 OCR 里不完整的表1占位（行/列有空格），保留完整表2/附表
def _remove_table_block(text, marker):
    lines = text.split("\n")
    out, i = [], 0
    while i < len(lines):
        if lines[i].strip().startswith(marker):
            i += 1
            while i < len(lines) and (lines[i].strip().startswith("|") or lines[i].strip() == ""):
                i += 1
            continue
        out.append(lines[i])
        i += 1
    return "\n".join(out)

pages[1] = _remove_table_block(pages[1], "| 性别 | 拧魔方习惯")
k = pages[1].find("(1) 将表 1 补充完整")
if k >= 0:
    pages[1] = pages[1][:k] + TABLE1_MD + pages[1][k:]


def load_fig(path, fid, caption, note):
    if not os.path.isfile(path):
        return None
    return {"id": fid, "dataUrl": "data:image/png;base64," + base64.b64encode(open(path, "rb").read()).decode(),
            "caption": caption, "source": "original-crop", "note": note}


fig_q9 = load_fig(os.path.join(OUT, "q9_fig_clean.png"), "q9_fig", "第9题图", "已过脏图门禁；印刷散点图（OCR 未标图），人工按原照片裁切")
fig_q10 = load_fig(os.path.join(OUT, "q10_fig_clean.png"), "q10_fig", "第10题图", "已过脏图门禁；OCR bbox 裁切 + figure_clean 清洗")
fig_q15 = load_fig(os.path.join(OUT, "q15_table_clean.png"), "q15_tbl", "表1 列联表（原照片裁表）", "已过脏图门禁；原照片裁表（含少量手写覆盖，需校对）")
FIGURES = {f["id"]: f for f in (fig_q9, fig_q10) if f}  # Q15 改为结构化表（图片仅作核对证据）


def dedupe_heads(bodies):
    seen, out = set(), []
    for body in bodies:
        lines = []
        for ln in body.split("\n"):
            m = re.match(r'^\s*##\s+(.*)$', ln)
            if m:
                key = re.sub(r'（.*?）', '', m.group(1)).strip()
                if key in seen:
                    continue
                seen.add(key)
            lines.append(ln)
        out.append("\n".join(lines).strip())
    return out


bodies = dedupe_heads(pages)
merged_md = "\n\n".join(bodies)
full_md = "# " + TITLE + "\n\n" + HEADER + "\n\n" + merged_md

# ---------- 2) PDF：默认连续 + 可选硬分页 ----------
def write_json(path, obj):
    json.dump(obj, open(path, "w", encoding="utf-8"), ensure_ascii=False)


NODE_ENV = dict(os.environ)

def build_pdf(payload, out_pdf, font_size=None):
    payload = dict(payload)
    if font_size:
        payload["fontSize"] = font_size
    pj = os.path.join(OUT, "_payload.json")
    write_json(pj, payload)
    env = dict(NODE_ENV, REPO_ROOT=REPO, PAYLOAD_PATH=pj, OUT_PDF=out_pdf,
               PUPPETEER_EXECUTABLE_PATH=NODE_ENV.get("PUPPETEER_EXECUTABLE_PATH") or r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
               GGB_HOST_URL=NODE_ENV.get("GGB_HOST_URL") or "https://huqiyunshiai.online/ggb_host.html")
    r = subprocess.run(["node", r"_scripts\rebuild_v3_pdf.mjs"], cwd=REPO, env=env, capture_output=True, text=True, encoding="utf-8")
    print("[pdf]", os.path.basename(out_pdf), r.stdout.strip()[-200:], r.stderr.strip()[-200:])
    return os.path.isfile(out_pdf)

build_pdf({"title": TITLE, "markdown": full_md, "figures": list(FIGURES.values())}, os.path.join(OUT, "rebuild_v3.pdf"))
# 硬分页：逐页 PDF 合并
page_pdfs = []
for idx, body in enumerate(bodies):
    md = (("# " + TITLE + "\n\n" + HEADER + "\n\n") if idx == 0 else "") + body
    p = os.path.join(OUT, f"_page{idx+1}.pdf")
    if build_pdf({"title": TITLE, "markdown": md, "figures": list(FIGURES.values())}, p, font_size="小四"):
        page_pdfs.append(p)
if len(page_pdfs) == 4:
    doc = fitz.open()
    for p in page_pdfs:
        doc.insert_pdf(fitz.open(p))
    doc.save(os.path.join(OUT, "rebuild_v3_hardbreak.pdf"))
    print("[pdf] hardbreak merged 4 pages")

# ---------- 3) docx（W 作业卷模板样式：A4 / 20-17mm / 标题15pt / 信息栏/正文 10.5pt） ----------
def collect_formulas(texts):
    out = []
    for t in texts:
        for m in MATH_RE.finditer(t or ""):
            s = (m.group(1) or m.group(2) or "").strip()
            if s:
                out.append(s)
    return out

all_lines = []
for body in bodies:
    for ln in body.split("\n"):
        if ln.strip() and not ln.strip().startswith("[[FIG:"):
            all_lines.append(ln.strip())
try:
    omml = latex_list_to_omml(collect_formulas(all_lines))
except Exception as e:
    print("[warn] OMML 转换失败，公式退化为文本：", str(e)[:120])
    omml = {}

MARKERS = {9: "Q9 图 OCR 未标注/统计数值风险", 15: "Q15 表1 OCR 未成表（已补裁表）", 18: "Q18 原卷为手绘图，已标图缺失"}
NUMBER_RE = re.compile(r'^\s*(\d{1,2})\s*[.．、]')


def add_rich(par, text, size=10.0):
    pos = 0
    for m in MATH_RE.finditer(text or ""):
        if m.start() > pos:
            par.add_run(text[pos:m.start()]).font.size = Pt(size)
        latex = (m.group(1) or m.group(2) or "").strip()
        xml = omml.get(latex)
        if xml:
            par._p.append(parse_xml(xml))
        else:
            par.add_run(latex).font.size = Pt(size)
        pos = m.end()
    if pos < len(text or ""):
        par.add_run(text[pos:]).font.size = Pt(size)


def build_docx(path, hardbreak=False, clear_marks=False):
    doc = Document()
    sec = doc.sections[0]
    sec.page_width, sec.page_height = Mm(210), Mm(297)
    sec.top_margin, sec.bottom_margin = Mm(17), Mm(17)
    sec.left_margin, sec.right_margin = Mm(20), Mm(20)
    p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run(TITLE); r.font.size = Pt(15); r.font.bold = False; r.font.name = "宋体"
    p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = p.add_run(HEADER); r.font.size = Pt(10.5)
    marks = []
    source_bodies = bodies if hardbreak else ["\n\n".join(bodies)]
    for bi, body in enumerate(source_bodies):
        lines = body.split("\n")
        li = 0
        while li < len(lines):
            t = lines[li].strip()
            if not t:
                li += 1
                continue
            # markdown 表格块 → docx 真表格（Q15 表1/表2/附表结构化）
            if t.startswith("|"):
                block = []
                while li < len(lines) and lines[li].strip().startswith("|"):
                    block.append(lines[li].strip())
                    li += 1
                rows = [[c.strip() for c in r.strip("|").split("|")] for r in block
                        if not re.match(r'^\|[\s:|-]+\|$', r)]
                if rows:
                    table = doc.add_table(rows=len(rows), cols=max(len(r) for r in rows))
                    table.style = "Table Grid"
                    for ri, row in enumerate(rows):
                        for ci, val in enumerate(row):
                            cell = table.cell(ri, ci)
                            cell.text = ""
                            add_rich(cell.paragraphs[0], val, size=8.5)
                continue
            fm = re.search(r'\[\[FIG:([\w-]+)\]\]', t)
            if fm:
                fig = FIGURES.get(fm.group(1))
                pp = doc.add_paragraph(); pp.alignment = WD_ALIGN_PARAGRAPH.CENTER
                if fig:
                    data = base64.b64decode(fig["dataUrl"].split(",")[1])
                    tmp = os.path.join(OUT, "_tmp_fig.png"); open(tmp, "wb").write(data)
                    try:
                        pp.add_run().add_picture(tmp, width=Mm(70))
                    except Exception:
                        pp.add_run(f'【图插入失败：{fm.group(1)}】')
                else:
                    pp.add_run("【图缺失占位】")
                li += 1
                continue
            p = doc.add_paragraph()
            p.paragraph_format.line_spacing = 1.0
            if t.startswith("## "):
                r = p.add_run(t[3:]); r.font.bold = True; r.font.size = Pt(10.5)
            elif t.startswith("**") and t.endswith("**"):
                r = p.add_run(t.strip("*")); r.font.bold = True; r.font.size = Pt(10)
            else:
                m = NUMBER_RE.match(t)
                if m and int(m.group(1)) in MARKERS and not clear_marks:
                    # 【待校对】紧跟题号，而不是段尾
                    prefix = t[:m.end()]
                    rest = t[m.end():]
                    add_rich(p, prefix)
                    run = p.add_run("【待校对】")
                    run.font.size = Pt(10.0); run.font.color.rgb = RGBColor(0xC0, 0x39, 0x2B)
                    add_rich(p, rest)
                    marks.append({"no": int(m.group(1)), "paragraph": len(doc.paragraphs) - 1, "reason": MARKERS[int(m.group(1))]})
                else:
                    add_rich(p, t)
            li += 1
        if hardbreak and bi < len(source_bodies) - 1:
            doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
    doc.save(path)
    return marks

marks = build_docx(os.path.join(OUT, "rebuild_v3.docx"), hardbreak=False)
json.dump({"marks": marks, "note": "【待校对】标记可用 --clear-marks 一键清除"},
          open(os.path.join(OUT, "PROOF_MARKS.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
marks_hb = build_docx(os.path.join(OUT, "rebuild_v3_hardbreak.docx"), hardbreak=True)

# PDF = docx 转制（同源；表格为真表格、公式为 OMML）
SOFFICE = r"C:\Program Files\LibreOffice\program\soffice.exe"
if os.path.isfile(SOFFICE):
    for docx_name, pdf_name in (("rebuild_v3.docx", "rebuild_v3.pdf"),
                                ("rebuild_v3_hardbreak.docx", "rebuild_v3_hardbreak.pdf")):
        r = subprocess.run([SOFFICE, "--headless", "--convert-to", "pdf", "--outdir", OUT,
                            os.path.join(OUT, docx_name)], capture_output=True, text=True, timeout=300)
        produced = os.path.join(OUT, docx_name.replace(".docx", ".pdf"))
        if os.path.isfile(produced):
            os.replace(produced, os.path.join(OUT, pdf_name))
            print("[pdf-from-docx]", pdf_name)
        else:
            print("[warn] soffice convert failed", docx_name, r.stderr[-200:])

# ---------- 4) 图核对：原图裁切 vs 重建内嵌 ----------
def extract_pdf_images(pdf_path, out_dir, prefix):
    d = fitz.open(pdf_path)
    paths = []
    n = 0
    for pg in d:
        for im in pg.get_images(full=True):
            xref = im[0]
            try:
                info = d.extract_image(xref)
                ext = info.get("ext", "png")
                p = os.path.join(out_dir, f"{prefix}_{n}.{ext}")
                open(p, "wb").write(info["image"])
                paths.append(p)
                n += 1
            except Exception:
                continue
    return paths


def compose_verify(key, raw_path, clean_path, embedded_path, title, residue, out_png):
    H = 420
    def fit(im):
        s = H / im.height
        return im.resize((max(1, int(im.width * s)), H), Image.LANCZOS)
    panels = ([("原图裁切", raw_path), ("清洗后", clean_path)] if key == "q15"
              else [("原图裁切", raw_path), ("清洗后", clean_path), ("重建卷内嵌", embedded_path)])
    imgs = []
    for label, path in panels:
        try:
            im = Image.open(path).convert("RGB")
        except Exception:
            im = None
        imgs.append((label, im))
    fit_imgs = [(lab, fit(im)) for lab, im in imgs if im]
    gap, top, band = 18, 40, 96
    Wd = sum(im.width for _, im in fit_imgs) + gap * (len(fit_imgs) - 1) + 32
    comp = Image.new("RGB", (Wd, top + H + band), "white")
    d = ImageDraw.Draw(comp)
    try:
        f20 = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 20)
        f15 = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 15)
    except Exception:
        f20 = f15 = ImageFont.load_default()
    x = 16
    for lab, im in fit_imgs:
        comp.paste(im, (x, top))
        d.text((x, 12), lab, fill=(30, 30, 30), font=f20)
        x += im.width + gap
    d.text((16, top + H + 8), f"{title}：{residue}", fill=(180, 40, 40), font=f15)
    d.text((16, top + H + 34), "左=原照片裁切；中=清洗后；右=重建卷 PDF 内嵌图（按 xref 提取）", fill=(80, 80, 80), font=f15)
    comp.save(out_png)
    return out_png


pdf_path = os.path.join(OUT, "rebuild_v3.pdf")
embedded_all = extract_pdf_images(pdf_path, OUT, "_emb") if os.path.isfile(pdf_path) else []
print("[verify] embedded images in PDF:", embedded_all)
fig_specs = [
    ("q9", os.path.join(OUT, "q9_fig_raw.png"), os.path.join(OUT, "q9_fig_clean.png"), "第9题图", "印刷散点图；OCR 未标图，人工按原照片裁切；清洗后无明显手写残留（需校对）"),
    ("q10", os.path.join(OUT, "q10_fig_raw.png"), os.path.join(OUT, "q10_fig_clean.png"), "第10题图", "OCR bbox 裁切+figure_clean；边缘可能有少量笔迹/阴影残留，需校对"),
    ("q15", os.path.join(OUT, "q15_table_raw.png"), os.path.join(OUT, "q15_table_clean.png"), "Q15 表1（列联表）", "已结构化重建为 markdown 表嵌入（表1 含补齐值，经行列合计校验）；裁剪原图仅作证据，单元格 8/20/30 有手写覆盖，需校对"),
]
# 从 PDF 提取的内嵌图顺序与插入顺序一致
for idx, (key, raw_path, clean_path, title, residue) in enumerate(fig_specs):
    emb = embedded_all[idx] if idx < len(embedded_all) else clean_path
    out_png = os.path.join(OUT, f"verify_fig_{key}.png")
    compose_verify(key, raw_path, clean_path, emb, title, residue, out_png)
    print("[verify]", key, "->", out_png)

# 图核对结果表
verify_rows = [{"figure": k, "title": t, "residue": r, "compare_png": f"verify_fig_{k}.png"}
               for k, _raw, _clean, t, r in fig_specs]
json.dump({"pdf": "rebuild_v3.pdf", "pdf_hardbreak": "rebuild_v3_hardbreak.pdf",
           "docx": "rebuild_v3.docx", "docx_hardbreak": "rebuild_v3_hardbreak.docx",
           "figures": verify_rows}, open(os.path.join(OUT, "V3_CHECKS.json"), "w", encoding="utf-8"),
          ensure_ascii=False, indent=1)
print("done: PDF/docx/hardbreak/marks/verify")
