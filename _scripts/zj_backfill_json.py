# -*- coding: utf-8 -*-
"""
补齐「试卷定制导出」所需的结构化骨架（questions JSON）。

背景：全量跑批启动时上传脚本只传干净 PDF，未同步 questions JSON。
本脚本从 progress.json 找到所有成功卷，按干净 PDF 的 sha256 前缀命名 JSON，
批量 scp 到服务器 /var/teacher-api/storage/exam-papers/json/。

幂等：重复执行只会覆盖同名 JSON，不会重复入库。
用法：python zj_backfill_json.py [--limit N]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(r"D:\华祺云师_考情卷库")
PROGRESS = ROOT / "zj_clean_regen_progress.json"
# scp 对中文路径传参会被 shell 转义，staging 必须用纯 ASCII 路径
STAGE = Path(r"C:\Temp\zj_json_backfill")
SSH_KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"
REMOTE = "ubuntu@106.54.29.9"
REMOTE_TMP = "/tmp/zj_clean_json"
REMOTE_DIR = "/var/teacher-api/storage/exam-papers/json"


def ssh(cmd: str, timeout=300):
    return subprocess.run(
        ["ssh", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", REMOTE, cmd],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    p = json.loads(PROGRESS.read_text(encoding="utf-8"))
    entries = [e for e in p.get("files", {}).values()
               if e.get("status") == "success" and e.get("pdf_path") and e.get("q_path")]
    if args.limit > 0:
        entries = entries[:args.limit]
    if not entries:
        print("NO_ENTRIES")
        return

    STAGE.mkdir(parents=True, exist_ok=True)
    copied = 0
    for e in entries:
        pdf = Path(e["pdf_path"])
        q = Path(e["q_path"])
        if not pdf.exists() or not q.exists():
            continue
        digest = hashlib.sha256(pdf.read_bytes()).hexdigest()[:16]
        try:
            shutil.copy2(q, STAGE / f"clean_{digest}.json")
            copied += 1
        except Exception as exc:
            print("COPY_FAIL", q.name, str(exc)[:100])
    print(f"STAGED {copied} / {len(entries)}")
    if not copied:
        return

    ssh(f"mkdir -p {REMOTE_TMP} && sudo mkdir -p {REMOTE_DIR}")
    files = sorted(str(p) for p in STAGE.glob("clean_*.json"))
    r = subprocess.run(
        ["scp", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", *files, f"{REMOTE}:{REMOTE_TMP}/"],
        capture_output=True, text=True, timeout=900)
    if r.returncode != 0:
        print("SCP_FAIL", r.stderr[-300:])
        return
    r = ssh(f"sudo cp -f {REMOTE_TMP}/*.json {REMOTE_DIR}/ && "
            f"sudo chmod 644 {REMOTE_DIR}/*.json && "
            f"echo REMOTE_JSON_COUNT=$(ls {REMOTE_DIR}/*.json 2>/dev/null | wc -l)", timeout=300)
    print("REMOTE", r.stdout.strip()[-200:], r.stderr.strip()[-200:])
    print("BACKFILL_DONE", copied)


if __name__ == "__main__":
    main()
