# 重建轨 v3 报告（2026-12-04 · 目标 12/8 前）

> 输入：real01–04 四张照片（2027 届三校联考数学第 1–4 页，重手写）
> 输出目录：`_eval/round3_acceptance/rebuild_v3_20261205/`

## 0. 交付清单

| 产物 | 说明 |
|---|---|
| `rebuild_v3.pdf` | **4 页 A4**（连续排版默认档，五号字）；3 张图内嵌（Q9/Q10/Q15 表） |
| `rebuild_v3.docx` | 同源 docx，W 作业卷模板样式（A4、边距上下17/左右20mm、标题15pt、信息栏/正文10.5pt），**208 个 OMML 公式**、3 张图、3 处【待校对】标记 |
| `rebuild_v3_hardbreak.pdf` | 「按源照片页硬分页」开关打开版（逐源页强制分页；**因源第2/3页内容超单页，实际 6 页**，见局限） |
| `rebuild_v3_hardbreak.docx` | 同源 docx + 3 个硬分页符（4 页） |
| `verify_fig_q9.png` / `verify_fig_q10.png` / `verify_fig_q15.png` | **原图裁切 / 清洗后 / 重建卷内嵌** 三栏对照 |
| `PROOF_MARKS.json` | 【待校对】标记位置（题号 + docx 段落号 + 原因），可一键清除 |
| `_scripts/clear_proof_marks.py` | 一键清除标记：`python _scripts\clear_proof_marks.py --docx rebuild_v3.docx` |

## 1. 图核对（Q9/Q10/Q15）

| 图 | 来源 | 是否含笔迹残留 | 说明 |
|---|---|---|---|
| Q9（页顶图1/图2 散点图） | real02 原照片裁切（OCR 未标图，人工补） | 清洗后无明显手写残留 | 印刷线稿清晰；图为人工补入，需校对 |
| Q10（正方体） | real02 OCR bbox 裁切 + figure_clean | **边缘可能有少量笔迹/阴影残留** | 图内标注线完整；内嵌图与清洗图一致 |
| Q15 表1（列联表） | real02 原照片裁表 + 清洗 | **单元格内有手写覆盖残留**（女-喜欢 8、女-合计 20、合计 30 等被笔迹压住） | 表格结构完整（6 列 4 行），非空白；需人工校对数字 |

Q18 原卷为**手绘**双曲线示意图 → 按规则不转，文档中保留「图缺失（原卷为手绘示意图，按规则不转，请核对原图）」。

## 2. 校对辅助（docx 标记）

- `PROOF_MARKS.json`：
  - Q9（docx 第 50 段）：图 OCR 未标注 / 统计数值风险；
  - Q15（docx 第 72 段）：表1 OCR 未成表（本版已补裁表）；
  - Q18（docx 第 97 段）：原卷手绘图，已标图缺失。
- 标记格式：题号段落末尾追加红色 **【待校对】**；`clear_proof_marks.py` 可一键清除（不改其它内容）。
- 未使用 Word 批注（python-docx 不支持原生批注写入），用标记替代；W 渲染器若支持批注可后续替换。

## 3. Q15 列联表完整性

- **已补表**：从 real02 原照片裁切（`q15_table_raw.png`）并清洗（`q15_table_clean.png`），嵌入重建卷 Q15 第(1)问前；**不再留空**。
- 内容：性别 × 喜欢/不喜欢盲拧 × 合计，男 22/8/30、女 8/12/20、合计 30/20/50；其中 8、20、30 等处有手写覆盖残留，需校对。

## 4. 分页开关

- 默认关：`rebuild_v3.pdf` = 4 页（连续排版，PDF/docx 同源）。
- 开关开：`rebuild_v3_hardbreak.*`，按源照片页强制分页；**已知限制**：源第 2/3 页内容本身超过单页 A4（图+表+长题干），硬分页后 PDF 实际 6 页；docx 为 4 页（分页符正确）。若必须严格 4 页对照，需要版式引擎支持行距/页边距动态压缩（下一版）。
- 一键切换方式：重建脚本内 `hardbreak` 参数；PDF 分页实现为「逐源页渲染 + 合并」。

## 5. 已知 OCR 错误（未静默改）

见 `KNOWN_OCR_ERRORS.md`（Q9 图/数值、Q15 表1、real04 卷头、Q18 手绘、real03 抽查正常）。v3 中：
- Q15 表1 已按原图补入（OCR 缺失，人工补表，登记）；
- 其余 OCR 文本原样保留，不静默修改。

## 6. 复现

```powershell
$env:PUPPETEER_EXECUTABLE_PATH='C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$env:GGB_HOST_URL='https://huqiyunshiai.online/ggb_host.html'
python -X utf8 E:\华祺云师AI\_scripts\rebuild_v3.py
```
（脚本读取 `real_20261204` 四页 parse 结果与本地裁图，生成 PDF/docx/硬分页/校对标记/图核对。）
