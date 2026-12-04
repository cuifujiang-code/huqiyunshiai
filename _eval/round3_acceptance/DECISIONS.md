# DECISIONS —— 唯一生产入口与关键决策（2026-12-04）

> 目的：避免多入口/多副本并存，后续只允许走本文列出的入口。

## 1. 生产入口（唯一）

| 能力 | 唯一入口 | 说明 |
|---|---|---|
| IR → DOCX | `POST /api/paper/render` | 代理 W 的 pandoc 渲染器（pm2 `report-docx` :8803）；已公开白名单；无本地路径依赖 |
| 逐题诊断 | `POST /api/paper/diagnose` | 需登录；手写过程 VLM OCR（支持 bbox 切答题区）+ 判定 JSON |
| 智能体看板 | `GET /api/paper-tools/agent-board` | 需登录；running/failed/recentMetrics |
| 组卷图资产 | `server/paperTools/questionFiguresStore.js::listApprovedFigures()` | **只取 approved**；pending/missing/rejected 不进组卷 |
| 统一图资产表 | `question_figures`（迁移 068） | 一题多图；status/confidence/source/bbox/spec/sha256 |

## 2. 图资产规则

- 规范资产目录：`_eval/round3_acceptance/ir/assets18/`（13 张唯一，0 重复）。
- 入库：IR `figures[]/assets[]` → `question_figures`（source=`docx_extract`，status=`approved`，confidence=0.95，spec 含 sha256）。
- 组卷端禁止直接读 IR/文件目录取图，必须经 `listApprovedFigures`。
- 去重脚本：`_scripts/dedupe_figure_assets.py`（仅规范目录；demo/证据目录不删）。

## 3. 迁移编号

- `064_question_figures.sql` 与 `064_agent_memory.sql` 冲突 → 图资产迁移已重编号为 **`068_question_figures.sql`**（生产 `question_figures` 表已存在，幂等）。
- 新迁移从 **069** 起编号；禁止复用已占用编号。

## 4. 重建轨/组卷线

- 组卷线已收口，不再改动；重建轨继续迭代。
- Q8 已补条件 `f(30)>f(10)` 并关闭待人工（VLM 10000→100000 误识，保留一次结果，无静默改）。
- PDF/docx 同源：重建卷 PDF 由同源 docx（W 作业卷模板样式）经 LibreOffice 转制。

## 5. CI

- `.github/workflows/ci.yml`：Python compileall + Node 入口语法检查（paper/render、paper/diagnose、diagnoseService、questionFiguresStore、agentBoard）。


## 6. 渲染器运维（P0-C）

- **健康检查**：`GET /api/paper/render/health`（无需登录）→ 返回 `{ok, upstream, pandoc, upstream_health, nodeUptimeSec}`；同时 report-docx 自身 `GET :8803/health`。
- **每日备份**：`/var/teacher-api/ops/render_docx_backup.sh`，cron `17 3 * * *`，产物 `/var/backups/teacher-api/render-docx/render-docx-YYYYMMDD.tar.gz`，保留 14 天（已试跑 59K）。
- **日志轮转**：pm2-logrotate 3.0.1，`max_size=10M`、`retain=14`、`compress=true`、`rotateInterval=0 0 * * *`。
- **pm2 restart 策略**：cron `*/10` 健康检查失败自动 `pm2 restart report-docx`；`30 4` 每日低峰静默重启；`pm2 save` 已固化。
- **crontab**：`/etc/cron.d/render-docx-ops`（备份/健康检查/每日重启）。
