# 重建图 v2.1 最终验收 · 2026-12-05 10:22 CST

## 硬规则验收

| 图 | 处理 | figure_ink_residual |
|---|---|---|
| Q1 A/B/C/D | tight bbox → strong 清洗 → 连通域去笔迹，四图完整 | 0 |
| Q10 | 洗后仍有注记残留 → **留白 + 原图含手写，未能清洗，请核对** | 0 |
| Q13 | 原图含手写/无法只保留印刷细线 → **留白 + 原图含手写，未能清洗，请核对** | 0 |
| Q14 | 学生手绘 → **留白 + 原卷无印刷图（学生手绘，按规则不转）** | 0 |
| Q20 | 学生手绘 → **留白 + 原卷无印刷图（学生手绘，按规则不转）** | 0 |

- **20 题、1–20 连续**；**4 页（≤5）**；
- 全部图 `source=original-crop` 或 `figure-missing-*`（无任何重绘/GGB/commander）；
- `acceptance_v21.json` 新增 `figure_ink_residual`，8 图全部 **0**，`all_figure_ink_residual_zero=true`；
- 逐图三栏对照：`figure_compare_<id>.png`（原图 / 清洗后 / 内嵌 PDF）；
- 逐页截图：`new_paper_p1..p4.png`。

## 夜间新测试集接入

- `_scripts/nightly_rebuild_diagnose.py` 增加第 4 步 `new_paper_v21`（新测试集回归门禁）；
- 每步失败**自动重试一次**，attempts 记录进 `nightly/YYYYMMDD/run.json`；
- 新门禁 `_scripts/nightly_new_paper_check.py` 校验：20 题、1–20、≤5 页、`figure_ink_residual` 全 0、Q1 四图；
- 立即实测门禁：`{"ok": true, "pages": 4, "questions": 20, "figures": 8, "q1_option_figures": 4, "all_residual_zero": true}`。

## agent-board 指标

- 新增 `server/agent/pipelineMetrics.js`：rebuild/diagnose 运行记录、成功率、平均耗时、失败原因、连续失败 ≥3 自动 `suspended`；
- `/api/paper/render`：成功后自检（页数/题数/图数/requireComplete）写入指标；422/500 记失败原因；
- `/api/paper/diagnose`：记录正确性/主因/strength/undetermined 自检；
- `/api/paper-tools/agent-board` 返回新增 `pipelines` 字段；
- 实测 rebuild：`successRate=100`、`avgDurationSec=2.8`、`selfCheck={pages:4,questions:20,figures:4}`、`suspended=false`；diagnose 指标随调用自动累计。

## 部署

- 后端：`pipelineMetrics.js` / `agentBoard.js` / `api/paper/render.js` / `api/paper/diagnose.js` / `structuredPaper.js` / `examLayoutEngine.js` 已部署重启；
- 前端无改动，bundle `assets/index-Dz5Z9fyP.js`；
- WorkBuddy 开闸：`A_RULES_DEPLOYED.flag` 已更新（含 metrics/nightly 状态）。

## 清理

- 验收临时账号 `19900000004/19900000005` 已删除，session/token 失效。
