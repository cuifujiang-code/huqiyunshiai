# DEPLOY（部署与回滚手册）

> 基线 tag：`v20261204-r2-baseline` ｜ 维护：主脑（A 包）

## 1. 线上信息

| 项 | 值 |
|---|---|
| 服务器代码目录 | `/var/teacher-api`（**非 git 仓库**，以文件为准；版本以本地 tag + 备份目录追溯） |
| 进程名（PM2） | `teacher-api`（另有 `agent-worker` / `geometry-dsl` / `formula-latex` / `report-docx`） |
| 启动入口 | `/var/teacher-api/server.js`（`pm2 restart teacher-api --update-env`） |
| 健康检查 | `sudo pm2 describe teacher-api \| grep -E 'status\|uptime'`；`curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3001/api/batch/health`（期望 200） |
| 日志 | `/root/.pm2/logs/teacher-api-out.log`、`/root/.pm2/logs/teacher-api-error.log` |
| 上传/下载 | 本机 ←→ 服务器通过 `migrate/ssh_run.py`（私钥不落盘、不打印） |

## 2. 部署步骤（每个包必须按序执行）

```bash
# 0) 本地：确认工作区干净、commit 与 tag 已就绪
git status --porcelain        # 必须为空
git log --oneline -1

# 1) 备份（命名强制规则）
STAMP=$(date +%Y%m%d_%H%M%S)
BK=/var/teacher-api/_bak_round3_${STAMP}
sudo mkdir -p ${BK}/server/paperTools ${BK}/server/agent ${BK}/api/paper-tools

# 2) 上传到 /tmp 后逐个安装（备份 → sudo cp → chown/chmod 沿用备份）
#    参考脚本：WorkBuddy 的 deploy_backend_*.py；A 包用 migrate/ssh_run.py

# 3) 语法校验（先校验临时文件，再安装）
node --check <每个 js>
python3 -c "import ast;ast.parse(open('<py>',encoding='utf-8').read())"

# 4) 重启 + 健康检查
sudo pm2 restart teacher-api --update-env
sudo pm2 describe teacher-api | grep -E 'status|uptime'
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3001/api/batch/health   # 200
```

## 3. 回滚

```bash
BK=/var/teacher-api/_bak_round3_<yyyymmdd_hhmmss>     # 本次部署前的备份目录
sudo cp -p ${BK}/server/paperTools/*.js   /var/teacher-api/server/paperTools/
sudo cp -p ${BK}/server/agent/*.js        /var/teacher-api/server/agent/
sudo cp -p ${BK}/api/paper-tools/index.js /var/teacher-api/api/paper-tools/
node --check /var/teacher-api/server/paperTools/structuredPaper.js
sudo pm2 restart teacher-api --update-env
# 验证：健康检查 200 + 一次真实 parse 请求 stats 与部署前一致
```

## 4. 备份目录命名规范

- 通用：`_bak_<包名>_<yyyymmdd_hhmmss>`（如 `_bak_tightvisual_20261204_122413`）
- 本轮 A 包：`_bak_round3_<yyyymmdd_hhmm>`（按 A 包任务书要求）
- 备份必须覆盖：本次改动的所有线上文件 + 目录结构（便于整目录回滚）

## 5. 禁止事项

- 不带备份直接覆盖线上文件；
- 跳过 `node --check` / `ast.parse` 直接重启；
- 在 A0 基线未完成时执行 A5 部署；
- 把 `.env` / 密钥 / `*.tar.gz` 提交进 git（`.gitignore` 已封锁）。
