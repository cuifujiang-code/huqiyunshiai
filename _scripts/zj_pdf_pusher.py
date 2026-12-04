# -*- coding: utf-8 -*-
"""
本地 Windows → 服务器：推送纯净重生卷 PDF + questions JSON 并入库。

关键修复：服务器端不再读 `D:\\...` 这类 Windows 本地路径。
流程：本地挑选已生成的 PDF/JSON → ASCII 文件名打包 tar.gz → scp 到服务器暂存目录
     → 服务器端现有 _zj_clean_upload_paper.js 只接收服务器本地文件、写 storage 与 paper 表。

用法：
  python zj_pdf_pusher.py [--limit N] [--dry]
    --limit N  本轮最多推送 N 份（0=全部，默认 0）
    --dry      只列出待推送清单，不做传输
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import tarfile
from datetime import datetime
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(r"D:\华祺云师_考情卷库")
PROGRESS = ROOT / "zj_clean_regen_progress.json"
PROJECT = Path(r"E:\华祺云师AI")
REPORT_DIR = PROJECT / "_reports" / "clean_regen"
STATE = REPORT_DIR / "pdf_push_state.json"
WORK = REPORT_DIR / "_pdf_stage"
SSH_KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"
REMOTE = "ubuntu@106.54.29.9"
STAGING = "/var/teacher-api/_tmp_clean_pdfs"
UPLOADER = "/var/teacher-api/_zj_clean_upload_paper.js"


def ssh(cmd: str, timeout: int = 300):
    return subprocess.run(
        ["ssh", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no",
         "-o", "ConnectTimeout=20", REMOTE, cmd],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)


def scp(local: str, remote: str, timeout: int = 600):
    return subprocess.run(
        ["scp", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", local, remote],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)


def load_state() -> dict:
    if STATE.exists():
        try:
            return json.loads(STATE.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"version": 1, "pushed": [], "updated_at": None}


def save_state(state: dict):
    STATE.parent.mkdir(parents=True, exist_ok=True)
    state["updated_at"] = datetime.now().isoformat(timespec="seconds")
    tmp = STATE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(STATE)


def pick_candidates(p: dict, state: dict) -> list:
    pushed = set(state.get("pushed") or [])
    out = []
    for e in p.get("files", {}).values():
        if e.get("status") not in ("success", "partial_success"):
            continue
        pdf = e.get("pdf_path")
        if not pdf or not Path(pdf).exists():
            continue
        if pdf in pushed:
            continue
        out.append(e)
    return out


def build_batch(candidates: list, work: Path) -> list:
    # 不做目录级批量删除：沙箱 safe-delete 会拦截 >50 文件的 rmtree。
    # 暂存目录里的旧文件无害，服务器端只按 manifest 列出的文件入库。
    work.mkdir(parents=True, exist_ok=True)
    manifest = []
    for e in candidates:
        pdf = Path(e["pdf_path"])
        key = hashlib.md5(str(pdf).encode("utf-8")).hexdigest()[:16]
        staged_pdf = f"zj_{key}.pdf"
        shutil.copy2(pdf, work / staged_pdf)
        item = {
            "pdfPath": f"{STAGING}/{staged_pdf}",
            "title": e.get("name") or pdf.stem,
        }
        q = e.get("q_path")
        if q and Path(q).exists():
            staged_json = f"zj_{key}.json"
            shutil.copy2(q, work / staged_json)
            item["jsonPath"] = f"{STAGING}/{staged_json}"
        meta = e.get("meta") or {}
        year = str(meta.get("year") or "")
        item["year"] = int(year) if year.isdigit() else None
        item["area"] = meta.get("region") or "全国"
        grade = meta.get("grade") or ""
        item["grade"] = grade if grade in ("高一", "高二", "高三") else "高一"
        item["examType"] = meta.get("exam_type") or ""
        manifest.append(item)
    return manifest


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0, help="本轮最多推送份数，0=全部")
    ap.add_argument("--dry", action="store_true")
    args = ap.parse_args()

    if not PROGRESS.exists():
        print("NO_PROGRESS")
        return
    p = json.loads(PROGRESS.read_text(encoding="utf-8"))
    state = load_state()
    candidates = pick_candidates(p, state)
    if args.limit > 0:
        candidates = candidates[:args.limit]
    print(f"CANDIDATES={len(candidates)} ALREADY_PUSHED={len(state.get('pushed') or [])}")
    if not candidates:
        print("NOTHING_TO_PUSH")
        return
    if args.dry:
        for e in candidates[:10]:
            print("DRY", e.get("name"), e.get("pdf_path"))
        return

    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    manifest = build_batch(candidates, WORK)
    print(f"STAGED={len(manifest)}")

    tgz = REPORT_DIR / "zj_pdf_stage.tgz"
    if tgz.exists():
        tgz.unlink()
    with tarfile.open(tgz, "w:gz") as tar:
        for f in sorted(WORK.iterdir()):
            tar.add(f, arcname=f.name)

    r = ssh(f"mkdir -p {STAGING}")
    if r.returncode != 0:
        print("SSH_MKDIR_ERR", r.stderr[-300:])
        return
    r = scp(str(tgz), f"{REMOTE}:/tmp/zj_pdf_stage.tgz")
    if r.returncode != 0:
        print("SCP_ERR", r.stderr[-300:])
        return
    r = ssh(f"tar -xzf /tmp/zj_pdf_stage.tgz -C {STAGING}")
    if r.returncode != 0:
        print("TAR_ERR", r.stderr[-300:])
        return

    manifest_path = REPORT_DIR / "zj_pdf_manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
    r = scp(str(manifest_path), f"{REMOTE}:/tmp/zj_pdf_manifest.json")
    if r.returncode != 0:
        print("SCP_MANIFEST_ERR", r.stderr[-300:])
        return
    r = ssh(f"cd /var/teacher-api && node {UPLOADER} /tmp/zj_pdf_manifest.json")
    print("UPLOAD_RESULT", (r.stdout or "").strip()[-500:])
    if r.returncode != 0:
        print("UPLOAD_ERR", (r.stderr or "")[-400:])
        return

    out = (r.stdout or "").strip()
    if "UPLOAD_ERROR" in out or "skippedMissing" in out and '"skippedMissing":' + str(len(manifest)) in out:
        print("UPLOAD_ABORTED_STATE_UNCHANGED")
        return
    pushed = set(state.get("pushed") or [])
    pushed.update(e["pdf_path"] for e in candidates)
    state["pushed"] = sorted(pushed)
    save_state(state)
    print(f"PUSH_STATE_UPDATED +{len(candidates)} TOTAL={len(state['pushed'])}")


if __name__ == "__main__":
    main()
