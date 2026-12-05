# -*- coding: utf-8 -*-
"""nightly_rebuild_diagnose.py — 每晚 23:00「重建 + 诊断 + 新测试集」批处理。

步骤（每步失败自动重试一次，重试记录在 run.json.attempts）：
 1) rebuild_v3.py（real01-04 重建卷 PDF/docx + 图核对 + 校对标记）
 2) diff_ocr_vlm.py（一次 OCR vs VLM 二次识别 diff/诊断）
 3) reconcile_question_figures.py（题图对账）
 4) nightly_new_paper_check.py（新测试集 p1-p4 / v2.2：20题、≤5页、印刷图0缺失、学生手绘0入卷）
结果落盘：_eval/round3_acceptance/nightly/YYYYMMDD/…（含新测试集 PDF/acceptance）
"""
import json
import os
import shutil
import subprocess
import sys
import time
from datetime import datetime

REPO = r"E:\华祺云师AI"
BASE = os.path.join(REPO, r"_eval\round3_acceptance")
SRC = os.path.join(BASE, "rebuild_v3_20261205")
NEWP = os.path.join(BASE, "new_paper")
OUTROOT = os.path.join(BASE, "nightly")
DATE = datetime.now().strftime("%Y%m%d")
OUT = os.path.join(OUTROOT, DATE)
os.makedirs(OUT, exist_ok=True)
LOG = []


def log(msg):
    line = f"[{datetime.now().strftime('%H:%M:%S')}] {msg}"
    LOG.append(line)
    print(line, flush=True)


env = dict(os.environ)
env.setdefault("PYTHONUTF8", "1")
env.setdefault("PYTHONIOENCODING", "utf-8")
env.setdefault("PUPPETEER_EXECUTABLE_PATH", r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
if not os.path.isfile(env["PUPPETEER_EXECUTABLE_PATH"]):
    env["PUPPETEER_EXECUTABLE_PATH"] = r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"
env.setdefault("GGB_HOST_URL", "https://huqiyunshiai.online/ggb_host.html")


def run_step(name, script, timeout=3600):
    """执行一步；失败自动重试一次，并记录 attempts。"""
    attempts = []
    for attempt in (1, 2):
        log(f"step {name} attempt {attempt}")
        try:
            r = subprocess.run([sys.executable, "-X", "utf8", script],
                               cwd=REPO, env=env, capture_output=True, text=True,
                               encoding="utf-8", timeout=timeout)
            rec = {"attempt": attempt, "ok": r.returncode == 0, "code": r.returncode,
                   "tail": (r.stdout or "")[-800:]}
            attempts.append(rec)
            if r.returncode == 0:
                return {"ok": True, "attempts": attempts, "tail": (r.stdout or "")[-800:]}
        except Exception as e:  # noqa: BLE001
            attempts.append({"attempt": attempt, "ok": False, "error": str(e)[:300]})
        if attempt == 1:
            log(f"{name} failed, retry once")
            time.sleep(2)
    return {"ok": False, "attempts": attempts, "tail": (attempts[-1].get("tail") or "")[-800:]}


run = {"date": DATE, "startedAt": datetime.now().isoformat(timespec="seconds"), "steps": {}}
t0 = time.time()
run["steps"]["rebuild"] = run_step("rebuild_v3", os.path.join(REPO, r"_scripts\rebuild_v3.py"))
run["steps"]["diagnose"] = run_step("diagnose", os.path.join(REPO, r"_scripts\diff_ocr_vlm.py"), 1800)
run["steps"]["figure_reconcile"] = run_step("figure_reconcile", os.path.join(REPO, r"_scripts\reconcile_question_figures.py"), 1800)
run["steps"]["new_paper_v23"] = run_step("new_paper_v23", os.path.join(REPO, r"_scripts\nightly_new_paper_check.py"), 600)

# 落盘产物
for name in ("rebuild_v3.pdf", "rebuild_v3.docx", "DIFF_LIST.md", "DIFF_LOG.json",
             "V3_SELFCHECK.json", "verify_fig_q9.png", "verify_fig_q10.png", "verify_fig_q15.png",
             "Q15_TABLES.json", "PROOF_MARKS.json"):
    src = os.path.join(SRC, name)
    if os.path.isfile(src):
        shutil.copy2(src, os.path.join(OUT, name))
for name in ("new_paper_rebuild.pdf", "new_paper_acceptance_v23.json"):
    src = os.path.join(NEWP, name)
    if os.path.isfile(src):
        shutil.copy2(src, os.path.join(OUT, name))

run["finishedAt"] = datetime.now().isoformat(timespec="seconds")
run["durationSec"] = round(time.time() - t0, 1)
# 新测试集是新增门禁：失败不否决旧的 rebuild/diagnose，但 overall 标记需全部 ok
run["ok"] = all(s.get("ok") for s in run["steps"].values())
json.dump(run, open(os.path.join(OUT, "run.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
open(os.path.join(OUT, "run.log"), "w", encoding="utf-8").write("\n".join(LOG) + "\n")
print(f"[nightly] done -> {OUT} ok={run['ok']}")
