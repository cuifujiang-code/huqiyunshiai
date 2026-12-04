#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
M2 审计 · 新白名单约束下的生产 HTTP 探测（串行、≤10 请求）
允许：/api/batch/health、未鉴权应 401 的受保护 GET、OPTIONS、HEAD。
禁止：/parse、/batch、/agent 以及任何建任务/重绘/写库请求。
停止规则：出现「未鉴权 2xx」（白名单显式允许的 /api/batch/health 与 OPTIONS 预检除外）→ 立即停止并记 P0。
每请求仅 GET/HEAD/OPTIONS，无 body，无鉴权头。
"""
import json
import sys
import time
import paramiko

HOST = "106.54.29.9"
KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"
BASE = "http://127.0.0.1:3001"

# (标签, 方法, 路径, 期望状态说明, 是否受保护端点)
REQS = [
    ("R1", "OPTIONS", "/api/batch/health", "CORS 预检 204", False),
    ("R2", "HEAD", "/api/paper-tools/paper-sizes", "受保护 GET，期望 401", True),
    ("R3", "GET", "/api/paper-tools/paper-sizes", "受保护 GET，期望 401", True),
    ("R4", "GET", "/api/paper-tools/images-to-pdf", "受保护 GET，期望 401", True),
    ("R5", "HEAD", "/api/paper-tools/images-to-pdf", "受保护 HEAD，期望 401", True),
    ("R6", "GET", "/api/batch/health", "白名单公开健康检查，期望 200", False),
]
ALLOW_2XX_UNPROTECTED = {("OPTIONS", "/api/batch/health"), ("GET", "/api/batch/health")}


def main():
    cli = paramiko.SSHClient()
    cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    cli.connect(hostname=HOST, port=22, username="ubuntu", key_filename=KEY,
                timeout=20, banner_timeout=20, auth_timeout=20,
                look_for_keys=False, allow_agent=False)
    rows = []
    stopped = False
    for label, method, path, expect, protected in REQS:
        if len(rows) >= 10:
            stopped = True
            print("已达 10 请求上限，停止")
            break
        # curl 串行执行；-w 输出耗时；不跟随重定向；无 body
        if method == "HEAD":
            cmd = (f"curl -s -o /dev/null -I -w '%{{http_code}} %{{time_total}}' --max-time 8 '{BASE}{path}'")
        elif method == "OPTIONS":
            cmd = (f"curl -s -o /dev/null -X OPTIONS -w '%{{http_code}} %{{time_total}}' --max-time 8 '{BASE}{path}'")
        else:
            cmd = (f"curl -s -o /dev/null -w '%{{http_code}} %{{time_total}}' --max-time 8 '{BASE}{path}'")
        t0 = time.time()
        _in, stdout, stderr = cli.exec_command(cmd, timeout=20)
        rc = stdout.channel.recv_exit_status()
        out = stdout.read().decode("utf-8", "replace").strip()
        err = stderr.read().decode("utf-8", "replace").strip()
        elapsed_wall = round(time.time() - t0, 3)
        parts = out.split()
        code = parts[0] if parts else "?"
        curl_time = parts[1] if len(parts) > 1 else "?"
        row = {"label": label, "method": method, "path": path, "http_code": code,
               "curl_time_s": curl_time, "wall_s": elapsed_wall, "expected": expect,
               "protected": protected, "rc": rc, "stderr": err}
        rows.append(row)
        print(f"{label} | {method} {path} -> {code} (curl {curl_time}s, wall {elapsed_wall}s) | {expect}")
        # 停止规则：受保护端点出现 2xx（含 2xx/3xx 均异常，这里只看 2xx）→ 立即停 + P0
        try:
            code_i = int(code)
        except ValueError:
            code_i = 0
        if protected and 200 <= code_i < 300:
            stopped = True
            rows.append({"label": "STOP", "reason": f"未鉴权 2xx on protected endpoint: {method} {path} -> {code}"})
            print(f"!!! 未鉴权 2xx on protected endpoint，立即停止并标记 P0: {method} {path} -> {code}")
            break
        if (method, path) in ALLOW_2XX_UNPROTECTED and 200 <= code_i < 300:
            print(f"（白名单显式允许的 2xx：{method} {path} -> {code}，不计 P0）")
    cli.close()
    result = {"at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "host": HOST,
              "total_requests": len([r for r in rows if "method" in r]),
              "stopped_early": stopped, "requests": rows}
    text = json.dumps(result, ensure_ascii=False, indent=2)
    path = r"E:\华祺云师AI\_eval\round3_acceptance\m2_audit\evidence\probe_whitelist_execution_raw.json"
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    print("\n" + text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
