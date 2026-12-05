# WorkBuddy 复跑请求（v2.1 final）

A 已完成重建图 v2.1 最终验收、夜间新测试集接入、agent-board 指标，并部署后端。

请 WorkBuddy 开闸复跑诊断 10 题：
1. 无最终答案 → correct=NA / cause=NA / answer_unreadable=true，禁止判错；
2. 长文本 JSON 截断 → 动态 maxTokens / 分段，失败显式报错；
3. 抄写/化简遗漏项 → A1，不归 P3；
4. 定义理解错 → K1；定理条件漏 → K3；
5. 不臆断学生辅助步骤：先逐行复述，证据不足 → NA，不判 P1；
6. 答对题优势归因进 strength，不占错因。

入口：`_eval/diagnosis_eval_input/`；回传 10 题结果 JSON（correct/cause/strength/证据）。
