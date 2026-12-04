# 组卷 IR v1（题目中间表示）· 定稿 schema

> 交付：2026-12-04 18:30 起；本文件 + `questions_ir.schema.json` + `question_sample.json`（一题样例）+ `questions_ir.json`（golden_dataset 10 题全量迁移）。
> 定位：**题目 = 文字 + 图 + 来源**。组卷（docx 两版）与网页卡片都只消费本 IR，不再各自解析 HTML。

## 1. 顶层结构（每道题一个对象，数组按题号升序即可）

```jsonc
{
  "id": "q_35385ef7",              // 稳定题目标识（题库 id / 生成 id）
  "no": 18,                        // 题号（组卷排序键；学生版/解析版同号）
  "case_id": "g01",                // 可选：golden/题库 case
  "subject": "数学",
  "grade": "高三",
  "question_type": "解答题",        // 选择题/多选题/填空题/解答题…
  "knowledge_point": "线面垂直、二面角",

  "stem": {                        // 题干
    "text_md": "如图，在四棱锥 $P-ABCD$ 中，…",
    "html": "<p>…</p>",            // 可选：原始富文本（迁移期保留）
    "figures": ["q18_stem_1"]       // 题干图 id 列表（可空）
  },

  "options": [                     // 选择题/多选题；非选择题为 []
    { "key": "A", "text_md": "…", "figures": [] },
    { "key": "B", "text_md": "…", "figures": [] }
  ],

  "answer":   { "text_md": "…", "figures": ["q18_analysis_1"] },   // 【答案】
  "analysis": { "text_md": "…", "figures": [] },                    // 【分析】
  "explanation": { "text_md": "…" },                                // 【详解】（可选）

  "figures": [                     // 本题所有图（原图，不重画）
    {
      "id": "q18_stem_1",
      "role": "stem",              // stem | option | analysis（严格枚举）
      "src": "https://…/fig.png",  // 远程 URL 或本地相对路径
      "mime": "image/png",
      "alt": "题图",
      "width": 800, "height": 600, // 可选：原始像素尺寸
      "origin": "original",        // original | crop | redraw（本阶段只允许 original/crop，不重画）
      "verified": true             // 是否经过原图比对/人工确认（原图为 true）
    }
  ],

  "assets": [                      // 图/公式等资产登记（供下载落盘、去重、对账）
    { "id": "q18_stem_1_asset", "kind": "image", "url": "https://…/fig.png",
      "path": "storage/…/fig.png", // 落盘后本地路径（可选）
      "sha256": "…",               // 落盘后计算（可选）
      "note": "原图资产，不重画" }
  ],

  "source": {                      // 来源（文件/页码/题号）
    "file": "real01.jpg",          // 原始文件（照片/PDF）
    "page": 1,
    "question_no": 18,             // 原卷题号
    "paper_id": "2027届三校联考数学",
    "source_type": "photo",        // photo | pdf | dataset
    "note": "p1 单选题第1题"
  },

  "meta": { "has_figure": true, "force_missing_figure": false,
            "migrated_from": "questions.json", "ir_version": "1.0" }
}
```

## 2. 约束（schema 强制 / 渲染约定）

| 字段 | 约束 |
|---|---|
| `id` / `no` | 必填；`no` 用于排序与题号显示 |
| `stem.text_md` | 必填（字符串，可含 `$…$`/`$$…$$` 公式与 `\n` 分段） |
| `options` | 选择题必填，key 唯一；短选项（≤10 字）→ 4 列，长选项 → 2×2 |
| `figures[].role` | 只能 `stem` / `option` / `analysis` |
| `figures[].origin` | 本阶段只允许 `original`/`crop`；**重画（redraw）下一阶段** |
| `assets[].url` | 可远程；落盘后补 `path`+`sha256` |
| `source` | 必填含 `file`/`page`/`question_no`；`paper_id` 用于组卷标题 |
| 图缺失 | 由渲染器显示占位（虚线框「图缺失」），**不允许空白**；`meta.force_missing_figure=true` 用于测试 |

## 3. 样例

见同目录 `question_sample.json`（一题，含题干图/答案/分析/来源）。
全量迁移参考 `IR_MIGRATION_REPORT.md`。

## 4. 组卷消费约定（A/W 对齐）

- A：`_scripts/build_paper_ir.py` 读 IR → 按 `no` 排序 → 解析版（每题【答案】【分析】【详解】）+ 学生版（无答案，末尾「题号/答案」两行表）。
- W：docx 渲染器按作业卷标准（A4、边距 20/17mm、标题 15pt 居中、信息栏 10.5pt、题号「n．」全角、选项 4 列/2×2、OMML 公式、图内嵌居中、页脚「试卷第X页（共N页）」）。
- 网页卡片：读同一 IR，题干/选项/图/答案/解析完整显示，缺图显示占位。
