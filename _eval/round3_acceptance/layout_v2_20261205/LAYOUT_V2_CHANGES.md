# 版式 v2 变更说明（2026-12-05）

> 交付物：试卷工具箱「版式 v2」修改点 before/after 说明 + 坐标实测证据。
> 证据目录：`_eval/round3_acceptance/layout_v2_20261205/`（新目录，**未覆盖** v1 证据 `_eval/round3_acceptance/footnote_20261204/`）。
> 代码位置：`teacher-api/server/paperTools/examLayoutEngine.js`（本任务唯一改动的业务文件；`structuredPaper.js` 未改，脚注分级语义保持 v1）。
> 参考基线：`_eval/refs/reference-paper.docx`（A4、左右 19.05mm、正文 12pt、宋体 + Times New Roman、题目段落无 `w:ind`）。
> 判定方式：遵守 `ACCEPTANCE_RULES_20261204.md` R1 —— 版式判定只用 PyMuPDF 文本坐标（char/span/line bbox）与渲染图，不用 PDF 文本顺序。

## 0. 证据代码状态（final：merged base `5dc7a02`）

- **基线 commit：`5dc7a02`**（主脑已把 `round3/w-cov` 合入 `main`，基础文件以 w-cov 为准；主脑自测 B1 12/12、B2 9/9、w-cov 13/13 全绿）。本目录四例证据均在该基线上**重新 parse → `/parse` → `/images-to-pdf` 重新渲染**，密封线为最终文案「密 封 线 内 不 要 答 题」。
- 本任务改动始终是**工作区未提交状态**，没有 commit / deploy / push；主脑将统一提交到 `layout/v2` 分支。完整 diff 见 [`code_diff_examLayoutEngine.patch`](code_diff_examLayoutEngine.patch)（`git diff --numstat = +58/−18`，仅 v2 三处增量）；快照见 [`code_state_snapshot.txt`](code_state_snapshot.txt)。
- 本任务**只改** `teacher-api/server/paperTools/examLayoutEngine.js`，未动 W 的 conic/template/断言代码；`git diff` 自查确认该文件 diff 中不含任何 conic/其它工作流内容。
- `_eval/round3_acceptance/real_20261204/` 已恢复冻结、非本任务改动。
- 只读输入件（样张/参考卷/v1 证据 `footnote_20261204/`）sha256 已记入快照，均未改动。
- 单测（同一基线）：`node --check` 通过；B1 **12/12 PASS**、B2 **9/9 PASS**（见 §4.3 与 `unit_tests/`）。

## 1. 修改点 ①：密封线竖排文案（v1「姓名 · 班级 · 考号」→「密 封 线 内 不 要 答 题」）

### 1.1 定位：它是设计元素，不是渲染残留

`.seal-area` 由三个独立 DOM 元素组成（`buildExamHtml()`）：

```html
<div class="seal-area">
  <span class="seal-vertical">密 封 线 内 不 要 答 题</span>  <!-- 左侧竖排小字 -->
  <span class="seal-rule"></span>                           <!-- 虚线 -->
  <span class="seal-blanks">姓名：____ 班级：____ 考号：____</span> <!-- 横排填空 -->
</div>
```

判定为**设计元素**（非渲染残留/非重复渲染）的证据：

