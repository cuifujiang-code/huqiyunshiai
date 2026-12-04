#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
round3_acceptance.py —— A5/A6 执行器（主脑 A 包）
=================================================
A5：应用 B 包分支后部署（备份 → 语法校验 → pm2 restart → 健康检查）
A6：三张回归样张（高清干净 / 高清脏图 / 低清）走**线上真实解析链路**，
    校验 stats 契约 + 生成 PDF 截图，产出验收证据。

用法：
    python _scripts/round3_acceptance.py health
    python _scripts/round3_acceptance.py deploy            # 读取 _scripts/round3_deploy_manifest.txt
    python _scripts/round3_acceptance.py case high_clean
    python _scripts/round3_acceptance.py case high_dirty
    python _scripts/round3_acceptance.py case low_res
    python _scripts/round3_acceptance.py all

环境变量：
    ROUND3_KEY    SSH 私钥路径（默认 D:\\360安全浏览器下载\\huaqiyunshiai.pem）
    ROUND3_HOST   服务器地址（默认 106.54.29.9）
    ROUND3_PY     本地 python（用于 PDF 渲染，可选）
"""
import base64
import io
import json
import os
import posixpath
import sys
import time

try:
    import paramiko
except Exception:  # noqa: BLE001
    print("[fatal] 需要 paramiko：pip install paramiko")
    sys.exit(2)

KEY = os.environ.get("ROUND3_KEY", r"D:\360安全浏览器下载\huaqiyunshiai.pem")
HOST = os.environ.get("ROUND3_HOST", "106.54.29.9")
PORT = 22
REMOTE_ROOT = "/var/teacher-api"
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIXTURES = os.path.join(REPO_ROOT, "_eval", "round3_fixtures")
REPORTS = os.environ.get("ROUND3_REPORTS") or os.path.join(REPO_ROOT, "_eval", "round3_acceptance")
MANIFEST = os.path.join(REPO_ROOT, "_scripts", "round3_deploy_manifest.txt")

EXPECT = {
    "high_clean": {
        "desc": "高清干净样张：必须走 1:1 复刻（tightVisualFigures>=1）；1:1 不加脚注（PDF 不得出现『标准重绘』『系统重绘』）",
        "checks": [("tightVisualFigures", ">=", 1), ("unverifiedSchematicFigures", "==", 0),
                   ("__pdf_note__", "not_contains", "标准重绘"),
                   ("__pdf_note__", "not_contains", "系统重绘")],
    },
    "high_dirty": {
        "desc": "高清脏图样张：主控重绘（commanderRedrawFigures>=1），PDF 脚注必须为『系统重绘（非原卷复刻）』",
        "checks": [("commanderRedrawFigures", ">=", 1), ("unverifiedSchematicFigures", "==", 0),
                   ("__pdf_note__", "contains", "系统重绘"),
                   ("__pdf_note__", "not_contains", "标准重绘")],
    },
    "18_real": {
        "desc": "真题实拍（894x284）：走主控重绘，PDF 脚注必须为『系统重绘（非原卷复刻）』，不得有未验证示意图",
        "checks": [("figureCount", ">=", 1), ("commanderRedrawFigures", ">=", 1),
                   ("unverifiedSchematicFigures", "==", 0),
                   ("__pdf_note__", "contains", "系统重绘"),
                   ("__pdf_note__", "not_contains", "标准重绘")],
    },
    "low_res": {
        "desc": "低清样张：标准重绘（standardRedrawFigures>=1），PDF 脚注必须为『标准重绘（非原卷复刻）』",
        "checks": [("standardRedrawFigures", ">=", 1), ("unverifiedSchematicFigures", "==", 0),
                   ("__pdf_note__", "contains", "标准重绘"),
                   ("__pdf_note__", "not_contains", "系统重绘")],
    },
}


def connect():
    last = None
    for user in ("root", "lighthouse", "ubuntu"):
        cli = paramiko.SSHClient()
        cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
        try:
            cli.connect(hostname=HOST, port=PORT, username=user, key_filename=KEY,
                        timeout=20, banner_timeout=20, auth_timeout=20,
                        look_for_keys=False, allow_agent=False)
            print(f"[ok] 登录成功：{user}@{HOST}")
            return cli
        except Exception as e:  # noqa: BLE001
            last = e
            try:
                cli.close()
            except Exception:  # noqa: BLE001
                pass
    raise SystemExit(f"[fail] SSH 登录失败：{last}")


def run(cli, cmd, timeout=900):
    print(f"\n$ {cmd}")
    print("-" * 66)
    _in, out, err = cli.exec_command(cmd, timeout=timeout)
    rc = out.channel.recv_exit_status()
    so = out.read().decode("utf-8", "replace")
    se = err.read().decode("utf-8", "replace")
    if so.strip():
        print(so.rstrip()[:6000])
    if se.strip():
        print("[stderr]", se.rstrip()[:1200])
    print(f"[exit={rc}]")
    return rc, so, se


def health(cli):
    rc1, so1, _ = run(cli, "sudo pm2 describe teacher-api | grep -E 'status|uptime' | head -3")
    rc2, so2, _ = run(cli, "curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/batch/health")
    ok = "online" in so1 and so2.strip().endswith("200")
    print(f"\n[health] pm2/HTTP = {'OK' if ok else 'FAIL'}")
    return ok


def deploy(cli):
    if not os.path.isfile(MANIFEST):
        raise SystemExit(f"[fail] 缺少部署清单：{MANIFEST}")
    files = [ln.strip() for ln in open(MANIFEST, encoding="utf-8") if ln.strip() and not ln.startswith("#")]
    stamp = time.strftime("%Y%m%d_%H%M")
    bk = f"{REMOTE_ROOT}/_bak_round3_{stamp}"
    print(f"[deploy] 共 {len(files)} 个文件；备份目录 {bk}")
    sftp = cli.open_sftp()
    try:
        run(cli, "rm -rf ~/a5_tmp && mkdir -p ~/a5_tmp")
        for rel in files:
            local = os.path.join(REPO_ROOT, rel.replace("/", os.sep))
            if not os.path.isfile(local):
                raise SystemExit(f"[fail] 本地缺失：{local}")
            remote_rel = rel[len("teacher-api/"):] if rel.startswith("teacher-api/") else rel
            remote_tmp = "a5_tmp/" + remote_rel
            d = posixpath.dirname(remote_tmp)
            if d:
                run(cli, f"mkdir -p ~/{d}")
            sftp.put(local, remote_tmp)
            target = f"{REMOTE_ROOT}/{remote_rel}"
            backup = f"{bk}/{remote_rel}"
            run(cli, (
                f"sudo mkdir -p {posixpath.dirname(backup)} && "
                f"sudo cp -p {target} {backup} 2>/dev/null || true; "
                f"sudo cp ~/{remote_tmp} {target} && "
                f"if sudo test -f {backup}; then sudo chown --reference={backup} {target} && sudo chmod --reference={backup} {target}; fi && echo '[installed] {rel}'"
            ))
    finally:
        sftp.close()
    def _remote(f):
        return f[len("teacher-api/"):] if f.startswith("teacher-api/") else f
    js = [f for f in files if f.endswith(".js")]
    if js:
        run(cli, " && ".join(f"node --check {REMOTE_ROOT}/{_remote(f)}" for f in js))
    py = [f for f in files if f.endswith(".py")]
    for f in py:
        run(cli, f"python3 -c \"import ast;ast.parse(open('{REMOTE_ROOT}/{_remote(f)}',encoding='utf-8').read());print('py OK')\"")
    run(cli, "sudo pm2 restart teacher-api --update-env >/dev/null && echo restarted")
    # pm2 重启后 Nest/Node 需要数秒才监听端口：轮询健康检查，避免误报部署失败
    ok = False
    for _ in range(10):
        time.sleep(3)
        ok = health(cli)
        if ok:
            break
    if not ok:
        print("[deploy] 健康检查 30s 仍未通过，请检查日志；可回滚备份目录")
    run(cli, "rm -rf ~/a5_tmp")
    return ok, bk


SERVER_CASE = r'''
import { readFileSync, writeFileSync } from "node:fs"
const { default: handler } = await import("/var/teacher-api/api/paper-tools/index.js")
const b64 = readFileSync("/tmp/a6_case.png").toString("base64")
function mockRes() { return { headers:{}, code:200, payload:null, bin:null,
  setHeader(k,v){this.headers[k]=v;return this}, status(c){this.code=c;return this},
  json(o){this.payload=o;return this}, send(b){this.bin=b;return this},
  get headersSent(){return !!this.payload||!!this.bin} } }
async function call(url, body) {
  const req = { method:"POST", originalUrl:url, url, headers:{}, identity:{id:"round3-acceptance"}, body }
  const res = mockRes(); await handler(req, res); return res
}
const t0 = Date.now()
const pr = await call("/api/paper-tools/parse", { images:[{base64:b64,name:"a6.png"}], figureMode:"auto" })
const parsed = pr.payload || {}
const out = { parseHttp: pr.code, success: !!parsed.success, message: parsed.message,
  stats: parsed.stats || {}, warnings: parsed.warnings || [],
  figures: (parsed.figures||[]).map(f=>({id:f.id,source:f.source,hasImg:!!f.dataUrl})), parseMs: Date.now()-t0 }
if (parsed.success && (parsed.figures||[]).length) {
  const structured = { title: parsed.title, markdown: parsed.markdown, figures: parsed.figures, warnings: parsed.warnings }
  const pdf = await call("/api/paper-tools/images-to-pdf", { structured, title: parsed.title, paperSize:"A4", pageNumbers:true, layout:{ paperSize:"A4", pageNumbers:true, answerSpace:38 } })
  out.pdfHttp = pdf.code; out.pdfBytes = pdf.bin?.length || 0
  if (pdf.bin?.length) writeFileSync("/tmp/a6_out.pdf", pdf.bin)
}
console.log("RESULT_JSON:" + JSON.stringify(out))
process.exit(0)
'''


def run_case(cli, name):
    img = os.path.join(FIXTURES, f"{name}.png")
    if not os.path.isfile(img):
        raise SystemExit(f"[fail] 缺少样张：{img}")
    os.makedirs(REPORTS, exist_ok=True)
    sftp = cli.open_sftp()
    try:
        sftp.put(img, "/tmp/a6_case.png")
        with sftp.open("/tmp/a6_case.mjs", "w") as f:
            f.write(SERVER_CASE)
    finally:
        sftp.close()
    rc, so, se = run(cli, "cd /var/teacher-api && node --env-file=.env --env-file=.env.local /tmp/a6_case.mjs", timeout=1200)
    result = None
    for line in so.splitlines():
        if line.startswith("RESULT_JSON:"):
            result = json.loads(line[len("RESULT_JSON:"):])
    if result is None:
        print("[fail] 未拿到 RESULT_JSON（stderr 见上）")
        return False, None
    (REPORTS and open(os.path.join(REPORTS, f"{name}_stats.json"), "w", encoding="utf-8").write(
        json.dumps({"case": name, "expect": EXPECT[name], "result": result}, ensure_ascii=False, indent=1)))
    print("\n[stats]", json.dumps(result["stats"], ensure_ascii=False))
    print("[warnings]", json.dumps(result["warnings"], ensure_ascii=False)[:1200])
    print("[figures]", json.dumps(result["figures"], ensure_ascii=False))

    # 下载 PDF + 渲染首屏截图
    pdf_text = ""
    try:
        sftp = cli.open_sftp()
        sftp.get("/tmp/a6_out.pdf", os.path.join(REPORTS, f"{name}.pdf"))
        sftp.close()
        render_pdf(os.path.join(REPORTS, f"{name}.pdf"), os.path.join(REPORTS, f"{name}_p1.png"))
        pdf_text = extract_pdf_text(os.path.join(REPORTS, f"{name}.pdf"))
        with open(os.path.join(REPORTS, f"{name}_pdf_text.txt"), "w", encoding="utf-8") as f:
            f.write(pdf_text)
        result["pdf_text"] = pdf_text
        print(f"[ok] PDF + 截图 + PDF文本已保存：{REPORTS}/{name}.pdf / {name}_p1.png / {name}_pdf_text.txt")
    except Exception as e:  # noqa: BLE001
        print("[warn] PDF 下载/渲染失败：", e)

    # 校验契约
    ok = True
    for field, op, want in EXPECT[name]["checks"]:
        if field == "__pdf_note__":
            blob = result.get("pdf_text") or ""
            got = want in blob
            good = got if op == "contains" else (not got)
            label = "包含" if op == "contains" else "不包含"
            print(f"  [{'PASS' if good else 'FAIL'}] PDF 文本{label}『{want}』 = {got}")
            ok = ok and good
            continue
        stats = result.get("stats") or {}
        if field not in stats:
            print(f"  [PENDING] stats.{field} 字段不存在（B 包尚未交付该统计）")
            ok = False
            continue
        got = stats[field]
        good = (got >= want) if op == ">=" else (got == want)
        print(f"  [{'PASS' if good else 'FAIL'}] {field} {op} {want}，实际 {got}")
        ok = ok and good
    print(f"[case {name}] {'PASS' if ok else 'FAIL'}")
    return ok, result


def extract_pdf_text(pdf_path):
    try:
        import fitz  # PyMuPDF
        doc = fitz.open(pdf_path)
        return "\n".join(page.get_text() for page in doc)
    except Exception as e:  # noqa: BLE001
        print("[warn] PyMuPDF 抽文本失败：", e)
        return ""


def render_pdf(pdf_path, png_path):
    try:
        import fitz  # PyMuPDF
        doc = fitz.open(pdf_path)
        pix = doc[0].get_pixmap(dpi=150)
        pix.save(png_path)
    except Exception as e:  # noqa: BLE001
        print("[warn] PyMuPDF 渲染失败（跳过截图）：", e)


def main():
    action = sys.argv[1] if len(sys.argv) > 1 else "help"
    cli = connect()
    try:
        if action == "health":
            sys.exit(0 if health(cli) else 1)
        elif action == "deploy":
            ok, bk = deploy(cli)
            print(f"[deploy] {'OK' if ok else 'FAIL'} 备份：{bk}")
            sys.exit(0 if ok else 1)
        elif action == "case":
            name = sys.argv[2]
            ok, _ = run_case(cli, name)
            sys.exit(0 if ok else 1)
        elif action == "all":
            results = {}
            for name in ("high_clean", "high_dirty", "low_res"):
                results[name] = run_case(cli, name)[0]
            print("\n===== 汇总 =====")
            for k, v in results.items():
                print(f"  {k}: {'PASS' if v else 'FAIL'}")
            sys.exit(0 if all(results.values()) else 1)
        else:
            print(__doc__)
            sys.exit(2)
    finally:
        cli.close()


if __name__ == "__main__":
    main()
