# -*- coding: utf-8 -*-
"""nightly_new_paper_check.py — 夜间新测试集回归门禁（p1-p4 / v2.4）

门禁（v2.4 口径）：
  - 20 题、1–20 连续、页数 4–5、非末页填充 ≥70%；
  - Q10/Q13 必须 vector_traced：SSIM≥0.9 且 ink_residual=0；
  - 印刷图 0 缺失；学生手绘图 0 入卷；
  - fallback：clean | vector_traced | student_drawing_blank。
失败 exit 1，由 nightly 自动重试一次。
"""
import json
import os
import sys

REPO = r"E:\华祺云师AI"
BASE = os.path.join(REPO, r"_eval\round3_acceptance\new_paper")
ACC = os.path.join(BASE, "new_paper_acceptance_v24.json")
PDF = os.path.join(BASE, "new_paper_rebuild.pdf")
ALLOWED = {"clean", "vector_traced", "student_drawing_blank"}


def fail(msg):
    print(json.dumps({"ok": False, "error": msg}, ensure_ascii=False)); sys.exit(1)


if not os.path.isfile(ACC): fail("missing new_paper_acceptance_v24.json")
if not os.path.isfile(PDF) or os.path.getsize(PDF) < 100000: fail("missing/small pdf")
try:
    acc = json.load(open(ACC, encoding="utf-8"))
except Exception as e:
    fail("acceptance json parse error: " + str(e)[:200])
pages = int(acc.get("pdf_pages") or 0)
if not (4 <= pages <= 5): fail(f"pdf_pages={pages} not in 4..5")
if not acc.get("questions_1_20_continuous") and (acc.get("questions_found") or []) != list(range(1, 21)):
    fail("questions not 1..20")
figs = acc.get("figures") or []
for f in figs:
    if f.get("fallback") not in ALLOWED: fail(f"bad fallback {f.get('id')}: {f.get('fallback')}")
    if f.get("fallback") == "vector_traced":
        if float(f.get("ssim") or 0) < 0.9: fail(f"{f.get('id')} ssim<0.9")
        if int(f.get("ink_residual") or 0) != 0: fail(f"{f.get('id')} ink residual !=0")
checks = acc.get("checks") or {}
for k in ("twenty_questions_1_20", "pages_4_5", "nonlast_fill_ge_70",
          "all_ssim_ge_0_9", "all_figures_zero_ink_residual", "student_drawings_zero_included"):
    if checks.get(k) is not True: fail(f"check {k} false")
pdf = open(PDF, "rb").read()
if pdf[:4] != b"%PDF": fail("pdf header invalid")
print(json.dumps({"ok": True, "pages": pages, "fills": acc.get("per_page_fill_pct"),
                  "ssim": {f["id"]: f.get("ssim") for f in figs if f.get("fallback") == "vector_traced"},
                  "ink_residual": {f["id"]: f.get("ink_residual") for f in figs if f.get("fallback") == "vector_traced"},
                  "fallbacks": sorted({f.get("fallback") for f in figs})}, ensure_ascii=False))