| # | 证据 | 内容 |
|---|---|---|
| 1 | 源码 | 竖排文字与横排填空是两个独立 span（`.seal-vertical` / `.seal-blanks`），文案各自硬编码，不存在同一文本被渲染两遍的 DOM。 |
| 2 | PDF 文本坐标 | v1 PDF 中竖排 span 为**逐字竖排**：6 个汉字 + 2 个「·」分隔，x0=56.36pt、y0=44.56→125.59pt、字号 7pt；横排填空是另一行（x0=79.2pt、y≈51.6pt）。两者位置/字号/字重均不同，不可能是同一元素重复。 |
| 3 | 设计文档 | `_reports/toolbox_v3/验收报告.md`「页眉页脚」写明「第一页左侧密封线（竖排小字『姓名 · 班级 · 考号』+ 姓名/班级/考号填写横线）」；`_reports/全功能极限走查报告表.md` R6 亦注明预览无密封线是设计如此。 |
| 4 | 参考卷 | `reference-paper.docx` **没有**任何文本框/图片框/VML（`w:txbxContent`/`w:pict`/`v:shapetype` 全为 0，62 段全部无 `w:ind`）——参考卷本身没有密封线（密封线在答题卡上），故「对齐参考卷密封线」按国内标准考试卷通用样式处理：竖排「密 封 线 内 不 要 答 题」+ 虚线 + 横排姓名/班级/考号。 |

**结论：竖排文字是 `.seal-vertical` 设计元素，不是渲染残留；用户感知的「重复」来自竖排文案与右侧横排填空文案完全相同（都是姓名/班级/考号），形成「同一信息填两次」的视觉歧义。**

### 1.2 before / after

| 项 | v1（before） | v2（after） |
|---|---|---|
| `.seal-vertical` 文案 | `姓名 · 班级 · 考号` | **`密 封 线 内 不 要 答 题`**（用户 17:45 指令） |
| `.seal-vertical` CSS | `font-size:7pt; letter-spacing:1pt; color:#bbb` | **`font-size:6.5pt; letter-spacing:.3pt; color:#bbb`**（8 个汉字铺满 80pt 虚线带、不越界） |
| 竖排 + 虚线 + 横排填空 | 保留 | **保留**（只换竖排文案/字号/字距） |
| `showSeal` 开关 | `showSeal && sealLine` 为假时整个 seal-area 不输出 | **保留**（讲义模式证据见 §1.3） |
| `buildExamHtml` 位置 | `examLayoutEngine.js` `seal` 模板串 / `.seal-vertical` CSS | 同位置 |

### 1.3 实测（PyMuPDF 字符级 bbox）

| 指标 | v1 本地基线（同 parse/同渲染器） | v1 线上证据 `footnote_20261204` | v2（受控探针，新文案） |
|---|---|---|---|
| 竖排字符序列 | 姓名 班级 考号（6 字 + 2 个「·」） | 姓名·班级·考号（8 字） | **密 封 线 内 不 要 答 题（8 字）** |
| 竖排字符 x0 | 56.36pt | 56.36pt | **56.13pt**（6.5pt） |
| 竖排字符 y0 范围 | 44.56 → 125.59pt | 44.56 → 125.59pt | **44.95 → 123.99pt**（在 80pt 虚线带内，未越界） |
| 与横排填空文案是否重复 | **是**（姓名/班级/考号 ×2） | **是** | **否**（竖排=密封线提示，横排=填写栏） |
| 横排填空 | x0=79.2pt，姓名/班级/考号三栏 | 同 | 同（**未变**） |

### 1.4 `showSeal=false` 证据（讲义模式）

代码：`const seal = L.showSeal && L.sealLine ? \`<div class="seal-area">…\` : ''` —— `showSeal=false` 时整个 seal-area 不进入 HTML。

| 检查 | showSeal=true（`v2/probe/probe_withhash.pdf`） | showSeal=false（`v2/probe/probe_withhash_noseal.pdf`） |
|---|---|---|
| HTML 含 `class="seal-area"` | 是 | **否**（`v2/probe/_probe_meta.json`） |
| PDF 竖排字符数 | 8（密封线内不要答题） | **0** |
| PDF 含「姓名/班级/考号」横排填空 | 是 | **否** |
| 标题 y0 | 137.0pt（密封线占 80pt 后） | **50.75pt**（无密封线，内容上移） |
| 正文左边界 / h2 / 题号对齐 | 53.25 / 53.25 / 题号→题干 12.0、18.0 | **同左（不受影响）** |

证据文件：`probe/seal_toggle_check.json`、`v2/probe_withhash_noseal_p1.png`（目检无密封线、其余版式一致）。

