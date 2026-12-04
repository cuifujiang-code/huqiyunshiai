# 组卷 IR 定稿 + A 侧交付（2026-12-04）

## 1. IR 定稿（A1，23:00 前）

- **schema 文档**：`_eval/round3_acceptance/ir/IR_SCHEMA_V1.md`
- **JSON Schema（可程序校验）**：`questions_ir.schema.json`
- **一题样例**：`question_sample.json`（题干/选项/答案/分析/详解/图/资产/来源全字段）
- **全量迁移**：`questions_ir.json`（现有 `questions.json` 10 题 → IR v1），迁移报告 `IR_MIGRATION_REPORT.md`
- 关键字段：
  - `figures[]`：`role = stem|option|analysis`（严格枚举）、`src/mime/origin/verified`（本阶段只允许 original/crop）
  - `assets[]`：`id/kind/url/path/sha256`（落盘后补指纹）
  - `source`：`file/page/question_no/paper_id/source_type`（照片/PDF/数据集）
  - `meta`：`has_figure/force_missing_figure/migrated_from/ir_version`
- 迁移脚本：`_scripts/ir_migrate.py`（后续题库/卷别数据统一走它）

## 2. 组卷流程（A2，原型已跑通）

- 脚本：`_scripts/build_paper_ir.py`（读 IR → 按 `no` 排序 → 解析版/学生版 docx）
- 产物：`ir/docx/`
  - `解析版_全量.docx` / `学生版_全量.docx`（10 题）；`解析版_全量.pdf`（渲染自查）
  - 解析版每题带 **【答案】【分析】【详解】**；学生版**无答案**、卷末「题号 / 答案」两行表
- 标准落实（与 W 的 docx 渲染标准对齐的前置项）：
  - ✅ A4；页边距 上下 20mm / 左右 17mm；标题 15pt 居中；信息栏 10.5pt
  - ✅ 题号「n．」全角；选项短 4 列 / 长 2×2（当前样例含公式，2×2）
  - ✅ 缺图显示占位「【图缺失占位：fig_id】」（不空白）
  - ✅ 页脚字段「试卷第 PAGE 页（共 NUMPAGES 页）」（Word 中可更新）
  - ⏳ 公式 OMML、图片内嵌下载、最终版式微调由 **W 的 docx 渲染器**完成（本脚本为流程原型）
- 自查：docx 结构检查通过（A4、边距、页脚 field、解析版 10 个【答案】、学生版 0 个、答题表 2 行）。

## 3. 网页题目卡片（A3，原型）

- 生成脚本：`_scripts/make_ir_card.py`（读 IR → 独立 HTML，同一份 IR 驱动网页）
- 预览：
  - `ir/question_card_preview.html` + `question_card_preview.png`（正常，图完整显示）
  - `ir/placeholder_demo/question_card_missing_preview.html` + `.png`（**图缺失占位**演示，非空白）
- 卡片包含：题干 / 选项（4 列或 2×2）/ 图 / 【答案】/【分析】/【详解】/ 来源（文件/页/题号）。
- 集成说明：当前为独立预览；接入现有 Web 题目列表只需把 IR 数据接进卡片组件（W/A 共同验收前再定路由）。

## 4. 清洁 PDF（A4，已交付第一版）

- 已提交 `5e1e805`：`_scripts/paper_clean_mode.py`（摆正/裁边 + 红蓝黑笔分离 + 印刷/图形保护 + A4 300dpi PDF + 对比图），11 张真机基线在 `_eval/round3_acceptance/paper_clean_20261204/REPORT.md`。

## 5. 待办 / 缺口（需你或 W 提供）

1. **「19 题」数据源未在仓库中找到**：现有 `questions.json` 仅 10 题（golden_dataset）。12/6 全量两版生成需要明确 19 题的来源（题库导出 / 某份作业卷 JSON / 试卷文件），拿到后我用 `ir_migrate.py` 一次迁移并生成两版。
2. **图资产落盘**：IR 里目前是远程 URL（`assets[].sha256=null`）；W 渲染器内嵌前需下载到本地并回填 `path/sha256`（可复用 clean/配图链路的下载器）。
3. **W 的 docx 渲染标准**（OMML、图内嵌、页脚域更新）以 W 交付为准，本脚本保证流程/字段对齐。

