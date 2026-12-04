# 组卷 IR 定稿 + A 侧交付（2026-12-04）

## 1. IR 定稿（A1，23:00 前）

- **schema 文档**：`_eval/round3_acceptance/ir/IR_SCHEMA_V1.md`
- **JSON Schema（可程序校验）**：`questions_ir.schema.json`
- **一题样例**：`question_sample.json`（题干/选项/答案/分析/详解/图/资产/来源全字段）
- **全量迁移**：`questions_ir.json`（现有 `questions.json` 10 题 → IR v1），迁移报告 `IR_MIGRATION_REPORT.md`
- 关键字段：
  - `figures[]`：`role = stem|option|analysis`（严格枚举）、`src/mime/origin/verified`（本阶段只允许 original/crop）
  - `assets[]`：`id/kind/url/path/sha256`（落盘后补指纹）
  - `source`：`file/page/question_no/paper_id/source_type`（照片/PDF/数据集）
  - `meta`：`has_figure/force_missing_figure/migrated_from/ir_version`
- 迁移脚本：`_scripts/ir_migrate.py`（后续题库/卷别数据统一走它）

## 2. 组卷流程（A2，原型已跑通）

- 脚本：`_scripts/build_paper_ir.py`（读 IR → 按 `no` 排序 → 解析版/学生版 docx）
- 产物：`ir/docx/`
  - `解析版_全量.docx` / `学生版_全量.docx`（10 题）；`解析版_全量.pdf`（渲染自查）
  - 解析版每题带 **【答案】【分析】【详解】**；学生版**无答案**、卷末「题号 / 答案」两行表
- 标准落实（与 W 的 docx 渲染标准对齐的前置项）：
  - ✅ A4；页边距 上下 20mm / 左右 17mm；标题 15pt 居中；信息栏 10.5pt
  - ✅ 题号「n．」全角；选项短 4 列 / 长 2×2（当前样例含公式，2×2）
  - ✅ 缺图显示占位「【图缺失占位：fig_id】」（不空白）
  - ✅ 页脚字段「试卷第 PAGE 页（共 NUMPAGES 页）」（Word 中可更新）
  - ⏳ 公式 OMML、图片内嵌下载、最终版式微调由 **W 的 docx 渲染器**完成（本脚本为流程原型）
- 自查：docx 结构检查通过（A4、边距、页脚 field、解析版 10 个【答案】、学生版 0 个、答题表 2 行）。

## 3. 网页题目卡片（A3，原型）

- 生成脚本：`_scripts/make_ir_card.py`（读 IR → 独立 HTML，同一份 IR 驱动网页）
- 预览：
  - `ir/question_card_preview.html` + `question_card_preview.png`（正常，图完整显示）
  - `ir/placeholder_demo/question_card_missing_preview.html` + `.png`（**图缺失占位**演示，非空白）
- 卡片包含：题干 / 选项（4 列或 2×2）/ 图 / 【答案】/【分析】/【详解】/ 来源（文件/页/题号）。
- 集成说明：当前为独立预览；接入现有 Web 题目列表只需把 IR 数据接进卡片组件（W/A 共同验收前再定路由）。

## 4. 清洁 PDF（A4，已交付第一版）

- 已提交 `5e1e805`：`_scripts/paper_clean_mode.py`（摆正/裁边 + 红蓝黑笔分离 + 印刷/图形保护 + A4 300dpi PDF + 对比图），11 张真机基线在 `_eval/round3_acceptance/paper_clean_20261204/REPORT.md`。

## 5. 待办 / 缺口（需你或 W 提供）

1. **「19 题」数据源未在仓库中找到**：现有 `questions.json` 仅 10 题（golden_dataset）。12/6 全量两版生成需要明确 19 题的来源（题库导出 / 某份作业卷 JSON / 试卷文件），拿到后我用 `ir_migrate.py` 一次迁移并生成两版。
2. **图资产落盘**：IR 里目前是远程 URL（`assets[].sha256=null`）；W 渲染器内嵌前需下载到本地并回填 `path/sha256`（可复用 clean/配图链路的下载器）。
3. **W 的 docx 渲染标准**（OMML、图内嵌、页脚域更新）以 W 交付为准，本脚本保证流程/字段对齐。

## 6. 证据索引

- `_eval/round3_acceptance/ir/`：schema、sample、全量 IR、docx、PDF、卡片 HTML/PNG、缺图占位 demo
- `_scripts/`：`ir_migrate.py`、`build_paper_ir.py`、`make_ir_card.py`
- 状态：本地已生成并校验；待提交（本轮 commit）。
