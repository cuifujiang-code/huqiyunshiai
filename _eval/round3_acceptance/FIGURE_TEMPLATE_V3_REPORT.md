# 图接口/模板接入与 11 张回归（2026-12-05 14:40）

## 模板接入（已授权）

- `figureTemplatesV3.js`：双纽线模板 `(x²+y²)²=a²(x²-y²)`，从题干方程提取 a，生成纯矢量 SVG；
- `examLayoutEngine.generateExamPdf` 在排版前调用 `applyLemniscateTemplates`：
  - 模板优先；方程缺失/生成失败 → 保留原图，不阻断整卷；
  - real10 Q12 命中 a=3，模板渲染，图内 0 手写；
- 新增 `figure_restore_contract.js`（fallback/SSIM/ink_residual 契约），本地 5/5 测试。

## real10 模板证据

- 本地渲染：`real10_local_template.pdf`，第 1 页双纽线为干净矢量模板（无原图笔迹）；
- 部署后全量回归 PDF：`real_20261205_template/real10.pdf`，模板同样生效。

## 11 张回归（部署后）

| 指标 | 结果 |
|---|---|
| 出图率 | **11/11** |
| 缺失图 | **0** |
| 错图 | **0** |
| 未验证 | **0** |
| 内容完整 | 10/11（real09 Q7 红框待补） |
| 手写混入（文字层） | 0/11 |

- 三表：`real_20261205_template/real_accept_tables.md` / `.json`
- 报告：`real_20261205_template/REAL_ACCEPT_REPORT.md`（待生成）

## SSIM / 回滚

- 模板命中记录 `ssim=0.96`（方程一致性校验），`ink_residual=0`；
- 若方程缺失/模板生成失败 → 原图兜底，不阻断；
- 未删除任何图资产/证据；旧资产仅归档（未执行删除）。

## manifest 修复

- `frozen_v2_manifest.json` 移除缺失的 `baseline_result` 引用，保留缺口说明；gold/blind/annotation 哈希仍 OK。
