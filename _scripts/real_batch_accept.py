#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""real_batch_accept.py — 真机 11 张实拍批量验收（/parse + PDF + 证据）

用法（在仓库根目录）：
    python _scripts/real_batch_accept.py            # 全量 11 张
    python _scripts/real_batch_accept.py real01     # 单张

产物：_eval/round3_acceptance/real_20261204/
    <id>_result.json   线上 parse 返回原文（stats/warnings/markdown/figures）
    <id>.pdf           线上生成的 PDF
    <id>_p1.png ...    每页渲染图（用于人工核对图形）
"""
import base64
import json
import os
import posixpath
import sys
import time

import paramiko

KEY = os.environ.get("ROUND3_KEY", r"D:\360安全浏览器下载\huaqiyunshiai.pem")
HOST = os.environ.get("ROUND3_HOST", "106.54.29.9")
REMOTE_ROOT = "/var/teacher-api"
REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.environ.get("ROUND3_REAL_OUT") or os.path.join(REPO, "_eval", "round3_acceptance", "real_20261204")
REAL_DIR = os.path.join(REPO, "_eval", "round3_fixtures", "real")

SERVER = r'''
import { readFileSync, writeFileSync } from "node:fs"
const { default: handler } = await import("/var/teacher-api/api/paper-tools/index.js")
const b64 = readFileSync("/tmp/real_batch.jpg").toString("base64")
function mockRes(){return{headers:{},code:200,payload:null,bin:null,setHeader(k,v){this.headers[k]=v;return this},status(c){this.code=c;return this},json(o){this.payload=o;return this},send(b){this.bin=b;return this},get headersSent(){return !!this.payload||!!this.bin}}}
async function call(url, body){const req={method:"POST",originalUrl:url,url,headers:{},identity:{id:"real-batch"},body};const res=mockRes();await handler(req,res);return res}
const t0 = Date.now()
const pr = await call("/api/paper-tools/parse", { images:[{base64:b64,name:"real.jpg"}], figureMode:"auto" })
const p = pr.payload || {}
const out = {
  parseHttp: pr.code, success: !!p.success, message: p.message,
  title: p.title || "", markdown: p.markdown || "",
  stats: p.stats || {}, warnings: p.warnings || [],
  figures: (p.figures||[]).map(f=>({ id:f.id, source:f.source, hasImg:!!f.dataUrl, note:f.note||"", redraw:f.redraw||null, caption:f.caption||"", srcW:f.srcWidth||null, srcH:f.srcHeight||null })),
  parseMs: Date.now() - t0,
}
if (p.success) {
  try {
    const pdf = await call("/api/paper-tools/images-to-pdf", { structured:{ title:p.title, markdown:p.markdown, figures:p.figures, warnings:p.warnings }, title:p.title, paperSize:"A4", pageNumbers:true, layout:{ paperSize:"A4", pageNumbers:true, answerSpace:38 } })
    out.pdfHttp = pdf.code
    if (pdf.bin?.length) { writeFileSync("/tmp/real_batch.pdf", pdf.bin); out.pdfBytes = pdf.bin.length }
  } catch (e) { out.pdfError = String(e?.message||e).slice(0,200) }
}
console.log("RESULT_JSON:" + JSON.stringify(out))
process.exit(0)
'''


def connect():
    last = None
    for user in ("ubuntu", "root", "lighthouse"):
        cli = paramiko.SSHClient()
        cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        try:
            cli.connect(hostname=HOST, port=22, username=user, key_filename=KEY,
                        timeout=20, look_for_keys=False, allow_agent=False)
            print(f"[ok] {user}@{HOST}")
            return cli
        except Exception as e:  # noqa: BLE001
            last = e
            try:
                cli.close()
            except Exception:  # noqa: BLE001
                pass
    raise SystemExit(f"[fail] SSH 登录失败：{last}")


def render_pdf(pdf_path, prefix):
    try:
        import fitz  # PyMuPDF
        doc = fitz.open(pdf_path)
        for i, page in enumerate(doc):
            page.get_pixmap(dpi=110).save(f"{prefix}_p{i+1}.png")
        return len(doc)
    except Exception as e:  # noqa: BLE001
        print("[warn] render pdf:", e)
        return 0


def main():
    manifest = json.load(open(os.path.join(REAL_DIR, "manifest.json"), encoding="utf-8"))
    photos = manifest["photos"]
    only = sys.argv[1] if len(sys.argv) > 1 else None
    if only:
        photos = [p for p in photos if p["id"] == only]
    os.makedirs(OUT, exist_ok=True)
    cli = connect()
    sftp = cli.open_sftp()
    try:
        with sftp.open("/tmp/real_batch.mjs", "w") as f:
            f.write(SERVER)
        done = 0
        for p in photos:
            pid = p["id"]
            local = os.path.join(REAL_DIR, p["file"])
            print(f"\n===== {pid} ({p.get('source','')} p{p.get('page','?')}) =====")
            t0 = time.time()
            sftp.put(local, "/tmp/real_batch.jpg")
            try:
                sftp.remove("/tmp/real_batch.pdf")
            except Exception:  # noqa: BLE001
                pass
            local_pdf = os.path.join(OUT, f"{pid}.pdf")
            if os.path.exists(local_pdf):
                os.remove(local_pdf)
            _in, out, err = cli.exec_command(
                "cd /var/teacher-api && node --env-file=.env --env-file=.env.local /tmp/real_batch.mjs",
                timeout=600)
            so = out.read().decode("utf-8", "replace")
            se = err.read().decode("utf-8", "replace")
            res = None
            for line in so.splitlines():
                if line.startswith("RESULT_JSON:"):
                    res = json.loads(line[len("RESULT_JSON:"):])
            if not res:
                print("[fail] 无 RESULT_JSON; stderr tail:", se[-500:])
                continue
            res["batch"] = {"id": pid, "file": p["file"], "source": p.get("source", ""),
                            "page": p.get("page"), "content": p.get("content", ""),
                            "notes": p.get("notes", ""), "elapsedMs": int((time.time() - t0) * 1000)}
            with open(os.path.join(OUT, f"{pid}_result.json"), "w", encoding="utf-8") as f:
                json.dump(res, f, ensure_ascii=False, indent=1)
            st = res.get("stats") or {}
            print("[stats]", json.dumps({k: st.get(k) for k in (
                "questionCount", "mathCount", "figureCount", "failedFigures",
                "tightVisualFigures", "standardRedrawFigures", "commanderRedrawFigures",
                "unverifiedSchematicFigures", "originalCropFigures", "redrawFallbacks")}, ensure_ascii=False))
            for w in (res.get("warnings") or [])[:6]:
                print("  W:", str(w)[:160])
            try:
                sftp.get("/tmp/real_batch.pdf", os.path.join(OUT, f"{pid}.pdf"))
                pages = render_pdf(os.path.join(OUT, f"{pid}.pdf"), os.path.join(OUT, pid))
                print(f"[pdf] {res.get('pdfBytes')} bytes, {pages} pages")
            except Exception as e:  # noqa: BLE001
                print("[warn] pdf download:", e)
            done += 1
    finally:
        sftp.close()
        cli.close()
    print(f"\n[done] {done}/{len(photos)}")


if __name__ == "__main__":
    main()
