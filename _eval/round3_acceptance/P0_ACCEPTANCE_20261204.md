# P0 验收记录（2026-12-04）

## P0-1 渲染器入库：IR → DOCX（`POST /api/paper/render`）

- 渲染器：**W 的 pandoc 渲染器** `teacher-api/server/office/report_docx_service.py`（生产 pm2 `report-docx`，`127.0.0.1:8803`，pandoc 3.1.3）。
- 入口：`teacher-api/api/paper/render.js` + `server/office/renderIrDocx.js`（IR→Markdown→HTTP→docx），已在 `server.js` 注册并加入公开白名单（无登录也能被服务器 curl 验收）。
- 验收（服务器本机 curl）：
  - 请求：`POST /api/paper/render`，body `{"ir":[2 题示例],"filename":"acceptance.docx"}`；
  - 结果：**HTTP 200，12,666 bytes，文件头 `PK`（有效 docx）**；
  - 产物：`_eval/round3_acceptance/paper_render_acceptance.docx`。
- 无本地路径依赖：内容全部通过 HTTP JSON 传递，渲染服务以二进制返回；不使用服务器本地源文件路径。

## P0-2 图资产统一：IR → `question_figures`（approved）+ 组卷门禁

- 迁移：`teacher-api/migrations/068_question_figures.sql`（原 064 重编号，避免与 064_agent_memory 冲突；生产表已存在）。
- 回填：从 18 题 IR 取 10 题图资产（2/3/5/6/7/10/11/12/13/16），写入 `question_figures`：
  - `status='approved'`、`source='docx_extract'`、`confidence=0.95`、`spec={"ir_asset_id","sha256"}`、`image_url`/宽高；
  - 文件上传到 `/var/teacher-api/storage/question_figures/`。
- 组卷门禁：`teacher-api/server/paperTools/questionFiguresStore.js` → `listApprovedFigures()` 只返回 `status='approved'`。
- 验收（生产 DB）：
  - 记录：**10 条 approved（10 个不同 question_id）**；
  - 文件一致性：**10/10 sha256 与 DB spec 一致**（`ACCEPTANCE.json`）。
- 清理重复：`_scripts/dedupe_figure_assets.py`（仅规范目录 `assets18`）→ 13 张唯一、0 重复；demo 证据目录重新生成保持一致。

## P0-3 诊断逐题接口（`POST /api/paper/diagnose`）

- 服务：`server/paperTools/diagnoseService.js`（手写过程 VLM OCR + 判定 JSON），入口 `api/paper/diagnose.js`（需登录）。
- 输入：`stem`、`standardAnswer`、`studentProcess` 或 `imageBase64`（可带 `bbox` 切答题区）。
- 输出：`correct / error_cause / basis / confidence / student_process_text / ocr_used`。
- 验收（生产 AI 实测）：
  - 正确样例：`correct=true, confidence=1, basis=“配方后顶点处最小值，实质一致”`；
  - 错误样例：`correct=false, error_cause=“误认为 x=0 取最小值，未掌握顶点最值性质”, confidence=1`；
  - 手写 OCR：real03 重手写答题区裁块 → VLM 识别 1063 字（含公式），`ocr_used=true`。
- 证据：`_eval/round3_acceptance/diagnose_test_result.json`、`diagnose_ocr_test_result.json`。

## P1

- **Q8 关闭**：已补条件 `f(30)>f(10)`；VLM 10000→100000 误识（保留一次结果），主脑确认关闭待人工；记录在 `DIFF_LOG.json` / `DIFF_LIST.md`。
- **清重复图资产**：`assets18` 13 张唯一、0 重复（`DEDUPE_FIGURE_ASSETS_20261204.json`）。
- **唯一生产入口**：见 `_eval/round3_acceptance/DECISIONS.md`。
- **迁移 064 重编号**：`064_question_figures.sql` → `068_question_figures.sql`。
- **CI**：`.github/workflows/ci.yml`（Python compileall + Node 入口 `--check`）。


## P0-A 诊断接口 v2（已实现并实测）

- 输出：`{correct, score, fullScore, firstFailStep, dimensions{knowledge,ability,process}, mainCause, secondaryCause, evidence[], confidence, undetermined}`。
- 枚举 v2：K1 概念/K2 公式/K3 定理条件；A1 运算/A2 推理/A3 空间/A4 数据/A5 建模；P1 审题/P2 策略/P3 表达/P4 检验。
- 规则：无学生作答证据 → `undetermined=true`（不调用 AI 猜判）；confidence 由 evidence 条数 + AI 明确度合成。
- 实测（`diagnose_v2_test_result.json`）：
  - 正确：`correct=true, score=12/12, firstFailStep=-1, mainCause=null, confidence=0.67`；
  - 错误：`correct=false, score=4/12, firstFailStep=2, dimensions {K1,A2}, mainCause=K1, secondaryCause=A2, confidence=0.67`；
  - 无证据：`undetermined=true, confidence=0.1, evidence=[未提供可识别证据]`。

## P0-B 图资产对账（常驻脚本）

- `_scripts/reconcile_question_figures.py`：IR 12 题 ↔ DB approved ↔ 文件；缺文件上传、缺记录 INSERT，自动复核。
- 本次补齐差的两题：**Q17（2 图，seq 1/2）、Q18（1 图）**；最终 **12/12 题 approved、13/13 文件 sha256 一致**（`question_figures_backfill/RECONCILE_REPORT.json`）。
- 常驻：已接入夜间批处理 step3（`nightly_rebuild_diagnose.py`）。

## P0-C 渲染器运维

- `/api/paper/render/health` 实测 `{"ok":true,"pandoc":"pandoc 3.1.3",...}`；
- 备份/日志轮转/重启策略见 `DECISIONS.md §6`，cron 与备份已落服务器并试跑。

## P1 CI

- `.github/workflows/ci.yml` 受 PAT scope 限制无法推送；可推送副本 `ci/ci.yml` 已入库，附带启用说明。
