# 图还原 P0（卡1）· 印刷层分离 + 矢量描摹（2026-12-05 11:10 CST）

## 硬标准实现

1. **印刷层分离**：原图裁切 → 背景归一化/自适应二值化 → 只保留细/匀/黑主结构（长直线/主轮廓），去除彩色笔与深色手写；
2. **清洗不净 → 矢量描摹**：Q10/Q13 使用长直线/主结构重建矢量图（保持原几何，不做语义重构），不添加任何文字/注记；
3. **校验**：
   - Q10：`ssim=0.939`，`ink_residual=0`；
   - Q13：`ssim=0.961`，`ink_residual=0`；
   - 任一图 `ssim<0.9` 或 `ink_residual>0` → **脚本直接 raise，整卷不产出**（无留白、无带笔迹入卷）；
4. Q14/Q20 学生手绘：按规则继续留白（不转）。

## 验收产物

- `new_paper_rebuild.pdf`（4 页，20 题 1–20，填充率 91.2/90.2/93.5/72.8%）
- `new_paper_acceptance_v24.json`
  - `figures[].fallback`：`clean` / `vector_traced` / `student_drawing_blank`
  - `figures[].ssim`、`figures[].ink_residual`
  - `checks.all_ssim_ge_0_9`、`checks.all_figures_zero_ink_residual`、`checks.student_drawings_zero_included`
- 三栏对照：`figure_compare_*.png`（原图 / 清洗·矢量化 / 内嵌 PDF）
- 逐页截图：`new_paper_p1..p4.png`

## 夜间门禁

`nightly_new_paper_check.py` 升级 v2.4：
- 允许 `clean | vector_traced | student_drawing_blank`；
- `vector_traced` 必须 `ssim≥0.9` 且 `ink_residual=0`；
- 学生手绘 0 入卷；20题/1–20/4–5页/非末页填充≥70%。
实测门禁通过：`ssim {p2_f1:0.939, p3_f1:0.961}, ink_residual {0,0}`。
