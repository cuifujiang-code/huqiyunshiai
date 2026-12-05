# 图还原 v2.5 · 保留印刷标注 + 虚线（2026-12-05 11:20 CST）

## 修正

- Q10/Q13 矢量图补回印刷标注（按原图定位以文本渲染，不参与去手写）：
  - Q10：A/B/C/D/A1/B1/C1/D1/E/F（10 个）
  - Q13：A/B/C/D/M/N/A'（7 个）
- 虚线保留：Q10 隐边 3 条虚线（C1-C、C-D、C-B），Q13 0 条；不把虚线改成实线。
- 只去手写笔画，不去印刷标注。

## 验收

| 项 | 结果 |
|---|---|
| 20 题、1–20 | ✅ |
| 页数 | 4 页 ✅ |
| 非末页填充 | 91.2 / 90.2 / 93.5 / 72.8% ✅ |
| Q10 SSIM / ink_residual | 0.933 / 0 ✅ |
| Q13 SSIM / ink_residual | 0.960 / 0 ✅ |
| Q10 标注齐全 | 10/10 ✅ |
| Q13 标注齐全 | 7/7 ✅ |
| 虚线数一致 | Q10=3、Q13=0 ✅ |
| 学生手绘 0 入卷 | ✅ |

未达标整卷阻断：脚本在 `ssim<0.9` / `ink_residual>0` / 标注缺失 / 虚线数不一致时直接 raise，不出 PDF。

## 产物

- `new_paper_rebuild.pdf`
- `new_paper_acceptance_v25.json`（含 labels/dash_count/ssim/ink_residual/checks）
- `figure_compare_*.png`（原图 / 还原（矢量+标注） / 内嵌 PDF）
- `new_paper_p1..p4.png`

夜间门禁升级 v2.5，已实测通过。
