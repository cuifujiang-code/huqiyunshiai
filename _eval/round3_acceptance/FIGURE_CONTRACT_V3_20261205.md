# 图接口契约 + 双纽线/圆锥曲线模板（4h 任务，本地完成 · 2026-12-05）

## 1) 图还原接口契约

新增 `teacher-api/server/paperTools/figure_restore_contract.js`：

- `fallback` 枚举：`clean | original_with_marks | vector_traced | student_drawing_blank`
- 质量字段：`ssim`、`ink_residual`、`template`、`labels`、`dash_count`
- 强不变量：
  - `vector_traced` 必须 `ssim>=0.9` 且 `ink_residual===0`；
  - `student_drawing_blank` 不得带 `dataUrl` 入卷；
  - `summarizeFigureRestore()` 输出 `printedMissing` / `studentDrawingsInPaper` / `allSsimOk` / `allInkResidualZero` / `invalid`。

## 2) 双纽线 / 圆锥曲线模板

`conicTemplates.js` 新增 `lemniscateTemplate({a, center})`：

- 方程：`(x²+y²)² = a²(x²-y²)`
- 生成 `buildConicSpec({kind:'lemniscate', a})` 可交给现有 `renderTextbookFigure` 的 curves/axes 通道；
- 保留原 ellipse/hyperbola/parabola/scatter/function 模板。

样例 spec：`_eval/round3_acceptance/lemniscate_spec.json`

## 3) 本地验证

`teacher-api/testdata/figure_templates_v3.test.mjs`：**5/5 pass**
- 双纽线标准方程/曲线 spec；
- buildConicSpec 支持 lemniscate + 未知类型报错；
- 契约强不变量（vector_traced / student_drawing_blank）；
- 汇总指标。

## 4) 权限边界（未做）

- **未部署生产**（前端/后端）；
- **未修改 `examLayoutEngine.js`**；
- **未删除任何图资产/证据**；
- 全部为 teacher-api 图模块本地新增 + 单测 + 证据。

如需把双纽线模板接入线上渲染、或修改版式引擎，请授权。