---

## 2. 修改点 ②：图注与脚注间距（过挤 → 清晰紧凑）

### 2.1 before / after（CSS 实值）

| 选择器 | v1（before） | v2（after） |
|---|---|---|
| `figure figcaption`（图注，9pt/#555） | `margin-top:2pt` | **`margin-top:3pt`** |
| `.fig-footnote`（脚注，8pt/#888） | `margin-top:1pt` | **`margin-top:2.5pt`** |
| `figure`/`figure img` 其它值 | 不变 | 不变（42×50mm 图幅上限、居中、break-inside:avoid） |

### 2.2 实测（同一 parse 内容 + 同一渲染器 v1 本地基线 → v2；字形 bbox）

| 样张 | 图底→图注字形顶 | 图注字形底→脚注字形顶 | 图底→脚注字形顶 | 图幅（pt） |
|---|---|---|---|---|
| high_dirty | **11.02 → 11.77**（+0.75） | **5.36 → 6.86**（+1.5） | **25.38 → 27.63**（+2.25） | 119.25×60.0（不变） |
| 18_real | **11.02 → 11.77**（+0.75） | **5.36 → 6.86**（+1.5） | **25.38 → 27.63**（+2.25） | 119.25×60.0（不变） |
| low_res（无图注，仅脚注） | — | — | **7.38 → 8.88**（+1.5） | 119.25×69.75（不变） |
| high_clean（1:1/原卷裁切，无图注无脚注） | — | — | — | 119.25×107.25（不变） |

图注 y0：329.77 → 332.77；脚注 y0：344.13 → 348.63（high_dirty/18_real）。对照 v1 线上证据（不同渲染器）：high_dirty 图底→图注 11.58pt、图注→脚注 **3.88pt**；v2 为 11.77 / 6.86，明显更舒展。结论：**不再粘连、仍紧凑**，纵向只增加约 2.25pt，四例仍 1 页，无分页变化。

---

## 3. 修改点 ③：大题序号（h2）/ 题号（.question）对齐

### 3.1 问题定位（v1 实测）

v1 的 `examLayoutEngine.js` 中：

```css
.question { padding-left:1.9em; position:relative; }   /* 题干整块缩进 22.8pt */
.question .qno { position:absolute; left:0; }          /* 题号绝对定位在左边界 */
.para { padding-left:1.9em; }                          /* 普通段落也缩进 22.8pt */
```

实测后果：题号墨迹 x=53.25pt，题干整块 x=**76.04pt**（「题号起点→题干首字」=22.79pt，参考卷为 18.0pt）；题干回行也在 76.04pt（参考卷在正文左边界 54.0pt）；线上 OCR 漏 `## ` 时标题落到 `.para`（v1 线上证据 high_dirty 实测 **76.04pt / 12.0pt 段落形态**，与题号差 22.79pt），与参考卷「一、选择题（…）从正文左边界起排」不符。

### 3.2 v2 改法（全部在 `examLayoutEngine.js`）

1. `.question`：去掉 `padding-left:1.9em` 与 `position:relative`；`padding-left:0; text-indent:0`。
2. `.question .qno`：去掉 `position:absolute; left:0`；数字改 **Times New Roman**（与 reference-paper.docx「数字 TNR / 汉字宋体」一致），题号后 `0.25em`。TNR 12pt 下「18.」宽 15pt+3pt=18pt，与参考卷「18. 」宽度一致；「1.」=9+3=12pt。
3. `.para`：去掉 `padding-left:1.9em`，回行/续段与正文左边界对齐（参考卷同样无缩进）。
4. **新增实现**：`markdownToExamBodyHtml()` 增加「大题标题兜底」`looksLikeSectionHeading()`（中文序号「一、」或「选择题/解答题（…」等），OCR 漏 `## ` 时标题仍按 `h2` 输出（左边界、12.5pt）；`## ` 正常路径抽成 `emitSectionHeading()` 复用，行为不变。
5. `h2` 自身 CSS 无左内边距/缩进，v2 保持从正文左边界起排。

