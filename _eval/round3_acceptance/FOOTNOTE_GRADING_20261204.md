# 脚注分级（已批准的语义变更）· 2026-12-04

> 依据：用户 17:07 指令。文案逐字固定，PDF 用 PyMuPDF 抽文字验收；三级互斥。

## 1. 分级定义（最终文案）

| 级别 | 判定条件（`figure.source`） | 图的本质 | PDF 脚注（**逐字**） |
|---|---|---|---|
| **L0 原卷/1:1** | `original-crop` / `tight-visual` | 原卷像素（清洗后 1:1，过原图比对） | **无脚注** |
| **L1 标准重绘** | `standard-redraw` | 模板 + 几何断言（非原卷复刻） | `标准重绘（非原卷复刻），请核对` |
| **L2 系统重绘** | `redrawn-commander`（主控 QA 认证）/ 其它 figure 重绘 | AI 结构 + QA/Fixer（非原卷复刻） | `系统重绘（非原卷复刻），请核对` |

互斥保证：同一张图只可能命中一级；L0 无脚注，L1 只出「标准重绘」，L2 只出「系统重绘」。

## 2. 实现位置

- `teacher-api/server/paperTools/structuredPaper.js`：
  - 主控重绘返回对象新增 `footnote: '系统重绘（非原卷复刻），请核对'`；
  - 复用时按 source 恢复脚注：standard-redraw → 标准重绘；redrawn-commander/expert-redraw → 系统重绘；tight-visual/original-crop → `undefined`；
  - 低清判定改为仅「裁切宽 <260px」→ 18_real（图形区 ≥260px）回归主控重绘路径，PDF 出现「系统重绘」。
- `teacher-api/server/paperTools/examLayoutEngine.js`：`.fig-footnote`（8pt/#888/居中）不变，仅渲染 `fig.footnote`（已有）。
- 验收脚本 `_scripts/round3_acceptance.py`：`__pdf_note__` 改为 **PyMuPDF 抽 PDF 文本**判定（contains / not_contains），并把 `*_pdf_text.txt` 一并存档。

## 3. 验收结果（生产 `/parse` → PDF → PyMuPDF 抽文字）

| 样张 | 期望 | 实际 PDF 文本命中 | 判定 |
|---|---|---|---|
| high_clean（1:1） | 无任何分级文案 | 无「标准重绘」、无「系统重绘」 | ✅ |
| high_dirty（主控） | 系统重绘 | `系统重绘（非原卷复刻），请核对`；无「标准重绘」 | ✅ |
| low_res（低清标准） | 标准重绘 | `标准重绘（非原卷复刻），请核对`；无「系统重绘」 | ✅ |
| 18_real（894×284 实拍） | 系统重绘 | `系统重绘（非原卷复刻），请核对`；无「标准重绘」 | ✅ |

证据目录（新冻结目录，不覆盖旧样张）：`_eval/round3_acceptance/footnote_20261204/`
（每例：`*.pdf`、`*_p1.png`、`*_pdf_text.txt`、`*_stats.json`）。

## 4. 备注

- 工作区 `E:\华祺云师AI-b` 存在 WorkBuddy 留下的未跟踪交接稿 `docs/HANDOFF_FOOTNOTE_GRADING.md`（其 L2 文案为「AI 重绘（已通过质检）」）。**本次不采纳**该文案：以用户批准的「系统重绘（非原卷复刻）」为准；该未跟踪文件未合并、未提交。
- 证据冻结：`fold_trapezoid_sweep.md/json` 已恢复为冻结版本；B2 测试默认把 sweep 产物写到系统临时目录，只有显式 `ROUND3_SWEEP_DIR=仓库路径` 才更新仓库证据。
