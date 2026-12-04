# 集成 E2E 证据：高清水印脏卷 → 线上解析链路（2026-12-04）

> 样张：`_tightvis/high_dirty_realistic.png`（2200×1338，300dpi 题干 + 加粗翻折图 + 红笔涂鸦 + 旋转 0.8° / 阴影 / 模糊，模拟手机拍图）
> 执行：线上真实 `paper-tools` 处理器（parse → images-to-pdf，非本地桩）

## 1. 结果（线上 stats 原文）

```json
{
  "figureCount": 0, "failedFigures": 1,
  "originalCropFigures": 0, "commanderRedrawFigures": 0,
  "tightVisualFigures": 0, "unverifiedSchematicFigures": 0,
  "redrawFallbacks": 1
}
warnings:
  1) 检测到手写/噪点（残留彩色笔迹 2.31%），已强制矢量重绘，不使用原卷裁切。
  2) 1:1 紧复刻未过原图比对（复刻图新增原卷没有的虚线AC…），已转下一级引擎。
  3) 脏图重绘全部失败，已留白（拒绝未验证示意图）。
  4) 未能精确裁切，原位置已留白，请核对原图。
```

- 引擎 B **首次在线上真实跑通完整链路**（此前因低清被 `srcW<260` 直接跳过）：脏图门禁 → 主控 5 次失败 → 引擎 B（srcW=1120×931）→ 确定性门禁 REJECT → 留白。
- **fail-closed 成立**：PDF 里该题图形留白，未塞任何未验证示意图（见 `high_dirty_realistic.pdf` / `_p1.png`）。

## 2. 引擎 B 本地复现（同一裁切，判为 REJECT 的具体数值）

```text
F1 = 0.734 (>=0.75)   SSIM = 0.8485 (>=0.85)   chamfer = 4.612px (<=2.0)   aspect = 0.07%
verdict = REJECT
```

## 3. 根因：`figure_clean` 把印刷线侵蚀/打碎

对同一裁切（`real_repro_crop.png`，1088×903，红笔 2.45%）调用线上同版本 `figure_clean standard`：

```text
skeletonKeep = 0.092   ink_ratio = 0.0689   specks_removed = 0
```

`real_repro_cleaned.png` 中印刷线已明显变细/断裂 → 顶点检测偏移 → 渲染与源图 chamfer 4.6px → 确定性门禁拒绝。

**原型对比（保线清洗）**：`real_repro_clean_altA.png` = HSV 红笔掩膜 + inpaint + 局部对比归一化 + 自适应二值化（**不做开运算/层分割丢线**），肉眼可见线条完整、虚线保留。但引擎 B 仍 REJECT（F1 0.604 / chamfer 5.72px），说明还需要与 B 包协同：清洗 + 顶点径向误差收敛（旋转/断线导致少量顶点偏位）。

## 4. 交给 B 包的待办（不降门槛、不放示意图）

1. `figure_clean` 改为**保线型**：红笔掩膜 → inpaint 修复被覆盖线 → 光照归一化 → 自适应二值化；禁止对细印刷线做 3×3 开运算/丢弃骨架层。
2. 清洗后校验：`skeletonKeep` / `ink_ratio` 低于阈值即视为清洗失败，走留白（fail-closed），而不是把碎图交给引擎 B。
3. 引擎 B 侧（A 包继续）：增强对「轻微旋转 + 断线」的顶点收敛（以本目录裁切为固定回归样本）。

## 5. 文件

| 文件 | 说明 |
|---|---|
| `high_dirty_realistic_stats.json` | 线上 parse 返回原文 |
| `high_dirty_realistic.pdf` / `_p1.png` | 线上生成 PDF 及首页截图（图形留白） |
| `real_repro_crop.png` | 线上同源的引擎 B 输入裁切（1088×903） |
| `real_repro_cleaned.png` | 线上 `figure_clean standard` 输出（线条被侵蚀） |
| `real_repro_clean_altA.png` | 保线清洗原型（供 B 参考） |

## 6. 2026-12-04 第二轮：正对拍摄样张（frontal）—— 新发现「粗笔画被洗成空心」

样张 `high_dirty_frontal.png`（2200×1286，无旋转、红笔、轻阴影）。线上 E2E 结果：引擎 B 抛异常 → 留白（fail-closed）。

证据 `frontal_engineB_input_hollowed.png`：`figure_clean` 输出把**粗印刷笔画洗成了空心轮廓**（双线描边、内部白）。
根因：`normalize_light()` 用 `MORPH_CLOSE` 大核估计背景，会把粗于核宽度的黑色笔画填成背景，除法归一化后笔画中心变白（空心）。
真实手机拍 A4 卷面的印刷线在裁切图上常见 6~10px —— 这个坑对真机样张是现实风险。

**已做的缓解实验**：对空心图补「小孔填充」（`findContours + RETAER_CCOMP`，只填面积 ≤0.15% 图幅的孔洞，避免填掉三角形内部）→ 笔画恢复实心（ink 0.010→0.019），但引擎 B 的 AI 字母绑定在该图上给出错误拓扑（F1 0.63 / SSIM 0.96）→ 仍 REJECT。
结论：**空心问题必须修，但修完还需 AI 绑定质量协同**；清洗侧修复建议：`normalize_light` 增加“粗笔画保护”（核宽按笔画宽度自适应 / 检测空心后回退到不归一化阈值），再做小孔填充。