> `.subq`（小问）与 `.options`（选项）缩进**未改动**（超出本次三点范围），见 §5 待裁决项。

### 3.3 实测：四例样张（v1 本地基线 ↔ v2，同一 parse 内容、同一渲染器）

| 指标 | v1 | v2 | 参考卷（docx 解析） | 结论 |
|---|---|---|---|---|
| 正文左边界（墨迹） | 53.25 | 53.25 | 54.0 | 不变（-0.75 为 bearing；实际边距 19mm=53.86pt） |
| h2 x0（high_clean/high_dirty/18_real） | 53.25（12.49pt h2） | **53.25（12.49pt h2）** | 54.0 | 已对齐 |
| h2 x0（**low_res**，OCR 漏 `## `） | **76.04（12.0pt 段落）** | **53.25（12.49pt h2）** | 54.0 | **v2 修复 -22.79pt** |
| h2 与题号 x 差（low_res） | **22.79** | **0.0** | 0.0 | **v2 修复** |
| 题号 x0（四例） | 53.25 | 53.25 | 54.0 | 不变 |
| 题号起点→题干首字（四例，2 位题号） | **22.79** | **18.0** | **18.0** | **v2 与参考卷精确一致** |
| 题干回行 x0（四例） | **76.04** | **53.25** | 54.0 | **v2 修复 -22.79pt**（-0.75 bearing） |
| 页面尺寸 | 594.96×841.92（A4） | 同 | A4 | 不变 |

### 3.4 实测：受控探针（reference 段落结构、同尺寸 A4 渲染，含 1 位/2 位题号）

| 探针 | 指标 | v1 | v2 | 参考卷 |
|---|---|---|---|---|
| withhash | h2 x0 / 字号 / 形态 | 53.25 / 12.49 / h2 | 53.25 / 12.49 / h2 | 54.0 |
| nohash（漏 `## `） | h2 x0 / 字号 / 形态 | **76.04 / 12.0 / para** | **53.25 / 12.49 / h2** | 54.0 |
| withhash | 题号「1.」→题干首字 | 76.04（间距 22.79） | **65.25（间距 12.0）** | 66.0（间距 12.0） |
| withhash | 题号「15.」→题干首字 | 76.04（间距 22.79） | **71.25（间距 18.0）** | 72.0（间距 18.0） |
| both | 回行 x0 | **76.04** | **53.25** | 54.0 |

结论：v2「题号起点→题干首字」在 1 位/2 位题号下分别为 12.0pt/18.0pt，与参考卷 Times New Roman 12pt 下「1. 」/「18. 」宽度完全一致；回行回到正文左边界；漏 `## ` 标题兜底为左边界 h2。

---

## 4. 交付证据清单

### 4.1 四例 v2 证据（本目录顶层；merged base `5dc7a02` 最终渲染）

| 样张 | PDF | 首页 PNG | 说明 |
|---|---|---|---|
| high_clean | [`high_clean.pdf`](high_clean.pdf) | [`high_clean_p1.png`](high_clean_p1.png) | parse→images-to-pdf；图 source=original-crop（L0，无图注/脚注） |
| high_dirty | [`high_dirty.pdf`](high_dirty.pdf) | [`high_dirty_p1.png`](high_dirty_p1.png) | 图 source=redrawn-commander（系统重绘 + 图注 + 脚注） |
| low_res | [`low_res.pdf`](low_res.pdf) | [`low_res_p1.png`](low_res_p1.png) | 图 source=standard-redraw（标准重绘 + 脚注，无图注）；标题为漏 `## ` 形态→v2 兜底为 h2 |
| 18_real | [`18_real.pdf`](18_real.pdf) | [`18_real_p1.png`](18_real_p1.png) | 图 source=redrawn-commander |

