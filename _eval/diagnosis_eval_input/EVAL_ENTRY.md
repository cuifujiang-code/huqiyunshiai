# 评测批量入口（/api/paper/diagnose/eval）

## 接口

`POST /api/paper/diagnose/eval`

- 服务令牌：Header `x-eval-token: <PAPER_EVAL_TOKEN>`（或 `Authorization: Bearer <token>`）
- 输入（JSON）：
```json
{
  "items": [
    {"id":"q1","stem":"...","standardAnswer":"...","studentProcess":"...","steps":[...],"fullScore":12}
  ]
}
```
- 限制：`items ≤ 50`；并发 ≤3；单题超时 30s；每 token/IP 30 次/分钟（超出 429 + Retry-After）。
- 输出：`{success,count,elapsedMs,results,concurrency,itemTimeoutMs,generatedAt}`，`results[i]` 为诊断 v2 结果（correct/score/fullScore/firstFailStep/dimensions/mainCause/secondaryCause/evidence/confidence/undetermined）。

## 已实测（生产）

- 无效 token → 401 `INVALID_EVAL_TOKEN`；
- 有效 token 2 题 → **HTTP 200**，`concurrency=3, itemTimeoutMs=30000`，结果含正确样例与空过程 `undetermined=true` 样例（见 `EVAL_ACCEPTANCE.json`）。

## 令牌

- 服务端环境变量：`PAPER_EVAL_TOKEN`（已写入生产 `/var/teacher-api/.env.local`，teacher-api 已重启生效）。
- 令牌值不写入仓库；请向 A 侧领取（本地 `C:\Users\Administrator\AppData\Local\Temp\paper_eval_token.txt`）。
- 变更令牌：更新服务器 `.env.local` 中 `PAPER_EVAL_TOKEN` 后 `pm2 restart teacher-api`。
