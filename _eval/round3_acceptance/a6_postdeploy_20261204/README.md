# A5 部署记录 + A6 部署后实测（2026-12-04 14:11，A-only 阶段部署）

## 部署内容（仅 A 包文件，未触碰 B 的 structuredPaper/模板/门禁）

| 文件 | md5（部署后与本地一致） |
|---|---|
| server/paperTools/tightVisual.js | b4e6b02b7d1df566f7700b89db94b707 |
| server/paperTools/tight_visual_cv.py | 47d808dac0450c07e4ce5e299bdfbdee |
| server/paperTools/figure_clean.py | 946b402d5f35682c715dab52c7582d24 |

- 备份：`/var/teacher-api/_bak_round3_20261204_1411/`（含原文件 + DEPLOY_VERSION 备份）
- `node --check` / `py ast` 通过；`pm2 restart teacher-api` 后健康检查 **HTTP 200**（启动瞬间 000 属正常，~10s 后恢复）
- `DEPLOY_VERSION.txt`：`deploy-version=20261204-tightvis-v8-recall`
- 回滚：把 `_bak_round3_20261204_1411/` 下同名文件覆盖回去 → `sudo pm2 restart teacher-api --update-env`

## A6 部署后实测（三样张仍 FAIL，但失败点已全部收敛到 B 包范围）

| 样张 | tightVisualFigures | commanderRedrawFigures | 阻塞点（新增证据） |
|---|---|---|---|
| high_clean | 0 | 0 | **噪声门禁误判**：干净印刷图仍报「孤立噪点 1435 个」→ 未进 1:1，直接强制重绘（B：figureNoiseGate 文本/图形笔画不分） |
| high_dirty | 0 | 0 | 引擎 B 已实际运行（新引擎生效），但裁切含红笔 11.2%、复刻缺线（judge 指出缺 A₁ 等字母）→ REJECT 留白（B：裁切/门禁） |
| low_res | — | 0 | 仍是 `standardRedrawFigures` 字段缺失 + PDF 无「标准重绘」（B1 未交付） |

三样张 `unverifiedSchematicFigures=0` 全部成立（fail-closed 保持）。

## 结论

A 包已在线上生效（引擎 v8 + 召回门禁 + 清洗修复），但 A6 三个用例的卡点全部落在 **B 包范围**（门禁/裁切/B1），
A-only 部署无法单独通过 A6；等待 B 包交付后二次部署即可重跑。