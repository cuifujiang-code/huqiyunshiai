# 图资产入库验收（PDF 来源）

- 管线：`_scripts/pdf_figure_assets.py`（PDF 按题裁图 → assets → IR figures[]/assets[]，含 sha256/宽高/mime）。
- 验收样本：`_eval/round3_acceptance/ir/pdf_figure_demo/解析版.pdf`（18 题 IR 渲染的 PDF 卷，10 页）。
- 期望有图题：12 题（2/3/5/6/7/10/11/12/13/16/17/18）；实际拿到真实图：**12/12 = 100%**；资产 13 张（Q17 两张）。
- 结论：**≥80% 验收通过（100%）**。
- 说明：该样本 PDF 由同一 IR 生成，采用 `--assign-order`（IR 图序/图数对应）；通用外部 PDF 使用题号 y 归属启发式（`pdf_figure_assets.py` 默认模式）。
- 产物：`report.json`、`assets/`、回填后的 `ir_test.json`。