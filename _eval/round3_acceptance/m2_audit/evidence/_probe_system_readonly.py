#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
M2 审计 · 生产系统级只读采集（非 HTTP，不受探测白名单约束）
只读：date/pm2 describe/ss/free/artifacts ls/.env 键存在性（值一律脱敏）//proc environ 键名。
不写任何文件、不改服务、不触发业务。密钥只输出 SET/EMPTY/ABSENT。
"""
import json
import re
import sys
import paramiko

HOST = "106.54.29.9"
KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"

CMDS = [
    ("time", "date -u +%FT%TZ; date +%FT%T%z"),
    ("pm2", "sudo -n pm2 describe teacher-api 2>/dev/null | grep -E 'status|uptime|restarts|script path|exec cwd|created at|Heap Usage'"),
    ("port", "sudo -n ss -ltnp 2>/dev/null | grep -e 3001"),
    ("mem", "free -m | sed -n '1,3p'; nproc"),
    ("artifacts", "sudo -n du -sh /var/teacher-api/artifacts 2>/dev/null; sudo -n ls -la --time-style=long-iso /var/teacher-api/artifacts/agent 2>/dev/null | tail -4"),
    ("env", "sudo -n grep -hE '^(BATCH_WORKER_SECRET|DECOMPOSE_PROCESS_SECRET|CRON_SECRET|AUTH_TOKEN_SECRET|DOUBAO_API_KEY|DOUBAO_VISION_MODEL|DEEPSEEK_API_KEY|RESOURCE_ADMIN_TOKEN|COMMANDER_MAX_CONCURRENCY|COMMANDER_BUDGET_MS|PAPER_MAX_REDRAW|ENABLE_TIGHT_VISUAL|ENABLE_GGB_REPRO_FALLBACK|NODE_ENV|DB_BACKEND|AGENT_WORKER_INLINE|AGENT_ARTIFACT_DIR)=' /var/teacher-api/.env.local /var/teacher-api/.env 2>/dev/null | sed 's/=.*/=<set>/'"),
    ("procenv", "sudo -n cat /proc/$(sudo -n cat /root/.pm2/pids/teacher-api-0.pid)/environ 2>/dev/null | tr '\\0' '\\n' | sed 's/=.*/=<set>/' | grep -E 'NODE_ENV|DB_BACKEND|SECRET|TOKEN|_KEY' | sort"),
]

SECRET_KEYS = ["BATCH_WORKER_SECRET", "DECOMPOSE_PROCESS_SECRET", "CRON_SECRET", "AUTH_TOKEN_SECRET",
               "DOUBAO_API_KEY", "DOUBAO_VISION_MODEL", "DEEPSEEK_API_KEY", "RESOURCE_ADMIN_TOKEN"]
PLAIN_KEYS = ["COMMANDER_MAX_CONCURRENCY", "COMMANDER_BUDGET_MS", "PAPER_MAX_REDRAW", "ENABLE_TIGHT_VISUAL",
              "ENABLE_GGB_REPRO_FALLBACK", "NODE_ENV", "DB_BACKEND", "AGENT_WORKER_INLINE", "AGENT_ARTIFACT_DIR"]


def redact(line: str) -> str:
    m = re.match(r"^([A-Z0-9_]{4,})=(.*)$", line.strip())
    if m and ("KEY" in m.group(1) or "SECRET" in m.group(1) or "TOKEN" in m.group(1)):
        return f"{m.group(1)}=<REDACTED>"
    return line


def main():
    cli = paramiko.SSHClient()
    cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    cli.connect(hostname=HOST, port=22, username="ubuntu", key_filename=KEY,
                timeout=20, banner_timeout=20, auth_timeout=20,
                look_for_keys=False, allow_agent=False)
    out = ["# 生产系统级只读采集（非 HTTP 探测；密钥值不落盘）", ""]
    for name, cmd in CMDS:
        _in, stdout, stderr = cli.exec_command(cmd, timeout=60)
        rc = stdout.channel.recv_exit_status()
        so = stdout.read().decode("utf-8", "replace")
        se = stderr.read().decode("utf-8", "replace")
        out.append(f"\n===== [{name}] rc={rc} =====\n$ {redact(cmd)}")
        out.append("\n".join(redact(x) for x in so.splitlines()))
        if se.strip():
            out.append("--- stderr ---\n" + redact(se))
        if name == "env":
            found = {}
            for line in so.splitlines():
                m = re.match(r"^(?:.*:)?([A-Z0-9_]+)=(.*)$", line.strip())
                if m:
                    found[m.group(1)] = "SET" if m.group(2).strip() else "EMPTY"
            rep = {k: found.get(k, "ABSENT") for k in (SECRET_KEYS + PLAIN_KEYS)}
            out.append("ENV_PRESENCE=" + json.dumps(rep, ensure_ascii=False, indent=2))
        if name == "procenv":
            keys = []
            for line in so.splitlines():
                m = re.match(r"^([A-Z0-9_]{3,})$", line.strip())
                if m:
                    keys.append(m.group(1))
            out.append("PROC_ENV_KEYS=" + json.dumps(sorted(keys), ensure_ascii=False))
    cli.close()
    text = "\n".join(out)
    with open(r"E:\华祺云师AI\_eval\round3_acceptance\m2_audit\evidence\prod_system_readonly.txt", "w", encoding="utf-8") as f:
        f.write(text)
    print(text)


if __name__ == "__main__":
    sys.exit(main())
