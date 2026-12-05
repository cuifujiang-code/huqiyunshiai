# -*- coding: utf-8 -*-
"""nightly_new_paper_check.py — 夜间新测试集回归门禁（p1-p4 / v2.3）

门禁（v2.3 口径）：
  - 20 题、1–20 连续、页数 4–5；
  - 非末页填充率 ≥70%，无半页空白；
  - 印刷图 0 缺失（clean / original_with_marks）；
  - 学生手绘图 0 入卷（student_drawing_blank）；
  - fallback 只允许 clean / original_with_marks / student_drawing_blank。
失败 exit 1，由 nightly 自动重试一次。
"""
import json
import os
import sys

REPO = r"E:\华祺云师AI"
BASE = os.path.join(REPO, r"_eval\round3_acceptance\new_paper")
ACC = os.path.join(BASE, "new_paper_acceptance_v23.json")
PDF = os.path.join(BASE, "new_paper_rebuild.pdf")
ALLOWED = {"clean", "original_with_marks", "student_drawing_blank"}


def fail(msg):
    print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False))
    sys.exit(1)


if not os.path.isfile(ACC):
    fail("missing new_paper_acceptance_v23.json")
if not os.path.isfile(PDF) or os.path.getsize(PDF) < 100000:
    fail("missing/small pdf")
try:
    acc = json.load(open(ACC, encoding="utf-8"))
except Exception as e:
    fail("acceptance json parse error: " + str(e)[:200])

pages = int(acc.get("pdf_pages") or 0)
if not (4 <= pages <= 5):
    fail(f"pdf_pages={pages} not in 4..5")
if not acc.get("questions_1_20_continuous"):
    fail("questions_1_20_continuous is false")
if (acc.get("questions_found") or []) != list(range(1, 21)):
    fail("questions_found != 1..20")
pagination = acc.get("pagination") or {}
fills = pagination.get("per_page_fill_pct") or []
if len(fills) != pages:
    fail("per_page_fill_pct length mismatch")
if not pagination.get("nonlast_fill_ge_70"):
    fail(f"non-last fill <70: {fills}")
figs = acc.get("figures") or []
if not figs:
    fail("no figures")
for f in figs:
    if f.get("fallback") not in ALLOWED:
        fail(f"bad fallback for {f.get('id')}: {f.get('fallback')}")
metrics = acc.get("metrics") or {}
if int(metrics.get("printed_figures_missing", 999)) != 0:
    fail("printed_figures_missing != 0")
if int(metrics.get("student_drawings_in_paper", 999)) != 0:
    fail("student_drawings_in_paper != 0")
q1 = [f for f in figs if str(f.get("id", "")).startswith("p1_f")]
if len(q1) != 4 or any(f.get("fallback") != "clean" for f in q1):
    fail(f"Q1 option figures invalid: {len(q1)}")
student = [f for f in figs if f.get("fallback") == "student_drawing_blank"]
if len(student) != 2 or any(f.get("included") for f in student):
    fail("student drawing blank rule violated")
pdf = open(PDF, "rb").read()
if pdf[:4] != b"%PDF":
    fail("pdf header invalid")
print(json.dumps({"ok": True, "pages": pages, "fill": fills, "questions": 20,
                  "printed_figures_missing": 0, "student_drawings_in_paper": 0,
                  "fallbacks": sorted({f.get("fallback") for f in figs})}, ensure_ascii=False))
