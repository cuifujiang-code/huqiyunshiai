# A6 三样张 —— 部署前基线（2026-12-04 13:57，线上旧版引擎 + 未交付 B 包）

执行：`python _scripts/round3_acceptance.py all`（线上真实 parse → PDF）

| 样张 | 判定 | 关键字段（实际） | 说明 |
|---|---|---|---|
| high_clean | FAIL | tightVisualFigures = 0 | 引擎 B 未通过原图比对（旧版清洗+旧阈值），留白 |
| high_dirty | FAIL | commanderRedrawFigures = 0 | 翻折图不在主控模板库（apexAt 校验失败），需 B2 折梯形模板 |
| low_res | FAIL | standardRedrawFigures = 缺失；PDF 无「标准重绘」 | 需 B1 低清标准重绘通道 + 脚注 |

共同点：`unverifiedSchematicFigures = 0`（没有任何未验证示意图被交付，fail-closed 成立）。

## 交付后应发生的变化（A5 部署 + B 包）

- high_clean：部署 A 的 tightVisual v8 + figure_clean 空心修复后重跑，目标 `tightVisualFigures >= 1`；
- high_dirty：B2 折梯形模板落地后，主控可重绘 → `commanderRedrawFigures >= 1`；
- low_res：B1 通道 + 脚注落地后 `standardRedrawFigures >= 1` 且 PDF 含「标准重绘」。

## 文件

- `high_clean_stats.json / .pdf / _p1.png`（同 high_dirty / low_res）
- 解析器：`_scripts/round3_acceptance.py`；判据见其 `EXPECT` 常量与 `docs/A6_ACCEPTANCE.md`