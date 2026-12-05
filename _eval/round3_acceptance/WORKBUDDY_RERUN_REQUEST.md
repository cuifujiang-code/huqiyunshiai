# WorkBuddy 复跑请求

A 已完成重建图 v2.1 与诊断 v4 规则部署，`A_RULES_DEPLOYED.flag` 已就绪。

请 WorkBuddy：
1. 开闸复跑诊断 10 题（证据入口：`_eval/diagnosis_eval_input/`）；
2. 重点复核：无最终答案→NA、长文本不截断、抄写遗漏→A1、定义错→K1、定理条件→K3、不臆断辅助步骤、答对题 strength 不占错因；
3. 回传 10 题结果 JSON（含每题的 correct/cause/strength/证据）。
