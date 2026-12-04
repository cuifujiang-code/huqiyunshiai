# 验收规则（2026-12-04 增补 · 生效）

## R1 版式判定：禁止用 PDF 文本顺序

自本规则起，**所有验收脚本/报告不得以 PDF 文本的先后顺序判断版式**（例如用 `get_text()` 的行序推断标题/图注/脚注位置）。

版式判定必须使用：
1. **文本坐标**：PyMuPDF `page.get_text("dict")` 的 span bbox（左/上/宽/高、字号、对齐），或 `page.search_for()` 的矩形；
2. **渲染图**：`page.get_pixmap()` 的页面截图（人工/肉眼比对）；
3. 必要时辅以图片元素矩形 `page.get_image_rects()`。

文本层（`get_text()` 的内容）**只允许**用于：脚注文案、关键词、分级文案的包含/不包含判定。不得用于版式结论。

## R2 证据冻结

- 样张（`_eval/round3_fixtures/`，除显式批准的新增）与既有证据目录**只读**；
- 新验收一律写入**新目录**（带日期/版本后缀），禁止原地覆盖；
- 测试生成物默认写系统临时目录（如 B2 sweep），只有 `ROUND3_SWEEP_DIR` 显式指定才写仓库。

## R3 脚注分级验收（已批准语义）

- `tight-visual`/`original-crop` → 无脚注；
- `standard-redraw` → `标准重绘（非原卷复刻）`；
- `redrawn-commander`/figures 重绘 → `系统重绘（非原卷复刻）`；
- 三级互斥，用 PDF 文本层判定（仅限该项）。

## R4 版式 v2 判据（12/5 交付）

- 竖排「姓名·班级·考号」核实为设计元素（`.seal-vertical`），v2 改为「密 封 线」；
- 图注/脚注间距、大题序号/题号对齐需给出**坐标实测** before/after 对比；
- 参考基线：`_eval/refs/reference-paper.docx`。
