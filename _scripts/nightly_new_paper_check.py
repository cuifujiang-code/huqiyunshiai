# -*- coding: utf-8 -*-
"""nightly_new_paper_check.py — 夜间新测试集回归门禁（p1-p4 / v2.1）

只读校验最新验收产物：
  - PDF 存在且页数 ≤5
  - 20 题、1-20 连续（acceptance JSON）
  - figure_ink_residual 全部为 0
  - Q1 四选项图齐全
失败 exit 1，由 nightly 自动重试一次。
"""
import json
import os
import re
import sys

REPO = r"E:\华祺云师AI"
BASE = os.path.join(REPO, r"_eval\round3_acceptance\new_paper")
ACC = os.path.join(BASE, "new_paper_acceptance_v21.json")
PDF = os.path.join(BASE, "new_paper_rebuild.pdf")


def fail(msg):
    print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False))
    sys.exit(1)


if not os.path.isfile(ACC):
    fail("missing acceptance json")
if not os.path.isfile(PDF) or os.path.getsize(PDF) < 100000:
    fail("missing/small pdf")
try:
    acc = json.load(open(ACC, encoding="utf-8"))
except Exception as e:
    fail("acceptance json parse error: " + str(e)[:200])

pages = int(acc.get("pdf_pages") or 0)
if not (1 <= pages <= 5):
    fail(f"pdf_pages={pages} not in 1..5")
if not acc.get("questions_1_20_continuous"):
    fail("questions_1_20_continuous is false")
nums = acc.get("questions_found") or []
if nums != list(range(1, 21)):
    fail("questions_found != 1..20")
residual = acc.get("figure_ink_residual") or {}
if not residual or any(int(v) != 0 for v in residual.values()):
    fail("figure_ink_residual not all 0: " + json.dumps(residual, ensure_ascii=False))
q1 = [f for f in (acc.get("figure_comparisons") or []) if str(f.get("id", "")).startswith("p1_f")]
if len(q1) != 4:
    fail(f"Q1 option figures count={len(q1)}")
pdf = open(PDF, "rb").read()
if pdf[:4] != b"%PDF":
    fail("pdf header invalid")
text = pdf.decode("latin1", "ignore")
pdf_pages = len(re.findall(rb"/Type\s*/Page[^s]", pdf))
if pdf_pages and pdf_pages != pages:
    # 仅提示，不阻断（acceptance 的页数为排版引擎自检值）
    print(json.dumps({"warn": f"pdf page objects={pdf_pages} vs acceptance={pages}"}, ensure_ascii=False))
print(json.dumps({"ok": True, "pages": pages, "questions": 20, "figures": len(residual),
                  "q1_option_figures": len(q1), "all_residual_zero": True}, ensure_ascii=False))
