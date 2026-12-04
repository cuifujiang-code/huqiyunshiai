# 重建轨 v2 · real01–04 整卷重建（4 页 A4）

> 输入：`_eval/round3_fixtures/real/real01.jpg ~ real04.jpg`（2027 届三校联考数学第 1–4 页，含重手写/批注）
> 输出：`rebuild_v2.pdf`（A4，4 页）+ 原图/重建逐页并排对比 + OCR 错误清单

## 1. 整卷结果

| 项 | 结果 |
|---|---|
| 页数 | **4 页 A4（595×842pt）** |
| 题号 | **1–19 全**（卷头到解答题完整） |
| 卷头 | **学校 / 科目 / 考试名 / 姓名 / 班级 / 学号**（+ 卷名「2027届高三第七次三校联考数学试题卷（2026.10）」） |
| 印刷图 | **2 张**：第 9 题（页首图1/图2 散点图，OCR 未标注、人工按原照片裁切补入，需校对）、第 10 题（正方体，OCR bbox 裁切 + figure_clean 清洗） |
| 手绘图 | **不转**：第 18 题原卷为手绘双曲线示意图 → 重建卷标「图缺失（原卷为手绘示意图，按规则不转，请核对原图）」 |
| 手写/批注 | 全部不进入重建卷（结构化重建，不依赖图像修复） |
| 公式 | KaTeX 渲染（OCR 结果原样保留，未静默改动） |

校验（`checks.json`）：`pages_4=True`、`numbers_1_19=True`、`header=True`、`title=True`、`figure_2=True`、`has_missing_figure_note=True`。

## 2. 证据文件

- 重建卷：`rebuild_v2.pdf`；逐页 PNG：`rebuild_p1..4.png`
- 逐页对比：`compare_p1.png`（原图 real01 vs 重建第1页）… `compare_p4.png`；总图 `compare_all.png`
- 合并源：`merged.md`（按页 OCR markdown 去重标题后合并）；图资产：`real02_q9_fig_clean.png`、`real02_q10_fig_clean.png`
- 校验：`checks.json`

## 3. 已知 OCR 错误清单（校对用，不静默改）

详见 `KNOWN_OCR_ERRORS.md`，摘要：

| 页 | 题号 | 错处 | 重建卷处理 |
|---|---|---|---|
| real01 | 9 | 题干“e_i,u_i 分布如下图所示”，OCR **未识别/未定位该图** | 人工按 real02 页顶实际散点图裁切补入（已登记为人工补图，需校对） |
| real01 | 9 | 选项/统计数值（如 49.7）属 OCR 数值类风险 | 原样保留，待校对 |
| real02 | 15 | 表 1（性别×喜欢盲拧列联表：男 22/8/30、女 8/12/20、合计 30/20/50）OCR **未成表** | 重建卷缺表 1（不补造），待校对 |
| real04 | 卷头 | 页眉标题 OCR 失败（输出“（试卷页眉印刷标题未完整显示）”） | 重建卷用正确卷名（已在清单注明，非静默修改） |
| real04 | 18 | 原卷为**手绘**双曲线示意图（OCR 标 handwritten） | 按规则不转，标“图缺失（手绘）” |
| real03 | 16、17 | 抽查题干/公式与照片一致 | 保持原样 |

## 4. 已知局限（下一版）

1. **分页与源照片页边界不一致**：重建按 A4 连续排版，内容会跨页（如第 8 题落在重建第 2 页）；若要求「重建第 N 页 == 源第 N 页」需要渲染器支持硬分页标记。
2. 第 9/10 题图为原照片裁切/清洗，可能残留少量笔迹/阴影（已注明来源）；第 9 题图属人工补入，需校对。
3. OCR 结果（尤其公式、表格）仍需人工校对；本版不静默修改任何 OCR 错处。
4. 手绘图一律不转（第 18 题）；如该图必须保留，需人工重绘/确认（下一阶段）。

## 5. 复现

```powershell
# 1) 合并/裁图/错误清单（读取 real_20261204 的 four-page parse 结果）
python -X utf8 C:\Users\Administrator\AppData\Local\Temp\rebuild_v2_prep2.py
# 2) 本地渲染 A4 PDF（复用 paper-tools /images-to-pdf，五号字）
cd teacher-api
node --env-file=../.env --env-file=../.env.local ..\_scripts\rebuild_v2_pdf_local.mjs
# 3) 逐页对比与校验
python -X utf8 C:\Users\Administrator\AppData\Local\Temp\rebuild_v2_compare.py
```