## 6. 证据索引

- `_eval/round3_acceptance/ir/`：schema、sample、全量 IR、docx、PDF、卡片 HTML/PNG、缺图占位 demo
- `_scripts/`：`ir_migrate.py`、`build_paper_ir.py`、`make_ir_card.py`
- 状态：本地已生成并校验；待提交（本轮 commit）。

---

# 追加交付（2026-12-04 18:45，按最新五条指令修订）

## A. docx 五处修正（已落实）

1. **页边距**：左右 **20mm** / 上下 **17mm**（此前写反，已改正；实测 docx = L20/R20/T17/B17）。
2. **行距 1.5**：正文/题干/选项/答案段落全部 `line_spacing=1.5`（实测）。
3. **信息栏加「学校」**：`学校：____ 姓名：____ 班级：____ 考号：____`（10.5pt 居中）。
4. **组卷前下载图资产**：新增 `_scripts/ir_fetch_assets.py`；对 golden IR 实测 **4/4 下载成功**，IR 回填 `figure.src=assets/...`、`assets[].path`、`sha256`；下载失败自动转占位（不静默丢图）。
5. **公式不裸奔（OMML）**：新增 `_scripts/latex_omml.py`（pandoc 批量 LaTeX→Word 原生 OMML），组卷脚本把所有 `$...$`/`$$...$$` 替换为 **m:oMath 公式对象**：
   - 18 题解析版：**OMML 325 个**（198 条唯一公式复用）；学生版 163 个；文档段落中 `$` 残留 = **0**；
   - OMML 为 Word 原生公式（双击可编辑），已转 PDF 目检公式正常；「Word 双击编辑」需在真机 Word 中最终点验（结构上已是 m:oMath，不再 是纯文本）。
   - 注意：数据源自身的 OCR 瑕疵（如 `heta`、`imes`）会按原样进入公式，属源数据问题，不在渲染层修。

## B. 全量测试：18 题 JSON（不凑 19）

- 选用源：`_reports/clean_regen/_pdf_stage/zj_9315e23e1805bcfd.json`（2023 宁波镇海中学高一上分班考·创新班选拔，**18 题**，其中 13 题源 JSON 标注含图但无图资产）。
- 冻结副本：`ir/source_18q.json`；IR：`ir/questions_ir_paper18.json`（18 题）。
- 产物：`ir/docx_18q/解析版.docx`、`学生版.docx`、`解析版.pdf`（7 页）。
- 图：13 处按规则显示 **【图缺失占位】**（源 JSON 无图资产，不编造、不空白）。

## C. 清洁模式冻结

- 按指令**只保留轻手写档**，不再优化；重手写/压字密集卷面下一阶段走**重建**。
- 已在 `paper_clean_20261204/REPORT.md` 追加冻结决定；11 张基线保留为轻手写档基线。

## D. 复核命令

```powershell
# 18 题全量：迁移 → 资产下载 → 两版 docx
python _scripts\ir_migrate.py --input _eval\round3_acceptance\ir\source_18q.json --out _eval\round3_acceptance\ir --tag paper18
python _scripts\ir_fetch_assets.py --ir _eval\round3_acceptance\ir\questions_ir_paper18.json
python _scripts\build_paper_ir.py --input _eval\round3_acceptance\ir\questions_ir_paper18.json --out _eval\round3_acceptance\ir\docx_18q
```
---

# P0 追加（2026-12-04 19:05）：图抽取 / 标题清洗 / PDF 页码 / docx 停用

## 1. 图抽取链路（已实现）

