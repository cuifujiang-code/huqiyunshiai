# A6 部署后预测（2026-12-04，用 A5 候选代码在本地预演）

方法：用 A6 基线跑出的 OCR bbox 复现引擎 B 的真实输入裁切 →
本机按 `structuredPaper.cropFigure` 同参数裁切 → 修复后的 `figure_clean`（standard/900）清洗 →
A 包 v8 引擎（三假设 + 顶点拟合 + CV 证据）跑 1:1。

| 样张 | 清洗 stat | 引擎 B 结果 | A6 预期 |
|---|---|---|---|
| high_clean | inkLayer=full，scale 1.485，ink 0.0385 | **PASS**：F1 0.8923 / SSIM 0.8865 / chamfer 0.684px / judge PASS(100) | 部署后 `tightVisualFigures>=1` **可达成** |
| high_dirty | inkLayer=full，红笔 13.4%，ink 0.0372 | REJECT：F1 0.7335 / SSIM 0.8431 / chamfer 2.015px（贴线未过） | 仍需 **B2 折梯形模板**（A6 要求 commanderRedrawFigures>=1） |
| low_res | —（254×156px，低于 260 门槛） | 不进入 1:1 | 仍需 **B1 低清标准重绘通道 + 脚注** |

结论：
1. A5 部署 A 包（含 figure_clean 空心修复 + v8 引擎）后，**A6 high_clean 有望从 FAIL 转 PASS**；
2. high_dirty / low_res 的失败字段分别落在 B2 / B1，**只能等 B 包**；
3. 三样张 `unverifiedSchematicFigures=0` 均成立，fail-closed 未破坏。