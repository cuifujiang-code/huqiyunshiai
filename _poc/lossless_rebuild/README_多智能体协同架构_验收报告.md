# 多智能体协同架构（Multi-Agent Orchestration）上线验收报告

时间：2026-12-02 22:40 · 生产：https://huqiyunshiai.online

---

## 一、架构升级：从单体作坊到多智能体操作系统

### 1. 数据地基

迁移 `migrations/065_agent_tasks.sql` 已在本地 PG `teacherapi` 执行：

- `agent_tasks`：task_id / owner_id / task_type / status(pending|processing|success|failed) / params_json / result_json / result_path / progress / message / trace_id / worker_id / 错误码 / 起止时间。
- `agent_data_assets`：只存通过质量闸门的 Tiptap / GGB / 报告语料，`UNIQUE(task_id,kind)` 幂等，`quality_score + audit_json` 可追溯（私有微调黄金语料池）。

### 2. 主脑 / Worker 分离

| 层 | 实现 | 行为 |
|---|---|---|
| 前台受理 | `POST /api/agent/tasks` | 只 INSERT 一条 pending 立刻返回 202 + taskId，不等待计算 |
| 任务查询 | `GET /api/agent/tasks`、`GET /api/agent/tasks/:id` | 列表 / 单任务进度，严格按 token 反查出的 owner_id 隔离 |
| 后台 Worker | 独立 PM2 进程 `agent-worker`（`agentWorkerBoot.js` → `agentWorker.js`） | PG `FOR UPDATE SKIP LOCKED` 原子认领，单进程并发 3，多 Worker 可横向扩展 |
| 自愈 | `recoverStale()` | 超过 15 分钟的 processing 自动回 pending，防进程崩溃卡死 |
| 主脑委派 | 新 Tool `Tool_SubmitAgentTask` | Agent 自己也能把长任务下发后台，不需要用户等待 |

四种任务类型并发互不干扰：`parse_document_lossless`、`draw_geometry_ggb`、`generate_study_report`、`agent_run`。

### 3. 前端

- `src/lib/agentTaskApi.ts`：下发 / 查询 / 监听封装。
- `src/components/common/AgentTaskCenter.tsx`：全站左下角常驻任务中心，2 秒轮询、进度条、终态弹窗（含质量自审清单与产物下载）。
- `/teacher/agent-tasks` 调度实况台：一键并发下发 3 任务，显示受理耗时与实时状态；已加入教师导航「任务调度台」。

---

## 二、无损解析固化为 Agent 核心工具

- 注册 `Tool_ParseDocumentLossless`（工具数 34 → **36**，线上 `/api/agent/tools` 已确认）；任何 DOCX 解析统一走 OOXML 直读 + MTEF→LaTeX 管线，路径白名单防越权。
- `lossless_engine.py` 边缘修复：
  - `rawTitle` 改为重建后的 `$LaTeX$` 完整文本，消除「且，．」空洞；
  - 新增小节标题识别（一、/（一）/考点N/专题N/第N节/知识梳理等，level=3），正文文本零丢失；
  - 修复无归属图片的重复追加（图计数 54 → 53，资产 52 张）。
- 输出严格对齐前端 Tiptap Block：`doc / heading / paragraph / mathInline / image / exampleContainer`。新增前端 `LosslessExampleNode.tsx` 并在教辅工作台注册，例题容器可编辑、可导出。
- 生产静态验收页：`https://huqiyunshiai.online/lossless_demo/acceptance.html`（697 个 KaTeX 公式、53 张配图、63 道例题）。

---

## 三、防跑偏纪律已写进代码

1. **质量大于速度**：`qualityGate.js` 对解析/GGB/报告三类产物硬校验。解析不达标直接 `QUALITY_GATE_REJECT`，不交付空壳；GGB 视觉质检 REJECT 同样硬失败。
2. **零人工兜底**：AgentRouter 全局规则 11–14 明确禁止人工点坐标/人工补公式；公式只走 MTEF/OMML，坐标只走 CV。
3. **数据资产至上**：通过自审的产物写 `agent_data_assets`；未通过者绝不入库。

权限边界严格遵守：未改动计费/Wallet/扣费，未绕过视觉质检入库，未删除任何题库数据。

---

## 四、生产真机验收（同一份《立体几何中档及培优.docx》）

### 1. 三任务受理耗时

```
agt_mx685ldt_6c6f9c69  pending  任务已下发给对应部门
agt_mx685len_732bf041  pending  任务已下发给对应部门
agt_mx685lfd_48510b14  pending  任务已下发给对应部门
前台实测受理用时：83 ms（curl 连续三次 595 ms）＜ 2 秒
```

### 2. 后台并行结果

| 任务 | 状态 | 结果 |
|---|---|---|
| 讲义无损解析 | success 100% | 63 例题 / 698 公式 / 53 图引用 / 60 小问，OLE 691/691 零失败，自审 score=1，黄金语料已入库 |
| 动态 GGB | success 100% | 3 关键帧真实落盘，规则自审 score=1；视觉模型未配置 → **禁止入库** |
| 学情报告 | success 100% | 无绑定数据时走确定性模板，未编造学情，报告 PDF 已落盘、语料已入库 |

数据库统计：`agent_tasks` success=6 / failed=1（历史失败正是质量闸门拒绝的巡检记录）；`agent_data_assets`：tiptap_lossless=2、study_report=2，quality_score=1.00。

### 3. 实况截图

- `out_orchestration/orch_01_accepted.png`：绿色提示「3 个任务全部受理，用时 83 ms；后台 3 个进行中，前台未阻塞」
- `out_orchestration/orch_03_final.png`：三条最新任务全部 success 100%，左下角任务中心常驻
- `acceptance_shot_example.png`：公式/配图/小问肉眼可核对

---

## 五、已知边界与报备

1. **视觉质检模型未配置**：生产 `.env.local` 缺 `DOUBAO_API_KEY`/`ARK_API_KEY`，`figureVisionQA` 返回 `UNAVAILABLE`。按纪律没有绕过：GGB 产物以「仅预览、禁止入库」交付。补齐火山方舟 Key 后，同一链路会自动把通过 Vision 的 GGB 模型写入语料池。
2. 历史 failed 任务保留，作为质量闸门真实生效的审计证据；未删改题库数据。
3. Worker 目前单节点并发 3；若并发量超过百人，可按 `FOR UPDATE SKIP LOCKED` 直接加 PM2 实例横向扩容，无需改代码。

---

## 六、部署清单（生产为基底 + 精准补丁）

- 迁移：`/var/teacher-api/migrations/065_agent_tasks.sql`
- 后端：`server/agent/{agentTaskStore,qualityGate,agentWorker,agentWorkerBoot,toolRegistry,AgentRouter}.js`、`server/teacher/textbook/losslessDocxParser.js`、`lossless_rebuild/lossless_engine.py`
- 生产入口：`/var/teacher-api/server.js` 仅在 Agent catch-all 内插入 tasks 分支 + 产物白名单增补 `json`，原 1000+ 行路由未动，备份 `server.js.bak_orchestration`
- 前端：`/var/www/huqiyunshiai/` assets 全量替换；验收页 `/var/www/huqiyunshiai/lossless_demo/`
- PM2：`teacher-api` 重启；新增 `agent-worker` 独立进程，已 `pm2 save`