坐标实测：[`layout_metrics.json`](layout_metrics.json)（四例：页面尺寸/正文边界/h2/题号/题干首字/回行/图注/脚注 span 坐标与间距/密封线竖排字符）。四例均基于 merged base `5dc7a02` 重新 parse + 渲染；其中 low_res 的 OCR 输出再次漏掉 `## ` 前缀（`parsed/low_res.parsed.json` 可见），v2 兜底识别后 h2 仍为 53.25pt 左边界。

### 4.2 其它证据

| 路径 | 内容 |
|---|---|
| [`v1_baseline_local/`](v1_baseline_local/) | **v1 本地基线**：v1 代码（改动前）对同一批 parse 结果渲染的 4 例 PDF/PNG + `layout_metrics_v1b.json`；`probe/` 为 v1 受控探针 |
| [`probe/reference_baseline.json`](probe/reference_baseline.json) | 参考卷 docx 解析基线：页面/边距/62 段全部无缩进/题号题干宽度推算/无密封线元素 |
| [`probe/probe_metrics_all.json`](probe/probe_metrics_all.json) | v1/v2 受控探针坐标（含 showSeal=false） |
| [`probe/seal_toggle_check.json`](probe/seal_toggle_check.json) | `showSeal=true/false` 的坐标与元素证据 |
| [`v2_nohash/`](v2_nohash/) | 4 例 parse 去掉 `## ` 前缀后按 v2 渲染（复现线上 OCR 形态）：全部 h2 x0=53.25 |
| [`v2_live/`](v2_live/) | 端到端实测：v2 代码下 18_real 重新走 `/parse → /images-to-pdf`（新 parse），PDF/PNG/`layout_metrics_live.json` |
| [`compare/compare_v1_v2_high_dirty.png`](compare/compare_v1_v2_high_dirty.png) | v1/v2 顶部版式并排目检（密封线/标题/题号/图注脚注） |
| [`compare/compare_v1_v2_low_res.png`](compare/compare_v1_v2_low_res.png) | v1/v2 low_res 并排目检（含漏 `## ` 标题修复） |
| [`v2/zoom/`](v2/zoom/) | 密封线、图注/脚注、题号行 300–400dpi 局部放大 |
| [`tools/`](tools/) | 全部测量/渲染脚本（可复现）、`v1_footnote_metrics.json`（v1 线上证据坐标）、docx 解析原始 JSON |
| [`parsed/`](parsed/) | 本次四例 parse 结果（canonical，含 figure dataUrl；v1 基线与 v2 共用同一份，保证只比版式） |
| [`code_state_snapshot.txt`](code_state_snapshot.txt) | HEAD、`git status`/`git diff --stat`、引擎 sha256/mtime、只读输入件 sha256、环境、合并冲突状态 |
| [`code_diff_examLayoutEngine.patch`](code_diff_examLayoutEngine.patch) | 本任务 `examLayoutEngine.js` 完整 diff（自查用） |

### 4.3 单测结果（merged base `5dc7a02`，本机执行）

| 项 | 结果 | 存档 |
|---|---|---|
| `node --check server/paperTools/examLayoutEngine.js` | **通过（exit 0）** | `unit_tests/node_check.txt` |
| B1 `testdata/round3_b.test.mjs` | **12 PASS / 0 FAIL** | `unit_tests/B1_round3_b.txt` |
| B2 `testdata/round3_b2/fold_trapezoid.test.mjs` | **9 PASS / 0 FAIL** | `unit_tests/B2_fold_trapezoid.txt` |

> 说明：B1/B2 在本机（`PUPPETEER_EXECUTABLE_PATH=Edge`、`GGB_HOST_URL=https://huqiyunshiai.online/ggb_host.html`）执行，测试产物按既有约定写系统临时目录；未改动 `fold_trapezoid_sweep.*` 冻结件。

---

## 5. 未改动 / 需要主脑裁决的版式问题

