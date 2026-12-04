# 诊断 v3：NA 规则 / 长文本防截断 / 分类规则细化（2026-12-04）

## 1) NA 规则（空/不可读答案禁止判错）

- 触发：`studentProcess` 为空、仅 `[?]`/`？`、或 OCR 后无可识别内容。
- 输出：
  - `correct: "NA"`、`mainCause: "NA"`、`secondaryCause: "NA"`
  - `undetermined: true`、`answer_unreadable: true`、`confidence: 0.1`
  - **不调用 AI 猜判**（服务端提前返回）。
- 实现：`teacher-api/server/paperTools/diagnoseService.js`（`naResult` / `isUnreadable`）；
  `evalBatchRunner.js` 空过程分支同规则。
- 单测：`teacher-api/testdata/diagnose_na.test.mjs`（空过程/不可读标记/字段齐全，4 项）+ 生产实测 `na_prod_result.json`。

## 2) 长文本防截断（PP010 1008 字过程 + 755 字参考解）

- 动态 maxTokens：`1600 + 输入总长/1.5`，夹在 2048~8192；PP010 实测 **3020 tokens**。
- JSON 解析失败 → 用 8192 tokens 重试一次；仍失败 → **显式抛错**：
  - `diagnose_json_truncated` / `diagnose_json_invalid`（含 maxTokens、输出长度），不静默。
- 单测：`teacher-api/testdata/diagnose_longtext.test.mjs`（maxTokens 提升 / 长 JSON 可解析 / 截断显式报错 / 非 JSON 报错）；
- 生产实测：`pp010_long_fixture.json`（过程 1008 / 参考解 755 / 题干 166）→ 成功解析（`pp010_long_result.json`，`maxTokens=3020`）；
- 批量入口实测：`eval_v3_na_long_result.json`（空答案 NA + PP010 长文本均 200 成功）。

## 3) 规则细化（已写入 prompt + 规则库）

| 规则 | 代码 | 反例（规则库各 2 条） |
|---|---|---|
| 抄写/化简遗漏项（如分母漏写） | **A1 运算** | 分母漏写、移项变号抄错 |
| 仅格式/书写不规范 | **P3 表达** | 漏写“解：”、跳步但可还原且结果正确 |
| 定义理解错误 | **K1 概念** | 定义域当值域、向量夹角定义混淆 |
| 定理适用条件遗漏 | **K3 定理条件** | 基本不等式未验正负/等号、洛必达未验条件 |

- 规则库：`_eval/round3_acceptance/diagnosis_rules_v3.json`
- Prompt：`diagnoseService.js` 的 `DIAG_PROMPT` 已加入上述四条硬规则。

## 4) 部署与验证

- teacher-api 已部署（pm2 restart）；
- 单测：`node --test testdata/diagnose_na.test.mjs testdata/diagnose_longtext.test.mjs` → **8/8 pass**；
- 生产 API/eval 实测通过（见上述 JSON）。

## 证据

`teacher-api/testdata/diagnose_na.test.mjs`、`diagnose_longtext.test.mjs`、`_eval/round3_acceptance/{pp010_long_fixture.json, pp010_long_result.json, na_prod_result.json, eval_v3_na_long_result.json}`、`diagnosis_rules_v3.json`。
