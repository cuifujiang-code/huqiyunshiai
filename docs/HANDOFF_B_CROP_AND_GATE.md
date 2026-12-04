# 给 B 包（WorkBuddy）的证据与要求：裁切框 / 噪声门禁 / 清洗

> 统计时间：2026-12-04 14:00 前后；仓库 HEAD `9c3b0d7`（A 包已合并的单测与回归见 `docs/A6_ACCEPTANCE.md`、`_eval/run_tightvisual_eval.mjs`）

## 1. 真实拍图样张复刻「缺 3 条边」的根因：裁切框切掉了字母 C

- 样张：2200×1286 的「手机拍图」模拟卷（题干 + 翻折图 + 红笔 + 旋转/阴影）。
- 线上链路给出的裁切：`1136×994`（OCR bbox 换算），图底部顶点 C 在裁切边内，但**字母 C 标注被切在框外**。
- 放大证据：裁切图右下角只有两条棱线，**没有任何 C 字形**（`_tightvis/phone_bottom_right_zoom.png`）。
- 因此引擎 B 的 AI 绑定只能得到 `A1/A/B/D/E` 五个字母 → ED/EC/CD 三条边不可能被复刻 → 召回 0.645，正确触发 REJECT（留白）。
- 结论：**引擎 B 无法恢复被裁掉的标注**（它只拿到裁切图，没有原卷）。必须由裁切侧保证「图 + 所有字母标注」都被包含。

**要求 B（在 B 包内解决）**：
1. `structuredPaper.bboxToExtract` 的 padding 改为**标注感知**：至少 3% 图宽/图高（或按 OCR 文本行高），确保字母字形不被切；必要时把整题区域（含图注）一起裁，再由引擎 B 从更大裁切里自行收紧。
2. OCR 的 `[[FIG:...]]` 要求模型给出「包含标注的最小框」，并在 prompt 里明确"字母标注必须包含在框内"。

## 2. 干净样张仍被噪声门禁误判

- A6 `high_clean`（清晰印刷）线上仍报：`检测到手写/噪点（孤立噪点 1435 个），已强制矢量重绘`。
- 原因：裁切框内包含文字笔画/标点，被 `figureNoiseGate` 当成噪点。
- **要求 B**：门禁把「文字行笔画」与「图形笔画」区分（按连通域高度/长宽比/与文本行基线的关系），干净印刷图不得因文本被误判为脏图。

## 3. A 包已修复的清洗问题（B 不需要重复做）

- `figure_clean.choose_ink_mask`：浅墨层骨架比 >1.15（空心化）时禁止选 print-only —— 修复「粗印刷线被洗成空心」（线上 cv2-contrib 环境实测 `skeletonKeep=1.874`）。
- `figure_clean` 红笔去除自适应加强：彩色笔 ≥0.5% 时 5×5 膨胀 + inpaint 半径 4（真实拍图裁切 chamfer 4.4→0.70px）。
- 这两个文件已在 A5 部署清单：`server/paperTools/figure_clean.py`。

## 4. A6 预期（部署后）

| 样张 | 预期字段 | 依赖 |
|---|---|---|
| high_clean | `tightVisualFigures>=1` | A5 部署即可（本地预演 PASS：F1 0.892 / SSIM 0.887 / recall 0.849） |
| high_dirty | `commanderRedrawFigures>=1` | **B2 折梯形模板**（当前翻折图 `apexAt` 校验失败） |
| low_res | `standardRedrawFigures>=1` + PDF「标准重绘」 | **B1 低清标准重绘通道** |

## 5. 相关证据文件

| 文件 | 说明 |
|---|---|
| `_tightvis/phone_bottom_right_zoom.png` | 裁切右下角放大（无 C 标注） |
| `_tightvis/tightvis_phone_missing_edges.png` | 叠印：灰色原图 vs 红色复刻，缺 ED/EC/CD |
| `_poc/tight_visual/out/tightvis_real_phone_result.json` | 该样张引擎 B 完整输出（命中/拒绝原因） |
| `_eval/round3_acceptance/a6_baseline_20261204/` | A6 部署前基线（三样张 stats/PDF/截图） |
| `_eval/round3_acceptance/a6_prediction/` | A6 部署后预测（A5 候选代码本地预演） |
