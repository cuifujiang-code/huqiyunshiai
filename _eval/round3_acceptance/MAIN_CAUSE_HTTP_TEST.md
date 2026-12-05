# 主因 HTTP 链路测试（eval 路径）· 2026-12-05 13:55

## 测试

- 入口：`POST /api/paper/diagnose/eval`（生产，服务令牌）
- 用例：`main_cause_http_cases.json`
  - PP002：等价 Q2 输入（分式/分母漏写）
  - PP004：等价 Q4 输入（两圆公切线/位置关系）
- 结果：`eval_http_pp002_result.json` / `eval_http_pp002_summary.json`

## 结果

| 用例 | correct | mainCause | 期望 | 结论 |
|---|---|---|---|---|
| PP002 | false | **A1** | false/A1 | ✅ |
| PP004 | false | **K1** | false/K1 | ✅ |

- 证明 eval 链路确实执行了 `applyCauseRulesV5` / `applyMainCauseRulesV5`；
- 不是自测直连 `diagnoseQuestion` 的假阳性。

## 与 WorkBuddy 线上 PP002/PP004 的关系

- 当前 HTTP 测试用的是与 PP002/PP004 “同型”的输入（分母漏写 / 位置关系）；
- WorkBuddy 的 20 题专项集本机仍未找到，无法用其原始 PP002/PP004 文本复现；
- 若 WorkBuddy 原始输入在本链路仍返回 P1/NA，说明**其输入文本/字段与同型用例不同**（例如证据里没有“分母/位置关系”等可判定片段）；需要提供原始 20 题内容，才能按“抽失分步骤→步骤类型→主因映射”改造并做 11 条有效样本单测。
- 按指令：先证明链路；链路已通过 HTTP 测试，未改规则。

## 复跑命令

```powershell
$env:PAPER_EVAL_TOKEN='<token>'
python _scripts\eval_http_pp002.py
```
