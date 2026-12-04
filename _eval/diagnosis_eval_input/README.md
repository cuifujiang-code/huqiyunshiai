# 诊断评测输入包（供 WorkBuddy）

本目录为**评测输入**，严禁包含任何标签（correct/score/error_cause/evidence 等），已通过校验脚本检查。

## 文件

| 文件 | 内容 | 条数 | 说明 |
|---|---|---|---|
| `real01_04_student_process.json` | real01–04 学生已做卷的逐题真实过程 | 19 | 答题区裁块 → VLM OCR 抽手写过程；`process_source="vlm_ocr"` |
| `diagnosis_records_dedup.json` | 线上 diagnosis_records 46 份/330 条逐题记录去重 | 13 | 真实学生答案；`process_source="diagnosis_records"` |
| `MANIFEST.json` | 字段清单、sha256、校验结果 | — | 无标签泄漏、字段齐全 |
| `diagnosis_eval_input.zip` | 上述三文件打包 | — | 交给 WorkBuddy 的直接输入 |

## 字段（两份 JSON 同构）

```json
{
  "paper_id": "2027届三校联考数学（real01-04）",
  "no": 1,
  "stem": "题干（含 LaTeX）",
  "standard_answer": "标准答案（real01-04 为模型生成参考解，非官方答案）",
  "student_process": "真实学生过程/答案（VLM OCR 或线上记录）",
  "process_source": "vlm_ocr | diagnosis_records"
}
```

## 校验

```powershell
python _scripts\validate_eval_input.py
```

会检查：可解析、非空、字段齐全、`stem/student_process` 非空、递归禁止标签 key；通过后重建 `MANIFEST.json` 与 zip。

## 说明 / 已知差异

- `real01_04` 的 `standard_answer` 由模型生成（原卷无官方答案），仅供诊断评测，需人工抽检；
- `diagnosis_records` 原始 330 条中存在大量重复与 OCR 变体，保守去重后 **13 个不同题干**（若需更多样本可放宽去重口径重跑 `_scripts/extract_diagnosis_records.py`）；
- 两份 JSON 均未带标签；标签只存在于评测系统的内部答案侧，不在本包。
