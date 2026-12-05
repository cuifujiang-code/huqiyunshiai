# 卡3 最小版 · 答题卡 + 双向细目表（2026-12-05 11:55 CST）

## 1) 答题卡（A4，一页）

- 组卷 PDF 增加独立答题卡页（`layout.answerSheet: true`）：
  - **客观题填涂区**：题号 + A/B/C/D 方框（Q1–14，单选+多选）；
  - **主观题作答区**：Q15–18 填空作答区、Q19–20 解答区；
  - 与试卷题号 **1–20 一一对应**；
  - A4、可打印，自动接在试卷后（`page-break-before`）。
- 产物：`new_paper_rebuild_answersheet.pdf`（5 页，答题卡为第 5 页）
- 截图：`answer_sheet_page.png`

## 2) 双向细目表（Excel 四列）

- 新增 `POST /api/paper-tools/spec-table`（IR/markdown → xlsx）：
  - 四列：**题号 / 知识点 / 难度 / 分值**；
  - 从 IR 题号与题干关键词自动生成，20 行；
  - 输出 `new_paper_spec_table.xlsx`。
- 产物：`new_paper_spec_table.xlsx`

## 3) 验收结果

| 项 | 结果 |
|---|---|
| 答题卡存在且独立一页 | ✅ |
| 客观题填涂区 | ✅ |
| 主观题作答区 | ✅ |
| 答题卡题号 1–20 | ✅ |
| Excel 四列 | ✅（题号/知识点/难度/分值） |
| Excel 20 行、题号 1–20、无空单元格 | ✅ |

机器验收：`new_paper/answer_sheet_spec_acceptance.json`。

## 4) 说明

- 最小版：排版/难度/知识点为规则推断，后续可接入人工校正；
- 答题卡默认接在试卷末尾，可通过 `answerSheet` 开关控制；
- 未改 v5-clean 诊断规则，未并行改动其他卡。
