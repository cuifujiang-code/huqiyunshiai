# 任务看板后端 API（供 W 页面）

## 接口

`GET /api/paper-tools/agent-board`

- 鉴权：与现有 `/api/paper-tools/*` 一致（需要登录态 token；未带 token 返回 `LOGIN_REQUIRED`）。
- 返回（每个智能体三字段）：

```json
{
  "ok": true,
  "available": true,
  "generatedAt": "2026-12-04T12:05:00.000Z",
  "agents": [
    {
      "agentId": "a0000000-0000-4000-8000-000000009999",
      "running": 0,          // ★ 运行中（pending + processing）
      "failed": 0,           // ★ 失败（最近 24h failed 数）
      "recentMetrics": {     // ★ 最近指标（最近 24h）
        "successLast24h": 0,
        "totalLast24h": 0,
        "successRate": null,        // 百分比，如 92.5；无样本时 null
        "avgDurationSec": null,     // 成功任务平均耗时（秒）
        "lastActivity": "2026-12-02T16:22:13.147Z",
        "byTaskType": { "agent_run": 6, "draw_geometry_ggb": 19 }
      }
    }
  ]
}
```

数据库不可用时：`{ "ok": false, "available": false, "agents": [], "error": "..." }`（HTTP 200，页面可显示降级状态）。

## 数据源与实现

- 数据源：`agent_tasks`（PostgreSQL）。
- 实现：`teacher-api/server/agent/agentBoard.js`（`getAgentBoard()`），路由挂在 `teacher-api/api/paper-tools/index.js`。
- 指标口径：running=当前 pending+processing；failed=近 24h failed；recentMetrics=近 24h success/total/successRate/avgDurationSec/lastActivity/byTaskType。
- 已部署到生产（pm2 `teacher-api` 已重启）；生产 DB 实测 `available:true`，返回两个智能体记录（字段齐全）。

## W 页面接入建议

- 轮询间隔 ≥30s（`Cache-Control: no-store`）。
- 页面列：智能体 / 运行中 / 失败 / 最近成功率 / 平均耗时 / 最近活动。
- 未登录或无数据时展示“暂无运行数据”，不要报错。
