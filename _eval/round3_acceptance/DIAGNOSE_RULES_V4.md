# 诊断规则 v4 · 5 条补充 + strength 字段（2026-12-04）

## 1) 无最终答案 → undetermined（第 8、9 题）

- Prompt 规则：只有中间过程、未给出最终答案/结论 → `undetermined=true`（`correct="NA"`），**不判错**；evidence 写明“缺少最终答案”。
- 选项未讨论完 → `undetermined=true`，不判 P1。
- 实测 `R1_no_final_answer`：过程写到 `a5=a1+4d=2+4×3` 未算结果 → **correct=NA / mainCause=NA / undetermined=true** ✅

## 2) 长文本 JSON 截断（第 10 题）

- 动态 maxTokens（1600+输入长/1.5，2048~8192）→ 失败用 8192 重试 → 仍失败走 **分段调用**（判定字段 + 证据字段两次短输出）→ 再失败显式抛 `diagnose_json_truncated`，不静默。
- PP010（过程 1008 字 + 参考解 755 字）实测 **maxTokens=3020 成功解析**（`pp010_long_result.json`）。
- 单测 `diagnose_longtext.test.mjs`：maxTokens 提升 / 长 JSON 解析 / 截断显式报错 全通过。

## 3) 抄写/化简遗漏项 → A1（不是 P3，第 2 题）

- 移项变号、分母漏写、符号丢项等实质遗漏 → **A1 运算**；仅格式/书写不规范 → P3。
- 实测 `R3_A1_omission`（`2x=7+3` 移项错误）→ **mainCause=A1** ✅

## 4) 定义理解错 → K1；定理条件漏 → K3（第 4 题可区分）

- K1：定义本身理解错（定义域/向量夹角/奇偶性等）；K3：会用定义/定理但漏适用条件（基本不等式正数/等号、导数条件等）。
- 实测：
  - `R4a_K1_definition`（$1/x$ 在 x=0 有定义）→ **K1** ✅
  - `R4b_K3_theorem_condition`（x<0 仍用基本不等式）→ **K3**（非 K1）✅

## 5) 不得臆断辅助步骤（第 8 题）

- 先逐行复述学生步骤；evidence 每条引用原文；不得把学生引入的 $y=2x$ 当无关项、不得把递推变形当错写；证据不足 → undetermined，不判 P1。
- 实测 `R5_no_inference_aux`（学生设 $y=2x$ 消元）→ **correct=true**，未因辅助变量判错 ✅

## 6) strength 字段（答对题优势归因，不占错因）

- 新字段：`strength: {code: P1-P4/K1-K3/A1-A5, evidence: string[]} | null`，另输出 `strength_evidence: string[]`；
- 规则：答对题 `mainCause/secondaryCause=null`；优势归因写 strength（优先过程/策略 P2）；答错题 strength=null；
- 实测：
  - `R5_no_inference_aux` → correct=true, strength=P2（策略：代入消元）✅
  - `R6_strength_P2` → correct=true, strength=P2（通分变形+基本不等式，人工优势口径）✅

## 测试与证据

- 单测：`node --test testdata/diagnose_na.test.mjs testdata/diagnose_longtext.test.mjs` → **8/8 pass**
- 集成：`_eval/round3_acceptance/rules_v4_cases.json` → `rules_v4_cases_result.json`（6 条全部符合预期）
- 规则库：`_eval/round3_acceptance/diagnosis_rules_v4.json`
- 部署：teacher-api（pm2）已重启生效。
