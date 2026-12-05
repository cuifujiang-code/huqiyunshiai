# 图线收尾（2026-12-05 15:00）

## 1) 归档（只归档不删除）

- 归档目录：`E:\华祺云师AI\_eval\round3_acceptance\archive_20261205`
- 已归档旧证据：
  - `real_20261204`（47 files / 7.3MB）
  - `real_20261204_wrun_1740`（47 / 7.4MB）
  - `real_20261205`（44 / 5.4MB）
  - `real_20261205_fix`（8 / 1.2MB）
  - `real_20261205_fixall`（47 / 6.1MB）
  - `real_20261205_real10fix`（18 / 3MB）
  - `real_20261204_plane_curve`（24 files）
- 保留最新：`real_20261205_template`
- 未删除任何证据；归档 manifest：`archive_20261205/ARCHIVE_MANIFEST.json`

## 2) 模板校验改为三项硬校验（不再要求像素 SSIM）

`figure_restore_contract.js`：
- `template` fallback 新增；
- 必须满足：
  1. `equation_consistent=true`（题干提取参数与实际渲染一致）
  2. `labels_ok=true`（字母/坐标轴标注齐全）
  3. `dash_ok=true`（虚线数量一致）
  4. `ink_residual=0`
- 像素 `ssim>=0.9` 仅保留给 `vector_traced`。

`figureTemplatesV3.applyLemniscateTemplates`：
- real10 双纽线命中时设置 `fallback=template`、`equation_consistent/labels_ok/dash_ok/ink_residual`；
- 模板失败 → 原图兜底，不阻断。

单测：`figure_templates_v3.test.mjs` **6/6 pass**。

## 3) 逐图 ink_residual 审计（real01–11）

审计脚本：`_scripts/audit_ink_residual.py`，从每张 PDF 抽内嵌图，逐图跑 `figure_clean strong`，按 `colored_pen_ratio>0.002` 记残差。

- 图总数：**11**
- 有笔迹残差的图：**0**
- 明细：`INK_AUDIT_20261205.json`（每图 page/size/inkLayer/ink_residual）

> 说明：该指标是“彩色笔迹残差”硬指标；黑色铅笔/印刷细线需人工复核，后续可接 vision 门禁。

## 4) 单图耗时基线（不设门禁）

- 指标：`parseMs`（单图解析；PDF 生成未单独计时）
- n=11
- **P50 = 25,209 ms**
- **P95 = 46,045.5 ms**
- 明细：`TIMING_BASELINE_20261205.json`

结论：距离“单图 ≤3s”很远；缓存/异步/模板化后续再做，本轮只记录基线。

## 5) 约束

- 未删除任何图资产/证据；旧证据全部在 archive_20261205。
- 模板路径 SSIM 已移除；vector_traced 仍保留 SSIM≥0.9。