- 新脚本 `_scripts/ir_extract_figures.py`：源 docx → 段落顺序遍历 → 题号分段 → 段落内 `a:blip` 图片抽取 → 过滤公式小图（面积/尺寸阈值）→ 按 `role=stem|option|analysis` 落盘 `assets/<qid>_fig_<role>_<n>.png` → 回填 IR 的 `figures[]`（src/width/height/verified）与 `assets[]`（path/sha256）。
- 能力实测（本机现有 docx）：
  - `refs/standard3/hw_v1.docx`：**4/4 题抽到图**（stem×3 + analysis×1）；
  - `refs/standard2/reference2.docx`：144 个媒体对象中只有 1 张是「大图」，其余为公式/小图标被阈值过滤 → 1/19 题有图（该 docx 公式以图片形式存在，属源文件形态问题）。
- ⚠️ **18 题目标数据集（zj_9315e23e1805bcfd）当前 0/13 真实图资产**：
  - 该题的 clean_regen JSON 只有 `[图片:N]` 占位、无图 URL/base64；
  - 服务器 `_tmp_clean_pdfs/zj_9315...pdf` 为**纯文本重排 PDF（get_images=0）**，无原始像素；
  - 服务器与本机均未找到该卷的原始 docx（`sourceFile` 为 2023 宁波镇海分班考 docx）。
  - 结论：**图抽取管线已就绪，但该 18 题数据源缺原始 docx/图片，无法凭空生成 10 张真实资产（不编造）**。需你/W 提供该卷原始 docx（或带图片的 18 题 JSON/PDF 扫描），我立即抽取并回填（按能力预计可覆盖 ≥10/13）。

## 2. 标题清洗（已实现）

- `ir_migrate.py` 新增 `clean_paper_title()`：去 `Unknown_`、年份/地区前缀、文件名后缀。
- 18 题 IR 实测标题：`浙江省宁波市镇海中学2023-2024学年高一上学期分班考试（创新班选拔）数学试题(无答案)`（已无 `Unknown_`/年份前缀）。

## 3. PDF 导出页码（已实现）

- 新脚本 `_scripts/docx_fields_pdf.py`：LibreOffice 转 PDF → PyMuPDF 覆盖绘制「试卷第 X 页（共 N 页）」并逐页校验。
- 实测 18 题解析版：7 页，`page_numbers_visible=True`（每页文本均含「第 X 页（共 N 页）」）。

## 4. build_paper_ir 的 docx 输出已停用

- 默认执行即提示「docx 输出已停用（交 W 渲染器）」，仅显式 `--allow-docx` 才输出历史对照；
- IR 产线脚本保留：`ir_migrate.py` / `ir_extract_figures.py` / `ir_fetch_assets.py` / `latex_omml.py`（公式转换供 W 参考）/ `docx_fields_pdf.py`（PDF 页码验收工具）。
---

# P0 图资产结果（2026-12-04 19:15，用统一源 docx 重跑）

- 统一源（冻结）：`ir/source_18q.docx`（浙江省宁波市镇海中学2023-2024学年高一上学期分班考试（创新班选拔）数学试题，17 个 word/media）。
- 抽取结果：**12 题 / 13 张真实图资产**（目标 ≥10/13 **达成**）；无图题：1、4、8、9、14、15（保持占位，不阻塞）。
- 逐题登记：`ir/IR_FIGURE_ASSETS_18Q.md`（含 role、文件名、宽×高；sha256 在 IR `assets[]`）。
- 清洗后卷名（已写入 IR `source.paper_id`）：**浙江省宁波市镇海中学2023-2024学年高一上学期分班考试（创新班选拔）数学试题**。
- 注意：源 docx 题号缺 15（1-14、16-18）；JSON 18 题按题号映射，Q15 无图属源缺号。**Q18 在 docx 中有图（240×239）已抽取**；若你手头版本 Q18 无图，以该 docx 为准可复核。
- 资产格式按真实编码保存：13 张均为 JPEG（`.jpg`，mime=image/jpeg），未伪装扩展名；均保留原图，不重画。
- 今后 18 题源统一用 `ir/source_18q.docx`（脚本参数 `--docx`），不再另找源文件。