1. **h2 配色/下划线**：v1/v2 的 h2 为 `#c0392b` 红色、12.5pt、底部 1.2pt 红线；参考卷 h2 为**黑色加粗 12pt、无下划线**。本次只按任务改「对齐」，未动配色。是否统一为黑色无下划线，请示下。
2. **选项/小问缩进**：`.options { margin-left:1.9em }`、`.subq { padding-left:2.6em }` 保持 v1 未动；参考卷选项「A. …」、小问「（1）」都在正文左边界（54.0pt）。当前 v2 页面「题干贴左、选项/小问缩进」为混合观感。是否统一改为左边界，属范围外改动，请示下。
3. **页边距**：`generateExamPdf` 实际用 `19mm`（=53.86pt），参考卷 docx 为 `19.05mm`（=54.0pt），差 0.14pt（可忽略）；如要求逐 pt 对齐可改 19.05mm，本次未动。
4. **图注仅矢量重绘时出现**：`figureHtml()` 只对 `source` 以 `redrawn` 开头的图补「第 X 题图」；`standard-redraw` 只有脚注无图注（low_res 即如此）。v1 既有语义（B1 测试覆盖），本次未改。
5. **v1 线上证据目录被并发工作流改动**：`_eval/round3_acceptance/real_20261204/` 有未提交修改/删除（非本任务），请主脑确认是否符合证据冻结规则。
6. **合并冲突**：当前工作区 5 个 `UU` 文件（见 §0），在冲突解决前无法重跑四例证据与 B1/B2 单测。

---

## 6. 复现命令（本地，不依赖线上，merged base `5dc7a02` 已实测）

```powershell
# 环境
$env:PUPPETEER_EXECUTABLE_PATH='C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$env:GGB_HOST_URL='https://huqiyunshiai.online/ggb_host.html'
cd E:\华祺云师AI\teacher-api

# 1) v2 四例：复用 canonical parse（parsed/）→ /images-to-pdf（与 v1 基线同内容，只比版式）
node --env-file=../.env --env-file=../.env.local `
  ../_eval/round3_acceptance/layout_v2_20261205/tools/local_render.mjs `
  --mode=render --tag=v2 --out=../_eval/round3_acceptance/layout_v2_20261205/v2

# 2) 端到端（新 parse）：18_real
node --env-file=../.env --env-file=../.env.local `
  ../_eval/round3_acceptance/layout_v2_20261205/tools/local_render.mjs `
  --mode=parse-render --tag=v2_live --cases=18_real `
  --parsed=../_eval/round3_acceptance/layout_v2_20261205/parsed_live `
  --out=../_eval/round3_acceptance/layout_v2_20261205/v2_live

# 3) 受控探针（reference 段落结构 + showSeal=false）
node --env-file=../.env --env-file=../.env.local `
  ../_eval/round3_acceptance/layout_v2_20261205/tools/render_probe.mjs --tag=v2

# 4) 坐标测量 / PNG / 对比图 / 开关证据
python ../_eval/round3_acceptance/layout_v2_20261205/tools/measure_layout.py <out.json> <pdf...>
python ../_eval/round3_acceptance/layout_v2_20261205/tools/measure_probe.py <out.json> <probe pdf...>
python ../_eval/round3_acceptance/layout_v2_20261205/tools/render_png.py <dir> <pdf> <name> ...
python ../_eval/round3_acceptance/layout_v2_20261205/tools/make_compare_img.py <v1_p1.png> <v2_p1.png> <out.png>
python ../_eval/round3_acceptance/layout_v2_20261205/tools/seal_toggle_check.py

# 5) 单测（合并冲突解决后）
node --check server/paperTools/examLayoutEngine.js
node --env-file=../.env --env-file=../.env.local testdata/round3_b.test.mjs          # 需 12/12
node --env-file=../.env --env-file=../.env.local testdata/round3_b2/fold_trapezoid.test.mjs  # 需 9/9
```

> 单测结果（merged base `5dc7a02`）：`node --check` 通过，B1 **12/12**、B2 **9/9**，输出已存 `unit_tests/`。本次未 push / 未部署 / 未 commit。
