#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
M2 入口审计 · 生产只读探测（不写任何文件、不改服务、不触发业务）
仅执行：pm2 describe/jlist（只读）、ss、free、ls、/proc environ(仅键名)、curl GET。
所有密钥值一律不打印，只输出 SET/EMPTY/ABSENT；密钥所在行原始输出不落盘。
"""
import json
import re
import sys
import paramiko

HOST = "106.54.29.9"
KEY = r"D:\360安全浏览器下载\huaqiyunshiai.pem"

CMDS = [
    ("host_time", "date -u +%FT%TZ; date +%FT%T%z"),
    ("pm2_describe", "sudo -n pm2 describe teacher-api 2>/dev/null | grep -E 'status|uptime|restarts|script path|exec cwd|created at'"),
    ("pm2_json", "sudo -n pm2 jlist 2>/dev/null"),
    ("port", "sudo -n ss -ltnp 2>/dev/null | grep -e 3001"),
    ("mem", "free -m | sed -n '1,3p'"),
    ("load", "uptime"),
    ("proc_env_keys", "sudo -n cat /proc/$(sudo -n cat /root/.pm2/pids/teacher-api-0.pid)/environ | tr '\\0' '\\n' | sed 's/=.*/=<set>/' | grep -E 'NODE_ENV|DB_BACKEND|SECRET|TOKEN|_KEY' | sort"),
    ("proc_environ_meta", "sudo -n wc -c /proc/$(sudo -n cat /root/.pm2/pids/teacher-api-0.pid)/environ 2>&1; sudo -n cat /proc/$(sudo -n cat /root/.pm2/pids/teacher-api-0.pid)/environ 2>&1 | tr '\\0' '\\n' | wc -l"),
    ("pm2_env_node", "sudo -n pm2 env 0 2>/dev/null | grep -E '^NODE_ENV=|^DB_BACKEND=|^AGENT_WORKER_INLINE=' | sed 's/=.*/=<set>/'"),
    ("artifacts_agent_tail", "sudo -n ls -la --time-style=long-iso /var/teacher-api/artifacts/agent 2>/dev/null | tail -6"),
    ("artifacts_root", "sudo -n du -sh /var/teacher-api/artifacts 2>/dev/null; sudo -n ls -la /var/teacher-api/artifacts 2>/dev/null"),
    ("env_presence", "sudo -n grep -hE '^(BATCH_WORKER_SECRET|DECOMPOSE_PROCESS_SECRET|CRON_SECRET|AUTH_TOKEN_SECRET|DOUBAO_API_KEY|DOUBAO_VISION_MODEL|DEEPSEEK_API_KEY|RESOURCE_ADMIN_TOKEN|COMMANDER_MAX_CONCURRENCY|COMMANDER_BUDGET_MS|PAPER_MAX_REDRAW|ENABLE_TIGHT_VISUAL|ENABLE_GGB_REPRO_FALLBACK|NODE_ENV|DB_BACKEND|AGENT_WORKER_INLINE|AGENT_ARTIFACT_DIR)=' /var/teacher-api/.env.local /var/teacher-api/.env 2>/dev/null | sed 's/=.*/=<set>/'"),
    ("curl_api", "curl -s -o /dev/null -w 'GET /api -> %{http_code}\\n' --max-time 8 http://127.0.0.1:3001/api"),
    ("curl_paper_sizes", "curl -s -o /dev/null -w 'GET /api/paper-tools/paper-sizes(no auth) -> %{http_code}\\n' --max-time 8 http://127.0.0.1:3001/api/paper-tools/paper-sizes"),
    ("curl_parse_get", "curl -s -o /dev/null -w 'GET /api/paper-tools/parse(no auth) -> %{http_code}\\n' --max-time 8 http://127.0.0.1:3001/api/paper-tools/parse"),
    ("curl_agent_tools", "curl -s -o /dev/null -w 'GET /api/agent/tools(no auth) -> %{http_code}\\n' --max-time 8 http://127.0.0.1:3001/api/agent/tools"),
    ("curl_agent_tasks", "curl -s -o /dev/null -w 'GET /api/agent/tasks(no auth) -> %{http_code}\\n' --max-time 8 http://127.0.0.1:3001/api/agent/tasks"),
    ("curl_batch_health", "curl -s -o /dev/null -w 'GET /api/batch/health(public) -> %{http_code}\\n' --max-time 15 http://127.0.0.1:3001/api/batch/health"),
    ("curl_batch_worker_get", "curl -s -w '\\nGET /api/batch/worker -> %{http_code}\\n' --max-time 8 http://127.0.0.1:3001/api/batch/worker | head -c 300"),
    ("curl_ai_orchestrate_get", "curl -s -w '\\nGET /api/ai/orchestrate -> %{http_code}\\n' --max-time 8 http://127.0.0.1:3001/api/ai/orchestrate | head -c 300"),
    ("curl_decompose_process_get", "curl -s -w '\\nGET /api/decompose-process -> %{http_code}\\n' --max-time 8 http://127.0.0.1:3001/api/decompose-process | head -c 300"),
    ("curl_debug_tasks_get", "curl -s -w '\\nGET /api/debug-tasks(no secret) -> %{http_code}\\n' --max-time 10 http://127.0.0.1:3001/api/debug-tasks | head -c 300"),
    ("curl_batch_results_get", "curl -s -w '\\nGET /api/batch/results(no auth) -> %{http_code}\\n' --max-time 8 'http://127.0.0.1:3001/api/batch/results?taskId=x' | head -c 300"),
    ("pm2_after", "sudo -n pm2 describe teacher-api 2>/dev/null | grep -E 'status|uptime|restarts'"),
]

SECRET_KEYS = [
    "BATCH_WORKER_SECRET", "DECOMPOSE_PROCESS_SECRET", "CRON_SECRET",
    "AUTH_TOKEN_SECRET", "DOUBAO_API_KEY", "DOUBAO_VISION_MODEL",
    "DEEPSEEK_API_KEY", "RESOURCE_ADMIN_TOKEN",
]
PLAIN_KEYS = [
    "COMMANDER_MAX_CONCURRENCY", "COMMANDER_BUDGET_MS", "PAPER_MAX_REDRAW",
    "ENABLE_TIGHT_VISUAL", "ENABLE_GGB_REPRO_FALLBACK", "NODE_ENV", "DB_BACKEND",
    "AGENT_WORKER_INLINE", "AGENT_ARTIFACT_DIR",
]

# 任何形如 KEY=VALUE 的内容在落盘前统一脱敏
REDACT_RE = re.compile(r"^([A-Z0-9_]{4,})=(.*)$")


def redact(text: str) -> str:
    out = []
    for line in text.splitlines():
        m = REDACT_RE.match(line.strip())
        if m and ("KEY" in m.group(1) or "SECRET" in m.group(1) or "TOKEN" in m.group(1)):
            out.append(f"{m.group(1)}=<REDACTED>")
        else:
            out.append(line)
    return "\n".join(out)


def main():
    cli = paramiko.SSHClient()
    cli.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    cli.connect(hostname=HOST, port=22, username="ubuntu", key_filename=KEY,
                timeout=20, banner_timeout=20, auth_timeout=20,
                look_for_keys=False, allow_agent=False)
    out = []
    for name, cmd in CMDS:
        try:
            _in, stdout, stderr = cli.exec_command(cmd, timeout=60)
            rc = stdout.channel.recv_exit_status()
            so = stdout.read().decode("utf-8", "replace")
            se = stderr.read().decode("utf-8", "replace")
        except Exception as e:  # noqa: BLE001
            so, se, rc = "", f"EXC {type(e).__name__}: {e}", -1
        # env 相关命令只保留脱敏后的内容
        body = redact(so)
        if name == "pm2_json":
            body = "(jlist raw omitted from evidence; brief below)"
        out.append(f"\n===== [{name}] rc={rc} =====\n$ {redact(cmd)}\n{body}{('--- stderr ---' + redact(se)) if se.strip() else ''}")

        if name == "pm2_json":
            try:
                arr = json.loads(so)
                brief = []
                for p in arr:
                    env = p.get("pm2_env", {})
                    monit = p.get("monit", {})
                    brief.append({
                        "name": p.get("name"), "pid": p.get("pid"),
                        "status": env.get("status"), "restarts": env.get("restart_time"),
                        "memory_mb": round((monit.get("memory") or 0) / 1024 / 1024, 1),
                        "cpu": monit.get("cpu"), "cwd": env.get("pm_cwd"),
                        "node_version": env.get("node_version"),
                    })
                out.append("PM2_BRIEF=" + json.dumps(brief, ensure_ascii=False))
            except Exception as e:  # noqa: BLE001
                out.append(f"PM2_BRIEF_PARSE_FAIL {e}")

        if name in ("env_presence", "proc_env_keys"):
            found = {}
            for line in so.splitlines():
                mm = re.match(r"^(?:.*:)?([A-Z0-9_]+)=(.*)$", line.strip())
                if mm:
                    found[mm.group(1)] = "SET" if mm.group(2).strip() else "EMPTY"
            if name == "env_presence":
                report = {}
                for k in SECRET_KEYS:
                    report[k] = found.get(k, "ABSENT")
                for k in PLAIN_KEYS:
                    report[k] = found.get(k, "ABSENT")
                out.append("ENV_PRESENCE(.env/.env.local, 值一律不落盘)=" + json.dumps(report, ensure_ascii=False, indent=2))
            else:
                out.append("PROC_ENV_KEYS(进程实际环境, 仅键名)=" + json.dumps(sorted(found.keys()), ensure_ascii=False))
    cli.close()
    text = "\n".join(out)
    with open(r"E:\华祺云师AI\_eval\round3_acceptance\m2_audit\evidence\prod_probe_readonly.txt", "w", encoding="utf-8") as f:
        f.write(text)
    print(text)


if __name__ == "__main__":
    sys.exit(main())
