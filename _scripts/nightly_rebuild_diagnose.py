# -*- coding: utf-8 -*-
"""nightly_rebuild_diagnose.py — 每晚 23:00「重建 + 诊断」批处理（无需人值守）。

流程：
 1) rebuild_v3.py（重建卷 PDF/docx + 图核对 + 校对标记）
 2) diff_ocr_vlm.py（一次 OCR vs VLM 二次识别 diff/诊断）
 3) 结果落盘：_eval/round3_acceptance/nightly/YYYYMMDD/{rebuild_v3.pdf,docx,DIFF_LIST.md,DIFF_LOG.json,V3_SELFCHECK.json,verify_fig_*.png,reconcile 报告,run.json,run.log}
失败不影响另一阶段；最终 run.json 标记 ok。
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

run = {"date": DATE, "startedAt": datetime.now().isoformat(timespec="seconds"), "steps": {}}
t0 = time.time()
try:
    log("step1 rebuild_v3")
    r = subprocess.run([sys.executable, "-X", "utf8", os.path.join(REPO, r"_scripts\rebuild_v3.py")],
                       cwd=REPO, env=env, capture_output=True, text=True, encoding="utf-8", timeout=3600)
    run["steps"]["rebuild"] = {"ok": r.returncode == 0, "code": r.returncode, "tail": (r.stdout or "")[-800:]}
    log(f"rebuild rc={r.returncode}")
except Exception as e:  # noqa: BLE001
    run["steps"]["rebuild"] = {"ok": False, "error": str(e)[:300]}
    log(f"rebuild FAIL {e}")

try:
    log("step2 diff/diagnose")
    r = subprocess.run([sys.executable, "-X", "utf8", os.path.join(REPO, r"_scripts\diff_ocr_vlm.py")],
                       cwd=REPO, env=env, capture_output=True, text=True, encoding="utf-8", timeout=1800)
    run["steps"]["diagnose"] = {"ok": r.returncode == 0, "code": r.returncode, "tail": (r.stdout or "")[-800:]}
    log(f"diagnose rc={r.returncode}")
except Exception as e:  # noqa: BLE001
    run["steps"]["diagnose"] = {"ok": False, "error": str(e)[:300]}
    log(f"diagnose FAIL {e}")

try:
    log("step3 reconcile question_figures")
    r = subprocess.run([sys.executable, "-X", "utf8", os.path.join(REPO, r"_scripts\reconcile_question_figures.py")],
                       cwd=REPO, env=env, capture_output=True, text=True, encoding="utf-8", timeout=1800)
    run["steps"]["figure_reconcile"] = {"ok": r.returncode == 0, "code": r.returncode, "tail": (r.stdout or "")[-800:]}
    log(f"reconcile rc={r.returncode}")
except Exception as e:  # noqa: BLE001
    run["steps"]["figure_reconcile"] = {"ok": False, "error": str(e)[:300]}
    log(f"reconcile FAIL {e}")

# 落盘产物
for name in ("rebuild_v3.pdf", "rebuild_v3.docx", "DIFF_LIST.md", "DIFF_LOG.json",
             "V3_SELFCHECK.json", "verify_fig_q9.png", "verify_fig_q10.png", "verify_fig_q15.png",
             "Q15_TABLES.json", "PROOF_MARKS.json"):
    src = os.path.join(SRC, name)
    if os.path.isfile(src):
        shutil.copy2(src, os.path.join(OUT, name))
run["finishedAt"] = datetime.now().isoformat(timespec="seconds")
run["durationSec"] = round(time.time() - t0, 1)
run["ok"] = all(s.get("ok") for s in run["steps"].values())
json.dump(run, open(os.path.join(OUT, "run.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
open(os.path.join(OUT, "run.log"), "w", encoding="utf-8").write("\n".join(LOG) + "\n")
print(f"[nightly] done -> {OUT} ok={run['ok']}")
