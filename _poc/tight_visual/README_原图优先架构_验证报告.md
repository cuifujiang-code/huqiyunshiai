# 原图优先图文管线 · PoC 验证报告

**日期**：2026-12-02
**战略转向**：放弃「2D → 3D 反求 → 再投回 2D」的卷面重绘（即使做到 0.83px，教辅出版仍不可接受）；
改为 **原图即真相**：无损清洗原卷图 → 在 2D 原图上叠加 CV 精确坐标辅助线 → GGB 3D 降为可交互增强附件。

---

## 总判定：三项任务全部通过，全自动、零人工坐标

| 任务 | 判据 | 实测 | 结论 |
|---|---|---|---|
| 1 原图无损清洗 | 尺寸不变、拓扑不变、顶点不漂移 | 299×280 完全一致；顶点质心漂移 max **0.503px**；墨迹 precision 0.9991 | ✅ |
| 2 2D 坐标叠加 | 辅助线端点精确落在 CV 顶点 | A1-C、新增 A1-E 均像素级对齐；底图零改动 | ✅ |
| 3 GGB 3D 附件 | 工程可加载、可旋转、六顶点齐全 | ZIP 格式加载 0.65s（filename）/13.1s（base64），16 对象全在 | ✅ |

---

## 任务一：原图无损清洗引擎

**脚本**：`task1_clean_original.py`
**流程**：灰度 → 自适应二值化（Gaussian, block=31, C=7）→ 连通域分析删除孤立小噪点（67 个域中删 2 个）→ 2×2 膨胀加深线条 → 白底黑线输出。

**关键修复**：初版把 `THRESH_BINARY_INV` 结果又反转一次，输出成「黑底白线」负片——已修正。二值化后 ink 掩码本身就是 255=墨迹，不应二次取反。

**几何不变性量化**（`out/task1_clean_metrics.json`）：
- 尺寸 299×280 → 299×280，`size_same=true`
- 墨迹重合率：precision **0.9991**（清洗后每一笔都在原图墨迹上），recall 0.751（被剔除的是抗锯齿灰边，非笔画）
- 六个 CV 顶点 9×9 邻域墨迹质心漂移：max **0.503px**，mean 0.406px
- 虚线 AC / A1C / EF 与字母 A/A1/B/B1/C/C1/E/F 全部保留

**档位对照**：`out/task1_clean_variants.png` 给出 C=5/7/9/11 四档，C=7 在「干净 + 加深但不糊」之间最佳。定稿输出 `out/task1_clean_final.png`，可直接进 Word/PDF。

> 判据选择说明：Hough 线段计数会受膨胀影响（356→390），不能当几何不变性判据；改用「顶点邻域质心漂移 + 墨迹重合率」才可靠。

---

## 任务二：2D 坐标叠加引擎（数形结合核心）

**脚本**：`task2_overlay.py`
**数据契约**：`out/task2_ai_parse_draw_requests.json` —— AI 解析只输出结构化作图需求（要连哪两个字母、什么线型、在哪建系、轴向朝谁），**不输出任何坐标**。

```json
{"auxiliary_lines":[{"from":"A1","to":"C","style":"dashed","color":[230,28,28]}],
 "coordinate_system":{"origin":"A","axis_x_toward":"B","axis_y_toward":"C","axis_z_toward":"A1","length":44}}
```

坐标全部来自上游 CV+AI 语义绑定的 `step4_cv_vertices.json` + `task2_ai_binding.json`；
E/F 由 AI 绑定的 note（“E 在 AC 上、F 在 A1B1 上”）按中点自动推导，无人工点选。

**产出**：
- `out/task2_aux_A1C.png` —— 用户点名的示例：红色虚线 A1-C + 端点红圈/红字标注
- `out/task2_aux_A1E.png` —— 真正原图没有的新辅助线 A1-E（证明引擎通用性）
- `out/task2_step02_aux.png` / `task2_step03_aux.png` —— 模拟讲义排版：解析步骤文字在上、配图紧随其下
- `out/task2_axes_RGB.png` —— 以 A 为原点，沿 AB/AC/AA1 画红绿蓝三轴（X/Y/Z）
- `out/task2_triptych.png` —— 四联对照图

**一个语义发现**：原图本身已有 A1-C 体对角线（虚线），用它演示「作辅助线」会与原线重合。因此补了 A1-E 这条真正的新线。流水线里应由 AI 解析层判断「该线是否已存在于原图拓扑」，避免重复叠加。

---

## 任务三：GGB 3D 降维应用

**脚本**：`task3_ggb_interactive.mjs`、`task3_verify_load.mjs`、`task3_verify_preview.mjs`

用 `task3_reconstruction.json` 的反求参数建模：底面 A/B/C 用真实 3D 坐标，顶面用 `A1=A+(dx,dy,dz)` 共享同一平移向量（真棱柱，老师拖动 A 时顶面跟随，可编辑）。边拓扑先做去重：**同一条边不能同时属于实线/虚线**（上一轮 AI 绑定把 BB1 同时列入两表，这里已修掉）。

**重大坑（必须写进流水线）**：
1. **`.ggb` 必须是标准 ZIP 包**（内含 `mimetype` = `application/vnd.geogebra.file` + `geogebra.xml`）。直接把 `api.getXML()` 的原始 XML 存成 `.ggb` → 加载 45s 超时失败；ZIP 格式 `filename` 加载 **0.65s**、`ggbBase64` 加载 13.1s，均成功。
2. **相机角不持久化**：`setXML` 注入 xAngle/zAngle 后 `getXML()` 会剥离它们。所以交付的工程打开时是默认视角——这正好符合「老师可自由旋转」的定位，不需要强行锁死视角。
3. 预览 HTML 已内联 deployggb.js 与 ZIP base64，`showAlgebraView:false`，**单文件自包含**，浏览器实测加载成功（`out/task3_preview_html_screenshot.png`）。

**交付**：
- `out/task3_interactive_prism.ggb` —— 正式可交互工程（ZIP，2228 B）
- `out/task3_interactive_prism_raw.xml` —— 备份原始 XML
- `out/task3_ggb3d_preview.html` —— 自包含网页附件，双击即用
- `out/task3_verify_zip_base64.png` —— 重新加载后的渲染截图（六顶点、虚实线、坐标轴齐全）

---

## 对 7 节点流水线的约束清单

1. 卷面配图走任务一清洗底图，**不再调用 GGB 2D 出图**；GGB 只产出任务三的 3D 附件。
2. 辅助线/建系由 AI 解析输出结构化需求，坐标一律从 CV+语义绑定表查，**禁止模型吐坐标、禁止人工点选**。
3. 叠加前先查边是否已存在于原图拓扑，避免重复画线。
4. 边拓扑加一致性校验：每条边只能属于实线或虚线之一（BB1 冲突已实证）。
5. `.ggb` 导出必须 ZIP 封装；相机角不写进工程，交给前端自由旋转。
6. 任务一中「顶点质心漂移 ≤1px + 墨迹 precision ≥0.99」可作为清洗节点的自动门禁。

**下一步**：把这三个引擎封装成工具注册进 Agent Tool Registry（`Tool_CleanFigure` / `Tool_OverlayAuxiliary` / `Tool_MakeInteractiveGGB`），接入讲义流水线。
