# -*- coding: utf-8 -*-
"""
浙江考情库 · 纯净版原卷重构批处理（合规洗卷入仓）
==================================================
流程：原卷 →（位图裁页眉页脚）→ OCR/结构化 → 题目 JSON
     → 结构化 Markdown → 干净 PDF（密封线/无第三方 Logo）
     → 上传干净 PDF 到试卷资源库 + 题目批量入库

合规：不做任何像素级水印洗白；仅裁掉页眉页脚，正文由模型转录重生。
断点续传：progress.json（原子替换）；已完成状态直接跳过。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import shutil
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(r"D:\华祺云师_考情卷库")
NORM = ROOT / "规范化"
REPORT = ROOT / "_reports" / "clean_regen"
OUT = ROOT / "纯净重生卷"
PROGRESS = ROOT / "zj_clean_regen_progress.json"
PROJECT = Path(r"E:\华祺云师AI")
WORKER = PROJECT / "server" / "batch" / "regenerateCleanPaper.js"
SSH_KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"
REMOTE = "ubuntu@106.54.29.9"
REMOTE_IMPORT = "/var/teacher-api/_zj_import_server.js"
REMOTE_UPLOAD = "/var/teacher-api/_zj_clean_upload_paper.js"
IMPORT_FLUSH = 50

# 全国高中数学口径：年级必须命中高一/高二/高三；学科必须命中数学（显式或数学专题关键词）
GRADE_HINT = re.compile(r"高一|高二|高三")
MATH_HINT = re.compile(r"数学|三角函数|解三角形|圆锥曲线|数列|导数|立体几何|解析几何|概率统计|压轴题|新定义|集合|不等式|圆锥曲线|函数与导数|选择题|填空题|解答题|填选压轴")
# 明确非数学学科（命中即排除，除非同时命中"数学"字样）
NON_MATH_HINT = re.compile(r"语文|英语|听力|阅读理解|物理|化学|生物|历史|地理|政治|道德与法治|信息技术|科学试卷")
JUNK_HINT = re.compile(
    r"答题纸|答题卡|参考答案|解析版|解析卷|学生用卷|答案详解|试题答案|评分参考"
    r"|答案解析|详解版|答案版|教师版|解析答案|原卷答案|数学答案|答案\(|答案（"
    r"|教学进度|进度安排|教案|课件|公开课| resources?大全|配套同步资源|教师用书|说课"
)
# .doc 老格式解析失败率高（样本中 1 份失败），且需 LibreOffice 转换；纳入队列但单独标记
DOC_EXT = (".pdf", ".docx", ".doc")


def now():
    return datetime.now().isoformat(timespec="seconds")


def load_progress():
    if PROGRESS.exists():
        try:
            return json.loads(PROGRESS.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"version": 1, "created_at": now(), "updated_at": now(), "files": {}, "stats": {}}


def save_progress(p):
    p["updated_at"] = now()
    tmp = PROGRESS.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(p, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, PROGRESS)


def parse_meta(name):
    parts = name.rsplit("_", 1)[0].split("_")
    year, region, grade_term, exam = (parts + ["Unknown"] * 4)[:4]
    m = re.match(r"(高一|高二|高三)?(上|下|Unknown)?", grade_term)
    return {
        "year": year, "region": region,
        "grade": m.group(1) or "Unknown",
        "term": m.group(2) or "Unknown",
        "exam_type": exam, "source_type": "zj_clean_regen",
    }


def is_highschool_math(name: str, all_grades: bool) -> bool:
    """全国高中数学严格口径：高中年级 + 数学学科；all_grades=False 时额外限浙江"""
    if not GRADE_HINT.search(name):
        return False
    if NON_MATH_HINT.search(name) and not re.search(r"数学", name):
        return False
    if not MATH_HINT.search(name):
        return False
    if not all_grades and not re.search(r"浙江|杭州|宁波|温州|嘉兴|湖州|绍兴|金华|衢州|舟山|台州|丽水|余姚|慈溪|义乌", name):
        return False
    return True


def select_files(limit=None, sample=False, all_grades=False):
    files = []
    for p in sorted(NORM.iterdir()):
        if not p.is_file() or p.suffix.lower() not in DOC_EXT:
            continue
        n = p.name
        if JUNK_HINT.search(n):
            continue
        if not is_highschool_math(n, all_grades):
            continue
        files.append(p)
    if sample:
        pdfs = [f for f in files if f.suffix.lower() == ".pdf"][:30]
        docx = [f for f in files if f.suffix.lower() in (".docx", ".doc")][:20]
        files = pdfs + docx
    if limit:
        files = files[:limit]
    return files


async def run_worker(path: Path, out: Path, grade: str, timeout=900) -> dict:
    proc = await asyncio.create_subprocess_exec(
        "node", "--env-file=.env.local", str(WORKER),
        str(path), str(out), grade, "数学",
        cwd=str(PROJECT),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    so = stdout.decode("utf-8", "replace")
    se = stderr.decode("utf-8", "replace")
    if proc.returncode != 0:
        raise RuntimeError(f"worker rc={proc.returncode}: {se[-600:]}")
    m = re.search(r"REGEN_RESULT\s+(\{.*\})", so)
    if not m:
        raise RuntimeError("worker 未输出 REGEN_RESULT: " + so[-400:] + se[-200:])
    return json.loads(m.group(1))


async def process_one(path: Path, p: dict, sem: asyncio.Semaphore, sample=False) -> dict:
    key = str(path)
    ent = p["files"].setdefault(key, {
        "id": key, "name": path.name, "status": "pending", "meta": parse_meta(path.name),
    })
    if ent.get("status") in ("success", "partial_success", "skipped", "failed"):
        return ent
    async with sem:
        t0 = time.time()
        try:
            grade = ent["meta"]["grade"] if ent["meta"]["grade"] != "Unknown" else "高一"
            subdir = OUT / ("sample" if sample else "batch")
            subdir.mkdir(parents=True, exist_ok=True)
            result = await run_worker(path, subdir, grade)
            ent.update({
                "status": "success", "error": None,
                "question_count": result.get("questionCount"),
                "pdf_path": result.get("pdfPath"),
                "q_path": result.get("qPath"),
                "parsed_by": result.get("pathUsed"),
                "vision_used": result.get("visionUsed"),
                "cropped": result.get("cropped"),
                "removed_noise": result.get("removedNoise"),
                "pdf_bytes": result.get("pdfBytes"),
                "imported": False,
                "elapsed_sec": round(time.time() - t0, 2),
                "updated_at": now(),
            })
        except Exception as exc:
            ent.update({
                "status": "failed", "error": f"{type(exc).__name__}: {exc}",
                "imported": False, "updated_at": now(),
            })
        p["stats"]["processed"] = p["stats"].get("processed", 0) + 1
        save_progress(p)
        return ent


def flush_import(p: dict, force=False, no_import=False) -> int:
    if no_import:
        return 0
    pending = [e for e in p["files"].values()
               if e.get("status") == "success" and not e.get("imported") and e.get("q_path")]
    if not pending or (not force and len(pending) < IMPORT_FLUSH):
        return 0
    batch = pending[:400] if force else pending[:IMPORT_FLUSH]

    items = []
    for e in batch:
        try:
            q = json.loads(Path(e["q_path"]).read_text(encoding="utf-8"))
            items.append({
                "name": q.get("sourceFile") or e.get("name"),
                "status": "success",
                "meta": {**e.get("meta", {}), "clean_regen": True},
                "questions": q.get("questions", []),
            })
        except Exception:
            pass
    if not items:
        return 0
    payload = REPORT / "import_payload.json"
    payload.parent.mkdir(parents=True, exist_ok=True)
    payload.write_text(json.dumps(items, ensure_ascii=False), encoding="utf-8")
    remote_json = "/tmp/zj_clean_import.json"
    cmds = [
        ["scp", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", str(payload), f"{REMOTE}:{remote_json}"],
        ["ssh", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", REMOTE,
         f"cd /var/teacher-api && node {REMOTE_IMPORT} {remote_json}"],
    ]
    for c in cmds:
        r = subprocess.run(c, capture_output=True, text=True, encoding="utf-8",
                           errors="replace", timeout=900)
        if r.returncode != 0:
            print(f"[IMPORT_ERR] {r.stderr[-400:]}", flush=True)
            return 0
        if c[0] == "ssh":
            print(f"[IMPORT] {r.stdout.strip()[-200:]}", flush=True)

    # 干净 PDF + questions JSON 一并上传试卷资源库（best-effort）
    pairs, sidecars = [], []
    for e in batch:
        pp = e.get("pdf_path")
        if not pp or not Path(pp).exists():
            continue
        item = {"pdfPath": str(Path(pp).resolve())}
        jp = e.get("q_path")
        if jp and Path(jp).exists():
            item["jsonPath"] = "/tmp/zj_clean_json/" + Path(jp).name
            sidecars.append(str(Path(jp).resolve()))
        pairs.append(item)
    if pairs:
        # 结构化骨架先整目录上传一次，再上传清单（避免 400 次 scp）
        if sidecars:
            local_dir = REPORT / "json_sidecar"
            local_dir.mkdir(parents=True, exist_ok=True)
            for src in sidecars:
                try:
                    shutil.copy2(src, local_dir / Path(src).name)
                except Exception:
                    pass
            subprocess.run(
                ["ssh", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", REMOTE,
                 "mkdir -p /tmp/zj_clean_json"], capture_output=True, text=True, timeout=120)
            subprocess.run(
                ["scp", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no",
                 str(local_dir) + "/.", f"{REMOTE}:/tmp/zj_clean_json/"],
                capture_output=True, text=True, timeout=600)
        payload2 = REPORT / "pdf_upload_list.json"
        payload2.write_text(json.dumps(pairs, ensure_ascii=False), encoding="utf-8")
        remote2 = "/tmp/zj_clean_pdf_list.json"
        r = subprocess.run(
            ["scp", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", str(payload2), f"{REMOTE}:{remote2}"],
            capture_output=True, text=True, timeout=300)
        if r.returncode == 0:
            r = subprocess.run(
                ["ssh", "-i", SSH_KEY, "-o", "StrictHostKeyChecking=no", REMOTE,
                 f"cd /var/teacher-api && node {REMOTE_UPLOAD} {remote2}"],
                capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=900)
            print(f"[PAPER_UPLOAD] {r.stdout.strip()[-200:]}" if r.returncode == 0
                  else f"[PAPER_UPLOAD_ERR] {r.stderr[-300:]}", flush=True)

    for e in batch:
        e["imported"] = True
    save_progress(p)
    p["stats"]["imported"] = p["stats"].get("imported", 0) + len(batch)
    return len(batch)


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sample", action="store_true")
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--all-grades", action="store_true", help="不限浙江高一高二，处理全部试卷")
    ap.add_argument("--concurrency", type=int, default=4)
    ap.add_argument("--no-import", action="store_true")
    args = ap.parse_args()

    REPORT.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    p = load_progress()
    files = select_files(limit=args.limit, sample=args.sample, all_grades=args.all_grades)
    print(f"[INFO] 待重构 {len(files)} 份，样本={args.sample}，并发={args.concurrency}", flush=True)

    if not args.no_import:
        n = flush_import(p, force=True, no_import=args.no_import)
        if n:
            print(f"[RESUME] 补入上次积压 {n} 份", flush=True)

    sem = asyncio.Semaphore(args.concurrency)
    done = 0
    for i in range(0, len(files), args.concurrency):
        chunk = files[i:i + args.concurrency]
        await asyncio.gather(*(process_one(f, p, sem, args.sample) for f in chunk),
                             return_exceptions=True)
        done += len(chunk)
        if not args.no_import and done % IMPORT_FLUSH < args.concurrency:
            flush_import(p, no_import=args.no_import)
        if done % 50 == 0 or done == len(files):
            st = {}
            for e in p["files"].values():
                st[e.get("status")] = st.get(e.get("status"), 0) + 1
            print(f"[PROGRESS] {done}/{len(files)} | {st}", flush=True)

    if not args.no_import:
        flush_import(p, force=True, no_import=args.no_import)

    save_progress(p)
    st = {}
    for e in p["files"].values():
        st[e.get("status")] = st.get(e.get("status"), 0) + 1
    print(f"[DONE] 状态分布 {st}", flush=True)
    out = REPORT / ("sample_report.json" if args.sample else "batch_run.json")
    out.write_text(json.dumps({
        "stats": st, "progress_stats": p["stats"],
        "samples": [e for e in p["files"].values() if e.get("status") == "success"][:50],
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[REPORT] {out}", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
