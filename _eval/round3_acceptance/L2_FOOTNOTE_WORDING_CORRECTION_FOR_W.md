# L2 脚注文案纠正（给 W / 并发工作流）

> 依据：用户 17:07 批准的语义变更（主脑实现为准）。
> 结论：L2（`redrawn-commander` / 主控重绘等）脚注**逐字**为：

```
系统重绘（非原卷复刻），请核对
```

W 的交接单 `docs/HANDOFF_FOOTNOTE_GRADING.md` 中写的「AI 重绘（已通过质检），请核对」**作废**，
请 W 按本文件修正该交接单与相关测试期望（若已写测试，改为断言「系统重绘」）。

## 当前实现与验收（已上线）

- 实现：`teacher-api/server/paperTools/structuredPaper.js`（L2 → `系统重绘（非原卷复刻），请核对`；L1 → `标准重绘（非原卷复刻），请核对`；L0 → 无脚注）
- 验收（PyMuPDF 抽 PDF 文字，三级互斥，全部 PASS）：
  - `18_real` → 系统重绘；`high_dirty` → 系统重绘；
  - `low_res` → 标准重绘；
  - `high_clean`（1:1）→ 无任何分级文案。
- 证据：`_eval/round3_acceptance/footnote_20261204/`；说明：`_eval/round3_acceptance/FOOTNOTE_GRADING_20261204.md`。
