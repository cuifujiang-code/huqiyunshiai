# WorkBuddy 冻结集 v2 · 19 条主因复跑报告（2026-12-05 14:30 CST）

## 流程

1. `leakage_scan.py`（对象=当前规则/提示词）：**PASS，0 命中**；
2. frozen 哈希校验：
   - gold `gold52_v2_provisional_19.json`：**OK**；
   - blind `blind52_v2_input_19.json`：**OK**；
   - annotation pending：**OK**；
   - baseline `model_results_mc52_v2_baseline.json`：**文件缺失**（manifest 引用，未随包提供）。
3. `/api/paper/diagnose/eval` 跑 19 条（服务令牌，非自测直连）。

## 只报两项

| 指标 | 结果 | 目标 |
|---|---|---|
| **一级 K/A/P 三维度一致率** | **8/11** | ≥8/11 ✅ |
| **二级 8 码完全一致（仅诊断）** | **8/19** | 不作验收 |

## PP002 / PP004

- PP002：`false / A1` ✅
- PP004：`false / K1` ✅

## 改造说明（按指令：先证链路，再按步骤法重做）

- 首轮 eval：PP002 仍 `P1`（规则未生效）；
- 未再改阈值/关键词标签，改为**步骤法**：
  1. 抽失分步骤（学生过程/证据）；
  2. 判步骤类型（计算/概念/审题/表达/推理/策略/条件）；
  3. 映射主因（计算→A1、概念→K1、条件→K3、审题→P1、表达→P3、推理→A2、策略→P2、公式→K2）。
- 重跑后一级 8/11 达标。

## 复现

```powershell
$env:PAPER_EVAL_TOKEN='<token>'
python _scripts\eval_wb19.py
```

证据：
- `_eval/diagnosis_eval_input/wb_maincause/leakage_scan.json`
- `_eval/diagnosis_eval_input/wb_maincause/eval_wb19_result.json`
- `teacher-api/testdata/wb_maincause_step_rules.test.mjs`（11 条基集 + PP002/PP004 单测，3/3 pass）
