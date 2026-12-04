# 华祺云师试卷工具箱 · M2 入口审计报告（草稿 · 2026-12-06 交付候选）

> 审计员：m2-auditor（只读审计，不改业务代码/配置、不部署、不覆盖样张与既有证据、不 commit/push）
> 时间：2026-12-04 17:19:18 ~ 17:30（Asia/Shanghai，UTC+8；草稿）
> 仓库：`E:\华祺云师AI`（main）；审计开始时 HEAD = `8476a94`；审计期间用户于 17:20:01 提交 `e733fa5`（仅改 `_eval/round3_acceptance/ACCEPTANCE_RULES_20261204.md` 一个 docs 文件，**非本审计员所为**，业务代码 0 改动）。本报告代码结论以 `e733fa5` 工作树为准（与 `8476a94` 的业务代码一致）。
> **行号/结论基线**：`e733fa5`。审计快照后（17:28 起）另一并发工作流修改了 `teacher-api/server/agent/QAAgent.js`、`server/paperTools/examLayoutEngine.js`、`figureGeometryAssert.js`、`figureSpecRedraw.js`、`ggbTextbookFigure.js`，并新增未跟踪 `conicTemplates.js`（v2 版式 + conic 模板，**非本审计员所为、亦非本审计员触碰**）；经比对不改变本报告安全结论，行号偏移映射见 §4.5。
> 生产：腾讯云 106.54.29.9，`/var/teacher-api`，PM2 `teacher-api`（3001，node 20.20.2）+ `agent-worker` + `formula-latex` + `report-docx` + `geometry-dsl`。
> 只读证明：`evidence/readonly_proof.txt`。**审计核心窗口 17:19–17:31 无部署**：17:21 与 17:27 两次 `pm2 describe` 的 `restarts` 均为 362；`artifacts/` 在核心窗口内无新增（最新 mtime 16:27）。**17:34:12 另一并发工作流重启了 teacher-api**（restarts 362→365、created_at `2026-12-04T09:34:12Z`），17:39 又出现新的 `tightvis_reject_*` 产物——均**非本审计员所为**（本审计员未执行任何 pm2 变更/重绘）；新白名单探测（17:38）针对的是重启后的进程。详见 §4.6 与 `evidence/prod_system_readonly.txt`。
> **探测约束修订（2026-12-04 17:38，按主脑/用户新增约束）**：HTTP 探测仅允许白名单（`/api/batch/health`、未鉴权应 401 的受保护 GET、`OPTIONS`、`HEAD`），串行、总数 ≤10；发现未鉴权 2xx 即停并标 P0。已按此重做生产探测（6 个请求，见 §4.6）；修订前旧探测（11 个 HTTP GET，含 `/parse`、`/batch`、`/agent`、`/debug-tasks` 等白名单外路径）按新约束**仅作参考、不纳入证据**。

---

## 0. 结论摘要

### 0.1 风险统计（本报告登记项）

| 级别 | 条数 | 说明 |
|---|---|---|
| **P0** | 3 | 均为「入口级鉴权/身份」问题：① 未登录可调 `/api/ai/orchestrate`（可读题库+刷 AI）；② `/api/auth/register` 已有账号可被任意改密（账号接管）；③ 生产未配 `AUTH_TOKEN_SECRET`，token 用源码内置默认密钥签名（可伪造登录态）。**三项均非试卷工具箱独有，但直接决定工具箱入口身份是否可信。** |
| **P1** | 10 | 未验证 2D 兜底图可入卷、复用结构化结果全信任客户端 figures、裁切门禁视觉不可用 fail-open、tight-visual 终审不参与放行、`images-to-word` SSRF、版式 HTML 注入、`pdf-to-images` 同步阻塞事件循环、无请求级并发/超时、`/api/decompose-process` 生产无 secret 公开、tight-visual 超时后不掐断子进程。 |
| **P2** | 11 | 错误信息回显、NODE_ENV 未设 stack 潜在泄漏、无 per-user 限流/幂等、artifacts 留存原始裁切图、日志缺 traceId、debug 端点暴露面等。 |

> 逐条清单（含文件:行、触发条件、证据、建议）：见同目录 `M2_RISK_REGISTER.json`（总计 24 条）。

### 0.2 结论速览

- **鉴权基线**：试卷工具箱全部入口（`/api/paper-tools/*`、`/api/batch/*`、`/api/agent/*`）默认要求 Bearer；未登录 401 已由**新白名单探测**（§4.6：GET/HEAD `/api/paper-tools/paper-sizes`、`/api/paper-tools/images-to-pdf` 均 401）与**本地确定性探针**（伪造 Bearer 401、body/header 自报 userId 无效覆盖）证实 —— 这部分 **PASS**。
- **但鉴权白名单存在 6 个「无身份放行」路径**（`/api/ai/orchestrate`、`/api/decompose-process`、`/api/batch/worker`、`/api/debug-tasks`、`/api/batch/health`、`/api/agent/artifacts/*` GET）。其中 `debug-tasks`/`batch/worker` 需 `x-batch-worker-secret`（生产 `BATCH_WORKER_SECRET=SET`，系统级只读 env 检查）；`ai/orchestrate` 无任何 secret 校验；`decompose-process` 所需 `DECOMPOSE_PROCESS_SECRET` **生产未配置** → 实际公开。
- **配图门禁**：主控（MasterCommander+QA+Fixer）路径 fail-closed 成立（视觉宕机立即 `need_manual`、autoFixCount=0，引用 12/4 p0 证据）；但结构化解析主链在**主控之外**还有 **10 条绕开 commander/QA 的出图路径（其中 8 条可入 PDF/Word）**，其中「未验证 2D 兜底」与「复用客户端结构化结果」会突破“无未验证图入卷”承诺。
- **入口健壮性**：输入边界有基本上限（20 图、单图 12MB、body 100MB），但无请求级并发/超时/限流；`pdf-to-images` 用 `spawnSync` 阻塞整个 Node 事件循环；`images-to-word` 对客户端 `http(s)` 图 URL 直接 `fetch`（SSRF）。

### 0.3 最危险的 3 条「绕过 commander/QA」配图路径

1. **未验证 2D 兜底图直接入卷**（`structuredPaper.js:920-937`，干净图 + 主控/Tight Visual 均失败时；`source='redrawn'`, `redraw.unverified=true`）——无任何 QA/原图比对，却被当作正常 figure 渲染进 PDF/Word，且**不在 L0/L1/L2 脚注分级内、无脚注**。同类：`structuredPaper.js:960-976`（裁切失败兜底）、`:977-991`（DSL 兜底）。
2. **复用结构化结果完全信任客户端 figures**（`structuredPaper.js:1087-1134` + `api/paper-tools/index.js:89-131,314-407`）——客户端可自报 `source`、自报 `dataUrl`（含 `http(s)://` 外链）、伪造“已过脏图门禁”标记；`images-to-word` 会 `fetch()` 该外链（SSRF，`imageToWord.js:492-499`），`exam-layout-pdf` 把外链/未转义串拼进 `<img src>` 与 CSS（HTML/JS 注入，`examLayoutEngine.js:98-108,340-346,452`；基线为 312-318/418）。
3. **tight-visual 的“多模态终审”只记录、不参与放行**（`tightVisual.js:512-538,577`）——`accepted = 确定性像素分数 PASS`，judge 即使 REJECT 也照样返回 `accepted=true`；脏图路径（`structuredPaper.js:844-895`）又拿“可能带手写的原卷裁切图”当真值。L0 语义下可接受，但会与“原图比对 PASS/终审”的对外表述产生偏差。

---

## 1. 入口清单（对外入口 / 文件 / 鉴权 / 输入上限 / 超时 / 并发策略）

> 鉴权列：`Bearer` = 经 `server.js:76 globalIdentityGuard` 全局中间件，无有效 token 401；`public` = 在 `identityMiddleware.js:18-46` 白名单内直接放行。
> 输入上限：全局 `express.json/raw/text/urlencoded` 均为 **100MB**（`server.js:43-46`，无 route 级覆盖）。生产入口由 PM2 单进程 fork 模式承载（`ecosystem.config.cjs`，1 instance）。

### 1.1 试卷工具箱（M2 核心）

| # | 路由 / 方法 | 文件:行 | 鉴权 | 输入上限 | 超时 / 预算 | 并发策略 |
|---|---|---|---|---|---|---|
| 1 | `POST /api/paper-tools/parse` | `api/paper-tools/index.js:180-197` | Bearer（实测 401） | 图 ≤20 张（`pickImages` slice，:46-57）；单图 `base64.length ≤ 12MB*1.4≈16.8M 字符`（:79-86）；单图 base64 长度 >100 才纳入（:56）；body 100MB | 每页视觉 OCR 180s（`structuredPaper.js:588-594`）；无整请求超时；单卷重绘预算默认 12 张（`structuredPaper.js:662`）；每图主控 240s 预算 + 250s race、Tight Visual 180s race、2D 100s race | 配图串行（注释 `structuredPaper.js:657`）；主控流水线全局 `pLimit(3)`（`concurrencyGate.js:15-18`）；**parse 本身无并发闸门** |
| 2 | `POST /api/paper-tools/images-to-pdf` | `api/paper-tools/index.js:314-365` | Bearer | 同 parse + 可只传 `structured`（不限 markdown 长度）；`layout` 任意对象 | 同 parse + 逐题解析 AI 无硬超时（`attachPaidAnalysis` :139-177）+ Puppeteer `setContent` 60s（`examLayoutEngine.js:439`，基线 405） | 同上；每次 PDF 都新起 Chromium（`examLayoutEngine.js:432-435`），无实例池/无并发上限 |
| 3 | `POST /api/paper-tools/images-to-word` | `api/paper-tools/index.js:368-407` | Bearer | 同 images-to-pdf；figure `http(s)` URL 会被服务端 fetch | report-docx 服务 60s（`imageToWord.js:78-80`） | 同上 |
| 4 | `POST /api/paper-tools/exam-layout-pdf` | `api/paper-tools/index.js:220-274` | Bearer | markdown/raw_text 无长度上限（body 100MB）；`autoFigureMax` 默认 6 | 自动配图每题 180s race（`autoFigureFill.js:52-54,92-105`）；Puppeteer 同 #2 | 自动配图逐题串行，每题走主控 `pLimit(3)` |
| 5 | `POST /api/paper-tools/redraw-figure` | `api/paper-tools/index.js:589-654` | Bearer | stem/imageBase64；caption ≤120 | 主控默认墙钟 6 分钟（未传 budgetMs）；失败 422 | 主控 `pLimit(3)`；**唯一显式 fail-closed 的对外重绘入口** |
| 6 | `POST /api/paper-tools/render-html` | `api/paper-tools/index.js:200-217` | Bearer | markdown 无上限；figures 原样进 HTML | 无 | 无；返回 `text/html`（注入面） |
| 7 | `POST /api/paper-tools/pdf-to-images` | `api/paper-tools/index.js:282-311` | Bearer | PDF base64 ≥200；dpi clamp 110~220；maxPages clamp 1~20 | Python 子进程 `spawnSync timeout 300s`，**同步阻塞事件循环**（:297-299） | 无；spawnSync 期间全服阻塞 |
| 8 | `POST /api/paper-tools/explain-script` / `explain-video` | `:508-577` | Bearer | question 无上限（body 100MB） | 依赖 AI client 内部超时 | 无显式闸门 |
| 9 | `POST /api/paper-tools/explain-package` | `:463-505` | Bearer | 需 `structured`；maxQuestions ≤8 | AI 内部超时 | 无显式闸门；计费 fail-closed 扣费 |
| 10 | `POST /api/paper-tools/qrcode` | `:673-683` | Bearer | text 无上限；pixels clamp 160~800 | 无 | 无 |
| 11 | `GET /api/paper-tools/paper-sizes` | `:684-686` | Bearer（实测 401） | — | — | — |

计费/幂等（#2/#3/#9）：`paidGenerationCache.js` 以 `userId + taskId + service + 内容指纹` 做内存缓存（:76-122），同 taskId 的 PDF/Word 第二次不再扣费；缓存为**进程内 Map（TTL 30min、上限 200 条），重启即失效**（:21-24）。

### 1.2 批量拆题 batch/*（`api/batch/*.js`，经 `server.js:151-158` 注册）

| 路由 / 方法 | 文件:行 | 鉴权 | 输入上限 | 超时 / 并发 |
|---|---|---|---|---|
| `POST/GET /api/batch/upload` | `api/batch/upload.js:98-266` | Bearer（teacherId 被中间件覆盖为 token 身份） | body 100MB；`examFileBase64`/`rawText`/`imagesJson` | 解析文件无显式超时；`autoStart` 默认 true 触发 worker |
| `POST /api/batch/start` | `api/batch/start.js:6-72` | Bearer | batchId/teacherId（teacherId 被覆盖） | 单次 `startBatchProcessing` 内含僵尸 running 重置（`batchStart.js:59-100`），重复 start 有 skipped 短路 |
| `GET/POST /api/batch/progress` | `api/batch/progress.js` | Bearer + `getBatchTaskForTeacher(batchId, teacherId)` 所有权校验 | batchId+teacherId | 无 |
| `GET/DELETE /api/batch/results` | `api/batch/results.js:106-171` | Bearer；GET 用 teacherId 校验，**DELETE 无任何所有权校验**（:148-156） | taskId | 无 |
| `GET /api/batch/health` | `api/batch/health.js:5-47` | **public**（`identityMiddleware.js:20`） | — | 内部 DB/根路径探测 8s 超时 |
| `POST /api/batch/worker` | `api/batch/worker.js:68-151` | **public** + `x-batch-worker-secret`（`batchTrigger.js:13-25`；生产 secret **SET**，实测 debug 401） | body batchId；202 异步 | `waitUntil` 后台执行；`batchWorker.js:21-27` 每轮取 ≤`BATCH_ITEMS_PER_RUN`（默认 2，上限 10）个分块**串行**处理，整体预算 `BATCH_MAX_DURATION` 默认 300s（270s 即停止取新块） |
| `GET /api/batch/auto-retry` | `api/batch/auto-retry.js:6-28` | Bearer（需登录）+ 可选 `CRON_SECRET`（生产 **ABSENT** → 任意登录用户可触发） | — | 扫描卡住批次并重触发 |
| `GET /api/batch/debug` | `api/batch/debug.js` | Bearer + `x-batch-worker-secret`（生产 SET） | — | 无 |
| `GET /api/debug-tasks` | `api/debug-tasks.js:6-13` | **public** + `x-batch-worker-secret`；实测无 secret → 401（生产 SET） | — | 无 |

### 1.3 Agent 任务 / 异步 Worker 入口

| 路由 | 文件:行 | 鉴权 | 输入上限 | 超时 / 并发 |
|---|---|---|---|---|
| `POST /api/agent/run` | `server.js:436-437` | Bearer（`req.identity.id`） | instruction ≤2000 字（:403） | 无服务端超时；工具链内部超时各异 |
| `POST /api/agent/run-stream` | `server.js:413-434` | Bearer | 同上 | SSE，客户端断开即止 |
| `GET /api/agent/tools` | `server.js:354-362` | Bearer（实测 401） | — | — |
| `GET/HEAD /api/agent/artifacts/:name` | `server.js:316-352` | 全局守卫 public GET 放行，但路由层要求 identity + 文件名必须带本人 `artifactOwnerSlug` 前缀（:322-325）；≤30MB | 文件名单层、无路径穿越 | — |
| `POST /api/agent/tasks` / `GET /api/agent/tasks` / `GET /api/agent/tasks/:id` | `server.js:364-394` | Bearer；ownerId 取自 token；单任务查询带 owner 过滤（`agentTaskStore.js:137-143`） | task_type/params 任意 JSON（body 100MB）；无 task_type 白名单 | 无；**无幂等键**（重复 POST 建多条任务） |
| 后台 Worker（进程级入口，非 HTTP） | `server/agent/agentWorker.js:254-301`（PM2 `agent-worker`，独立进程；`AGENT_WORKER_INLINE` 未设） | 仅信任 PG 内任务 | — | 单进程并发默认 3（:265-279）；`FOR UPDATE SKIP LOCKED` 原子认领（`agentTaskStore.js:86-103`）；心跳 + `recoverInterrupted`（:217-270） |

### 1.4 认证 auth（`api/auth/index.js`，`server.js:149` 注册；全部 public 前缀）

| 路由 | 行 | 鉴权/风险要点 |
|---|---|---|
| `POST /api/auth/register` | :74-83 | public。**已有手机号+任意新密码会直接改密**（`authLocal.js:138-148`）→ 账号接管（P0） |
| `POST /api/auth/login` | :86-93 | public，scrypt 校验；**无失败次数限制/锁定**（暴力破解 P2） |
| `POST /api/auth/send-otp` | :96-102 | public，**响应体直接返回测试验证码**（`authLocal.js:28,199-205`） |
| `POST /api/auth/verify-otp` | :105-111 | public，固定测试码；仅返回 verified，不签发 token |
| `GET /api/auth/session` / `me` | :114-130 | 用 Bearer/token 查询会话 |
| `POST /api/auth/profile` | :133-141 | 自行校验 Bearer |
| `POST /api/auth/signout` | :144-147 | public |
| `GET /api/auth/health` | :150-156 | public，**回显 `testOtp`** |

Token 签名：`authLocal.js:26` 默认 `AUTH_TOKEN_SECRET='huaqiyunshiai_local_auth_secret_2026'`；生产 `.env/.env.local` 中该键 **ABSENT**（`evidence/prod_system_readonly.txt` 的 `ENV_PRESENCE`，系统级只读 env 检查、非 HTTP 探测）→ 实际使用源码默认值。

### 1.5 其他对外入口（非 M2 核心，仅登记鉴权状态）

| 路由组 | 文件:行 | 鉴权 |
|---|---|---|
| `GET /`、`GET /api` | `server.js:140-145` | public 健康检查 |
| `/api/diagnosis*` | `server.js:169` | Bearer |
| `/api/decompose-submit`、`/api/decompose-status`、`/api/decompose-tasks`、`/api/decompose-process` | `server.js:245-248` | 前三个 Bearer；**`decompose-process` public** + 可选 `x-decompose-process-secret`（`decomposeTrigger.js:126-130`，生产 **ABSENT** → 实际公开） |
| `POST /api/ai/orchestrate` | `server.js:256`；`api/ai/orchestrate.js` | **public，且 handler 内无任何 secret 校验**（P0） |
| `/api/teacher/*`（questions/book/handout-studio 等） | `server.js:161-242` | Bearer（book 子路由显式注册） |
| `/api/catalog/*`、`/api/student/*`、`/api/volunteer/*`、`/api/ocr/*`、`/api/handouts/*`、`/api/planning|parent` | `server.js:252-303` | Bearer（个别 GET 公开浏览见 `identityMiddleware.js:35-46`） |
| `/api/admin/*` | 由 `x-admin-token`（`RESOURCE_ADMIN_TOKEN` 生产 SET）独立鉴权 | 独立通道 |

---

## 2. 八类检查项实测结果

> 证据标注：**[实测-生产]** = 只读 GET/pm2 探测；**[实测-本地]** = `_probe_local.mjs` 进程内确定性探针（无网络/无真实 AI）；**[代码]** = 逐行审阅；**[引用]** = 本仓既有已验收证据（注明路径）。

### 2.1 检查项 1：鉴权 / 身份

**结论：部分 PASS + P0 RISK（入口级）**

| 项目 | 结果 | 证据 |
|---|---|---|
| 未登录调用箱工具入口 | **PASS**：新白名单探测（§4.6）GET/HEAD `/api/paper-tools/paper-sizes`、`GET/HEAD /api/paper-tools/images-to-pdf` 均 401 `LOGIN_REQUIRED`（受保护端点无未鉴权 2xx） | `evidence/probe_whitelist_execution_raw.json` R2-R5；`evidence/local_probe_result.json` 13-15 条 |
| 伪造 Bearer | **PASS**：401 `INVALID_TOKEN`（HMAC 验签失败，查询前返回） | 本地探针；`identityGuard.js:37-62` |
| 伪造 header/body userId | **PASS**：无 Bearer 直接 401；有 Bearer 时 `userId/teacherId/studentId` 被权威身份覆盖（`identityMiddleware.js:87-103`） | 本地探针 |
| 无身份白名单路径 | **RISK**：6 条路径 `next()` 放行且 `identity=undefined`：`/api/batch/worker`、`/api/debug-tasks`、`/api/ai/orchestrate`、`/api/decompose-process`、`/api/batch/health`、`/api/agent/artifacts/*`（GET） | 本地探针 16-21 条；`identityMiddleware.js:18-32` |
| `debug-tasks` 兜底 | **PASS**：`verifyBatchWorkerSecret` 在配置 secret 时逐字比对请求头（`batchTrigger.js:13-25`）；生产 `BATCH_WORKER_SECRET=SET`（系统级只读 env 检查）。注：旧探测曾实测 401，但该探测超出新白名单，仅作旁证、不纳证 | `evidence/prod_system_readonly.txt` ENV_PRESENCE；`batchTrigger.js:13-25`；`api/debug-tasks.js:10-12` |
| `/api/ai/orchestrate` | **P0 RISK**：public 且 handler 无 secret 校验；`orchestrateAITask('photo-search',{clientOcrText})` 会查题库并把候选/答案回传（`aiOrchestrator.js:128-212`）→ 未登录可刷 AI + 读题库内容 | `api/ai/orchestrate.js`；`server.js:256`；`identityMiddleware.js:24`（代码审阅；旧探测的 405 属白名单外，不纳证） |
| `/api/decompose-process` | **P1 RISK**：public + `DECOMPOSE_PROCESS_SECRET` 生产 ABSENT → 无凭证；可对已知 taskId 触发后台拆题（AI 成本/重跑） | `evidence/prod_system_readonly.txt` ENV_PRESENCE；`decomposeTrigger.js:126-130`；`api/decompose-process.js` |
| `/api/auth/register` 改密 | **P0 RISK**：账号已存在时无需原密码/OTP 直接更新密码并签发 token | `authLocal.js:134-148`；`api/auth/index.js:74-83` |
| `AUTH_TOKEN_SECRET` 默认值 | **P1 RISK**：生产未配 → 使用源码内置默认 HMAC key，可离线伪造任意 uid token（配合 user id 可越权） | `authLocal.js:26`；`evidence/prod_system_readonly.txt` ENV_PRESENCE |
| `send-otp` / `auth/health` 回显验证码 | **P2 RISK**：固定 `123456`（或 `AUTH_TEST_OTP`）直接返回 | `authLocal.js:28,199-205`；`api/auth/index.js:96-102,150-156` |
| 登录暴力破解 | **P2 RISK**：无失败锁定/限流 | `authLocal.js:177-196`；全局无 rate limiter |

**判定：PASS（工具箱入口本身） + P0（全局认证与公开内网通道）**

### 2.2 检查项 2：输入边界

**结论：RISK（P1 注入/SSRF；P2 重负载）**

| 用例 | 结果 | 证据 |
|---|---|---|
| 空 payload | **PASS**：parse/images-to-pdf/word 均 400 `请至少上传一张试卷图片`；redraw-figure 400 | `paper-tools/index.js:183,318,372,593` |
| 超多图 | **PASS**：`pickImages` 截断到 20 张（多余静默丢弃，不报错——见 OPEN_QUESTIONS） | `paper-tools/index.js:46-57` |
| 超大单图 | **PASS**：单图 `base64.length > 16.8M 字符` → 413 | `paper-tools/index.js:79-86` |
| 超大 body | **PASS（框架级）**：express json/raw/text 100MB，超限 413；无 route 级更大上限 | `server.js:43-46` |
| 非图片二进制/伪造 MIME | **RISK**：`detectImageMime` 默认回落 `image/jpeg`（`paper-tools/index.js:410-417`），垃圾数据仍会送视觉模型；失败仅留白告警，不崩（可接受但浪费 AI 配额） | 代码 |
| 恶意 base64（超长 / 非 base64） | **RISK**：`Buffer.from` 宽容解码，超长已在 2.2 拦截；非 base64 → sharp/OCR 失败 → 警告留白 | 代码 |
| 超大 markdown | **RISK**：`render-html` / `exam-layout-pdf` 对 markdown 无长度上限（仅 body 100MB），KaTeX 反复渲染可 CPU 放大 | `paper-tools/index.js:202,222` |
| 复用 `structured` 的 figures | **P1 RISK**：`normalizeStructuredInput` 接受任意 `data:image/*` 或 `http(s)://` dataUrl（`structuredPaper.js:1096-1124`），并可由客户端自报 `source`/`note`；无任何服务端图源校验 | 本地探针第 1/3/4 条 |
| `layout` 字段注入 | **P1 RISK**：`layout.titleColor/accentColor` 原样嵌入 `<style>`（`examLayoutEngine.js:340-346`，基线 312-318）、`footerLabel` 原样进 headerTemplate（:452，基线 418）、`fig.dataUrl` 原样进 `<img src>`（:98-108），Puppeteer 以 `--no-sandbox` + `setContent` 渲染（:432-439，基线 398-405）→ 可注入 HTML/JS（服务端渲染上下文） | 代码 |
| 客户端 `http(s)` 图 URL | **P1 RISK**：`images-to-word` 对 `http(s)` dataUrl 直接 `fetch`（15s 超时，无域白名单）（`imageToWord.js:492-499`）→ SSRF（可打内网/元数据地址） | 代码 |

**判定：RISK（P1）**

### 2.3 检查项 3：并发 / 资源

**结论：部分 PASS + P1 RISK**

| 项目 | 结果 | 证据 |
|---|---|---|
| 配图主控并发闸门 | **PASS**：本地 9 并发峰值 3（上限 3）；12/4 p0 验收峰值 3 | 本地探针第 9 条；`_eval/round3_acceptance/p0_guard_eval_20261204.json` |
| 墙钟预算 | **PASS**：`makeDeadline` 超时抛 `WALL_CLOCK_BUDGET_EXCEEDED` 并 abort 底层 signal；主控默认 6 分钟 | 本地探针第 10 条；`concurrencyGate.js:21,36-63` |
| parse/PDF/Word 的请求级并发 | **P1 RISK**：无任何限流/队列。多个已登录请求可同时触发多份 100MB body + sharp + 多轮视觉调用 + 多实例 Chromium；`ecosystem.config.cjs` 单实例、`max_memory_restart: 800M`，OOM 即重启（审计时点 restarts=362，17:34 并发重启后 365） | 代码；`ecosystem.config.cjs`；`evidence/prod_system_readonly.txt`（17:40 restarts=365 / created_at） |
| 单请求最长耗时 | **P1 RISK**：parse 无整体超时；20 页 × 180s OCR + 每图 240s 主控 → 理论可达数十分钟；Node 默认 `requestTimeout` 不约束响应时长 | `structuredPaper.js:582-604,807-823` |
| `pdf-to-images` 阻塞 | **P1 RISK**：`spawnSync('python3', …, timeout:300000)` 在请求线程同步等待，期间整个 Node 事件循环冻结（单进程 fork）→ 一条请求可拖死全站 | `paper-tools/index.js:297-299` |
| 生产内存现状 | 17:21 采样（旧系统段，非 HTTP）：teacher-api 120.5MB、agent-worker 63.4MB、geometry-dsl 111.4MB、report-docx 17MB、formula-latex 11MB；17:40 系统 used=1257MB/3723MB（available 2466MB）。空闲健康，但 Chromium 峰值未采样（禁止压测） | `evidence/prod_system_readonly.txt`（mem）；旧 17:21 采样仅作背景 |
| 视觉/渲染子进程超时 | **RISK**：`tightVisualRedraw` 在 `Promise.race` 超时后**不接收 signal、不杀子进程**（`structuredPaper.js:715-722,855-858` 未传 signal；tightVisual 内部 CV `execFile` 60s），可能留后台进程 | 代码 |

**判定：PASS（主控闸门）+ RISK（入口级 P1）**

### 2.4 检查项 4：执行期异常（视觉服务 5xx/超时 → 是否立即 need_manual、是否绕过 QA）

**结论：主控路径 PASS；解析主链 RISK（P1）**

| 场景 | 结果 | 证据 |
|---|---|---|
| 主控 figure：视觉服务不可用 | **PASS**：`checkStemFigureSemantics`/`checkFigureQuality` 异常 → QA 置 `VISUAL_SERVICE_DOWN`(fatal) → `unrecoverableIssue` → 立即 `need_manual`，`autoFixCount=0`，不空跑 5 轮 | `QAAgent.js:262-298`；`FixerAgent.js:27-40`；`MasterCommander.js:346-352`；**[引用]** `_eval/round3_acceptance/p0_guard_eval_20261204.json`（status=need_manual, autoFixCount=0, attempt=0, 3.6s）与 `_eval/golden_dataset/last_p0_guard_eval.json` |
| 执行期结构错误 | **PASS**：`EXEC_VALIDATION_FAILED` 转 Fixer 回路，跑满最多 5 次后再 critical | `MasterCommander.js:296-335,354-401` |
| Fixer 判定不可修复 | **PASS**：`unrecoverableIssue` → `need_manual`；单次 fixer 抛错不直接失败 | `MasterCommander.js:361-384`；`FixerAgent.js:73-81` |
| 主控重绘对外入口 | **PASS**：仅 `status==='success' && dataUrl` 才 200；否则 422（绝不返回未验证图） | `paper-tools/index.js:618-632` |
| 解析主链：脏图门禁视觉复核不可用 | **P1 RISK（fail-open）**：`checkCropQualityVision` 异常返回 `UNKNOWN`（`figureNoiseGate.js:202-226`），`assessFigureCrop` 仅 `REJECT` 才 needRedraw（:243-250）→ 视觉服务宕机时**干净判定继续放行**，可能把未复检的裁切图当 `original-crop` 入卷，而不是全局 `need_manual` | 代码 |
| 解析主链：视觉 5xx 的走向 | **RISK**：`specRedraw` 文本/视觉调用失败 → 重试后抛 “解析调用失败”（未命中 `looksLikeInfraFailure` 正则）→ 主控判 `critical`（非 need_manual），解析链继续降级到 tightVisual/2D；干净图最终可能落 `redrawn(unverified)` 入卷 | `MasterCommander.js:88-101,263-276,420-431`；`structuredPaper.js:807-842,920-937` |
| 12/4 p0 验收的覆盖边界 | 注：`PAPER_VISION_FORCE_DOWN=1` 只作用于 `figureVisionQA`，**不覆盖** structuredPaper 的裁切门禁（`figureNoiseGate` 直接调 vision client） | `figureVisionQA.js:16-19`；`figureNoiseGate.js:202-226` |

**判定：PASS（commander/QA 回路）+ P1 RISK（解析主链视觉故障 fail-open/降级入卷）**

### 2.5 检查项 5：幂等 / 恢复

**结论：部分 PASS，实测受限（本地无 PG）**

| 项目 | 结果 | 证据 |
|---|---|---|
| Worker 原子认领 | **PASS（代码）**：`UPDATE … WHERE id=(SELECT … FOR UPDATE SKIP LOCKED)`，`attempt_count+1` | `agentTaskStore.js:86-103` |
| kill -9 恢复语义 | **PASS（代码）+ 未实测**：`recoverInterrupted` 将死 worker 的 processing 任务：`attempt<max` → 退回 pending 重跑；否则 `failed + WORKER_INTERRUPTED + interrupt_reason`；启动顺序 pruneDeadWorkers → registerWorker → recoverInterrupted | `agentWorker.js:254-265`；`agentTaskStore.js:217-270`；**[存在测试，未执行]** `teacher-api/testdata/round3_m1/kill9_recovery.test.mjs`（需真实 PG `teacherapi_m1test` + 两次 SIGKILL；本机无 PG，生产库禁止写 → **未运行**，见 OPEN_QUESTIONS） |
| 重复提交同一 agent 任务 | **P2 RISK**：`createTask` 无幂等键/唯一约束，重复 POST = 多任务重复执行 | `agentTaskStore.js:72-83`；`server.js:364-383` |
| `attempt/max_attempts` 语义 | **P2 RISK**：普通失败走 `markFailed` 不重试；`max_attempts` 只用于中断恢复；`recoverStale`（15min 回 pending）已导出但无调用方（死代码） | `agentTaskStore.js:125-135,285-293` |
| 重复扣费（逐题解析） | **P2 RISK**：缓存为进程内 Map，重启后同 taskId 会再扣费；并发同 key 由 `inflight` 去重 | `paidGenerationCache.js:21-25,76-122` |
| 重复 start 批任务 | **PASS**：已完成/处理中/收尾/部分完成均有 skipped 短路；僵尸 running 90s 强制重置 | `batchStart.js:59-100` |
| decompose-process 重复触发 | **P2 RISK**：HTTP 触发有 3 次指数退避重试；`runDecomposeTask` 对 completed/failed 跳过，但 processing/parsed 可被重复触发 | `decomposeTrigger.js:32-123`；`decomposeProcess.js:19-26` |

**判定：PASS（核心恢复设计）+ P2 RISK（幂等/实测缺口）**

### 2.6 检查项 6：门禁完整性（脏图 / 裁切越界 / AI 非法输出 → fail-closed 留白、无未验证图入卷）

**结论：裁剪/结构校验 PASS；“无未验证图入卷”不成立（P1）**

| 子项 | 结果 | 证据 |
|---|---|---|
| 裁切越界 | **PASS**：bbox 统一 clamp 到 0~1000 且 `Math.max(0)/Math.min(width)` 双边界；区域 <12px 或 >92% 面积拒绝；`extract` 抛错 → `crop-error` 空图 | `structuredPaper.js:399-413,416-419,445-451,526-528` |
| 脏图确定性门禁 | **PASS**：彩笔比/墨迹密度/孤立噪点/混入题干文字 多维判据；异常时按脏图处理 | `figureNoiseGate.js:138-181`；`structuredPaper.js:671-684` |
| 脏图视觉门禁 | **RISK**：视觉 `UNKNOWN` 时 fail-open（见 2.4） | `figureNoiseGate.js:243-250` |
| AI 非法结构 | **PASS**：`validateSpec`（未知体/base 非法/apexAt 不在底顶点/分点 t 越界…）+ `assertFigureGeometry` 确定性断言；主控 QA 不过 → Fixer 重画 | `figureSpecRedraw.js:176-234`（当前工作树；基线 148-206）；`figureGeometryAssert.js`；本地探针第 6-8 条（8/8 标准体全绿；能抓被遮挡实线；4/4 非法结构被拦） |
| 重绘彻底失败 | **PASS**：脏图 `figure-missing` 留白 + warning（不起用未验证图）；redraw 模式同样留白 | `structuredPaper.js:943-952` |
| “无未验证图入卷” | **P1 RISK（不成立）**：干净图路径会接受 `redrawGeometry` 2D 兜底（`source='redrawn'`, `unverified=true`）与 DSL 兜底（`source='dsl'`）并渲染入卷；两者均无 QA、无原图比对，且不在 L0/L1/L2 脚注分级内 | `structuredPaper.js:920-937,960-993`；`examLayoutEngine.js:98-108`（任何 dataUrl 都渲染） |
| 复用路径 | **P2 RISK**：客户端 figures/source/note 自报可通过；旧 `original-crop` 无“已过脏图门禁”标记会被清空（这点 fail-closed 正确） | 本地探针第 1/2/3 条；`structuredPaper.js:1102-1114` |

**判定：PASS（裁切/AI 结构）+ P1 RISK（未验证兜底入卷）**

### 2.7 检查项 7：数据泄漏（错误栈 / 路径 / 密钥 / 缓存目录）

**结论：RISK（P1/P2）**

| 子项 | 结果 | 证据 |
|---|---|---|
| 响应中的错误信息 | **P2 RISK**：大量 `fail(res,500,'…'+e.message)` 回显原始异常文本（可能含上游错误、内部路径）；无堆栈（handler 内部捕获） | `paper-tools/index.js:195,272,363,405,652`；`api/batch/upload.js:262-265` |
| 未捕获异常堆栈 | **P2 RISK（潜在）**：PM2 进程实际环境下 `NODE_ENV` 未设置（ecosystem 的 `NODE_ENV:production` 未进入当前进程；`/proc/<pid>/environ` 无 NODE_ENV），Express 5 默认 development error handler 会回显 stack | `evidence/prod_system_readonly.txt` procenv/env_presence；`ecosystem.config.cjs`；`server.js` 无自定义 error handler |
| 密钥 | **P0/P1 RISK**：`AUTH_TOKEN_SECRET` 生产缺省→源码默认值；`BATCH_WORKER_SECRET`/`DOUBAO_API_KEY`/`DEEPSEEK_API_KEY`/`RESOURCE_ADMIN_TOKEN` 均 SET（值未落盘，证据只记录 SET/ABSENT） | `evidence/prod_system_readonly.txt` ENV_PRESENCE；`authLocal.js:26` |
| 硬编码 DB 默认口令 | **P2 RISK**：`PG_PASSWORD` 默认 `huqiyunshiai_db_2024`（本地 PG 仅监听 127.0.0.1，且生产 .env 未覆盖时使用） | `authLocal.js:22`；`agentTaskStore.js:22`；`memoryBank.js:24` |
| artifacts / 缓存目录 | **P2 RISK**：`/var/teacher-api/artifacts/agent` 留存 `tightvis_reject_*`（原卷裁切图 + 无标签渲染 + meta，含学生手写原图），无 TTL/属主隔离；同目录还有 commander 指标/任务 JSON。目录不在 HTTP 静态映射内，且 `/api/agent/artifacts` 有 owner 前缀校验 → **不可跨用户下载**（PASS 项），但属于本地数据留存风险 | 生产 `ls artifacts/agent`（16:18/16:27 的 reject 证据）；`tightVisual.js:551-568`；`server.js:316-330` |
| `debug-tasks` 数据面 | **PASS（生产）**：需 secret，无 secret 时 handler 回 401；返回内容含任务 result，但鉴权成立 | `api/debug-tasks.js:10-12`；`batchTrigger.js:13-25`；`evidence/prod_system_readonly.txt`（secret SET） |
| `batch/health` 公开错误 | **P2 RISK**：DB 错误消息（含 code/table）回显到公开 health | `batchHealthCheck.js:100-157` |

**判定：RISK（P0 密钥缺省 + P1/P2 回显/留存）**

### 2.8 检查项 8：日志 / 审计（关键事件可追溯性）

**结论：RISK（P2）**

| 项目 | 结果 | 证据 |
|---|---|---|
| 解析主链关键事件 | **部分 PASS**：结构化解析完成 stats、脏图门禁明细（inkLayer/cleanMode/removedArtifacts/inkRatio…）、干净图 1:1 通过/未通过、主控通过 taskId、低清标准重绘、留白 warning 均有 console 日志 | `structuredPaper.js:189-191,687-705,725-739,787-800,825-837` |
| 配图来源入卷审计 | **P2 RISK**：入卷 `source` 只体现在接口响应的 `stats`（:1069-1081）与前端；**无持久化“本卷每张图来源/门禁结论”审计记录**（无 userId/requestId 关联），事后无法从日志还原某用户某卷用了哪张 unverified 图 | `structuredPaper.js:1055-1083` |
| 请求级 trace | **P2 RISK**：paper-tools 日志无 userId/traceId；只有 redraw-figure/commander 有 taskId | `paper-tools/index.js:160,189,345` |
| 主控可观测 | **PASS**：tasks/metrics 落盘（`commander_tasks.json`、`commander_metrics.json`），包含 status/attempt/qaVerdict/logs/thoughts | `MasterCommander.js:30-31,55-70`；生产 artifacts 目录存在 |
| Worker 审计 | **PASS**：任务状态/错误码/中断原因落 PG；`agent-action-log.js` 有动作日志表 | `agentTaskStore.js:217-270`；`server/agent/agent-action-log.js` |
| 日志保留/轮转 | **P2 RISK**：PM2 日志与 artifacts 无轮转/清理策略（artifacts 已 40MB，agent 目录 9 万+字节目录项） | 生产 `du -sh artifacts` = 40M |

**判定：RISK（P2，可观测但不构成可审计闭环）**

---

## 3. 「绕过 commander / QA」的配图路径清单（重点）

> 判定口径：**绕开 MasterCommander** = 不经过 `commander.run(_execute → qaAgent.review → FixerAgent)`；**绕开 QA/Fixer** = 图不经过 `QAAgent._reviewFigure`（几何断言 + 语义 + 质量三闸）与 Fixer 回灌。
> **计数口径**：下表共 13 行 = 3 行「基准/合规路径」（B0/B10/B13）+ **10 行旁路**（B1~B8、B11、B12）；其中 **8 行（B1~B8）会把图写回试卷 PDF/Word 的 figures**，B11/B12 只影响 Agent 讲义 HTML。
> `source` 为写回 figure 的来源标记，决定脚注分级（R3/L0-L2）与 `stats` 口径。
> 入卷 = 该 figure 带 `dataUrl` 且被 `examLayoutEngine.figureHtml`/`imageToWord` 渲染进 PDF/Word。

| # | 路径 | 文件:行 | 触发条件 | source | 几何断言 | 原图比对 / 视觉 QA | 可入卷 | 风险 |
|---|---|---|---|---|---|---|---|---|
| **B0** | 主控自愈重绘（参照） | `structuredPaper.js:807-842`；`MasterCommander.js:161-179,338-401` | 脏图或 redraw 模式，未超预算 | `redrawn-commander` | ✅ `failingChecks(spec)` | ✅ 语义 + 画面质量 + 原图 | ✅（L2 系统重绘脚注） | 基准 PASS |
| **B1** | 干净图 Tight Visual 1:1 | `structuredPaper.js:709-744` | `auto` 模式 + 脏图门禁放行 + `srcW≥260` + 预算>0 + `ENABLE_TIGHT_VISUAL≠0`（生产未设=启用） | `tight-visual` | ❌（无 spec 断言，用像素分） | 部分：F1/SSIM/chamfer/aspect/recall 像素比对；多模态 judge **只记录不放行** | ✅（L0 无脚注） | **P2** |
| **B2** | 脏图 Tight Visual 1:1（主控失败后） | `structuredPaper.js:844-895`；`tightVisual.js:512-538,577` | 脏图/redraw 模式 + 主控失败 + `ENABLE_TIGHT_VISUAL≠0` | `tight-visual` | ❌ | 同上（judge 不参与放行）；真值=可能带手写的裁切图 | ✅ | **P1** |
| **B3** | 低清标准重绘（0 次读图） | `structuredPaper.js:768-801`；`standardRedraw.js:47-96` | 裁切宽 `srcW<260` 且进入重绘分支 | `standard-redraw` | ✅ `assertFigureGeometry` | ❌ 无原图、无语义 QA（设计如此，0 读图） | ✅（L1 标准重绘脚注） | **P2** |
| **B4** | 未验证 2D 兜底 | `structuredPaper.js:920-937` | **干净图** + 主控失败 + Tight Visual 失败 + `ENABLE_GGB_REPRO_FALLBACK≠1`（生产未设=关闭 GGB 专家轨） | `redrawn`（`redraw.unverified=true`） | ❌ | ❌ | ✅（**无脚注**，仅 note 不出现在 PDF） | **P1** |
| **B5** | 裁切失败后的 2D 兜底 | `structuredPaper.js:960-976` | `crop.dataUrl` 为空（no-bbox/crop-error）且非脏图 | `redrawn`（`unverified=true`） | ❌ | ❌ | ✅（无脚注） | **P1**（概率低） |
| **B6** | DSL 代码成图兜底 | `structuredPaper.js:977-991` | 上述 2D 也失败，且题干有图需求 | `dsl` | 仅 `dslRenderer` 内部 validation | ❌ | ✅（无脚注、无 unverified 标记） | **P2** |
| **B7** | 原卷 1:1 裁切 | `structuredPaper.js:955-958`；`cropFigure:416-529` | 干净图 + 门禁放行（auto 模式 tight-visual 失败也会落到这里）/ `crop` 模式 | `original-crop` | ❌（仅裁切边界 clamp） | 仅脏图门禁（确定性 + 视觉，视觉 UNKNOWN 时 fail-open） | ✅（L0 无脚注） | **P2** |
| **B8** | 复用客户端结构化结果 | `structuredPaper.js:1087-1134`；`api/paper-tools/index.js:89-131,314-407` | 请求体带 `structured`（parse 后回传是前端标准流程，也可手工构造） | 客户端自报（`original-crop`/`tight-visual`/`redrawn-commander`…） | ❌ | ❌ 全部跳过 | ✅ | **P2（自注入）+ P1（SSRF/HTML 注入放大器）** |
| **B9** | 图缺失留白 | `structuredPaper.js:751-754,799-801,943-952,992,1013-1019` | 超预算/低清不可确定/脏图全失败/全部引擎失败 | `figure-missing` | 不适用 | 不适用 | ❌（留白 + 可见 warning） | **PASS（fail-closed）** |
| **B10** | 导出前无图题自动配图 | `api/paper-tools/index.js:241-255`；`autoFigureFill.js:52-146` | `exam-layout-pdf` 且 `autoFigure!==false`，题干含“如图”且无图 | `master-commander-qa` | ✅（走主控 QA） | ✅ | ✅ 仅 QA PASS 才插；失败写卷面红色警告 | **PASS** |
| **B11** | Agent 讲义 GGB 兜底图 | `AgentRouter.js:483-519` | `/api/agent/run` 的讲义模板且无原图 | 内嵌 HTML，无 source | ❌ | 仅 `checkGgbStructureSanity`（等价画面质量 QA，非几何断言）；REJECT/异常 → 不放图 | ❌ 入 PDF 的是讲义 | **P2**（非试卷工具箱） |
| **B12** | Agent 讲义原图 CV 轨 | `AgentRouter.js:441-473` | 题库原题带图 + CV 提点成功 | `Tool_CleanAndOverlay` 输出 | ❌ | ❌（原图清洗+辅助线，1:1 原图） | ❌ 入讲义 | **P2** |
| **B13** | 对外 `redraw-figure` | `api/paper-tools/index.js:589-654` | 前端单图重绘 | `master-commander` | ✅ | ✅ | 仅 success 才返回；否则 422 | **PASS** |

### 3.1 直接调用 `specRedraw` / 绘图引擎的点（逐点核对）

| 调用点 | 文件:行 | 是否有后续 QA | 说明 |
|---|---|---|---|
| MasterCommander figure 执行 | `MasterCommander.js:161-179` | ✅ 同任务内 `qaAgent.review`（:338-401） | 唯一“执行+QA”组合入口 |
| FixerAgent 重画 | `FixerAgent.js:149-160` | ✅ 重画后主控再次 review | 在 commander 循环内 |
| standardRedraw | `standardRedraw.js:56-83` | ❌（仅几何断言） | = B3 低清通道 |
| structuredPaper（历史直调） | `structuredPaper.js:16`（import） | — | **已无调用点，属死 import**（注释 :804-806 说明已移除；建议清理，非本次改码） |
| geometryRedraw（2D） | `structuredPaper.js:920-937,960-976` | ❌ | = B4/B5 |
| dslRenderer | `structuredPaper.js:977-991`；`dslRenderer` | 仅渲染校验 | = B6 |

### 3.2 与「L0/L1/L2 脚注分级」的对照（引用 `FOOTNOTE_GRADING_20261204.md` / `ACCEPTANCE_RULES_20261204.md` R3）

- L0（`original-crop`/`tight-visual`）无脚注：**B1/B2/B7 符合**；但 B2 的“原图比对”只认确定性像素分，judge 可 REJECT，与“1:1 过原图比对”的语义存在偏差（建议在报告/对外文案中保留这一限定）。
- L1（`standard-redraw`）→ 标准重绘脚注：**B3 符合**。
- L2（`redrawn-commander`/expert-redraw）→ 系统重绘脚注：**B0 符合**。
- **分级外**：B4/B5（`redrawn`）、B6（`dsl`）不属于 L0/L1/L2，`examLayoutEngine` 只对 `footnote` 字段渲染，故这三种图**既无分级脚注也无“未验证”提示**，只加 `第X题图` 图注（`examLayoutEngine.js:100-101` 仅对 `/^redrawn/` 加图注）。这是与“三级互斥、无未验证图入卷”目标最直接的缺口。

---

## 4. 只读证明与复现

### 4.1 只读证明

- **审计员写入范围**：仅 `_eval/round3_acceptance/m2_audit/`（未跟踪新目录）；未改任何业务代码/配置、未 commit/push、未部署、未覆盖样张与既有证据。
- **审计快照（17:27:15）**：`git status --porcelain` 仅有 `?? _eval/round3_acceptance/m2_audit/` 与 `?? _eval/round3_acceptance/layout_v2_20261205/`（后者由并发验收工作创建，非本审计员）；`git diff --stat` 为空（无已跟踪改动）。审计开始时 `git status --porcelain` 为空。
- **审计快照之后的并发业务改动（17:28 起，非本审计员）**：`QAAgent.js`、`examLayoutEngine.js`、`figureGeometryAssert.js`、`figureSpecRedraw.js`、`ggbTextbookFigure.js` 被另一工作流修改，新增未跟踪 `conicTemplates.js`；当前 `git diff --stat` 见 `evidence/readonly_proof.txt`。上述改动为版式 v2 与 conic 模板（QAAgent 仅扩 conic 分支、几何断言/渲染新增 conic 支持），不改变本报告安全结论。
- **生产无部署（核心窗口）/ 并发重启（窗口后）**：审计核心窗口 17:19–17:31 内两次 pm2 `restarts` 均为 362、`artifacts/` 无新增（最新 16:27）；**17:34:12 另一并发工作流重启 teacher-api（restarts 362→365，created_at 09:34:12Z）并在 17:39 产生新 `tightvis_reject_*`**——**非本审计员所为**（本审计员未执行 pm2 变更、未触发任何重绘）；新白名单探测（17:38）针对重启后的进程，仍返回预期的 401/200（见 §4.6）。
- 证据：`evidence/readonly_proof.txt`、`evidence/final_status_snapshot.txt`。

### 4.2 复现命令（只读/本地）

```powershell
# 本地确定性探针（进程内函数调用，非 HTTP；无网络、无真实 AI）
cd E:\华祺云师AI\teacher-api
node ..\_eval\round3_acceptance\m2_audit\evidence\_probe_local.mjs

# ★ 新白名单约束下的生产 HTTP 探测（串行 6 请求，见 §4.6 与 evidence/probe_whitelist_execution_raw.json）
python _eval\round3_acceptance\m2_audit\evidence\_probe_whitelist_serial.py

# 【仅作参考、不纳入证据，超出新白名单】修订前旧生产探测脚本
# python _eval\round3_acceptance\m2_audit\evidence\_probe_prod_readonly.py

# 既有 P0 守卫验收（真实 AI，勿在生产跑；结果已冻结）
# node _eval/run_p0_guard_eval.mjs
# 引用结果：_eval/round3_acceptance/p0_guard_eval_20261204.json

# M1 kill -9 恢复测试（需本地 PG teacherapi_m1test，本次未执行）
# $env:PG_DATABASE='teacherapi_m1test'; $env:AGENT_TEST_MODE='1'
# node teacher-api/testdata/round3_m1/kill9_recovery.test.mjs
```

### 4.3 证据索引（`_eval/round3_acceptance/m2_audit/evidence/`）

| 文件 | 内容 |
|---|---|
| **`probe_whitelist_execution_raw.json` / `probe_whitelist_execution_console.txt`** | **新约束下的生产 HTTP 探测原始输出**：串行 6 请求（方法/URL/状态码/耗时/停止标记），见 §4.6 |
| **`_probe_whitelist_serial.py`** | 白名单串行探测脚本（仅 GET/HEAD/OPTIONS，无 body、无鉴权头，含停止规则） |
| `local_probe_result.json` / `local_probe_console.txt` | 本地 21 项确定性探针（进程内函数调用，非 HTTP：身份/白名单/几何断言/spec 校验/并发闸门/记忆复核/复用绕过） |
| `_probe_local.mjs` | 本地探针源码（不含任何密钥值） |
| 【参考，不纳证】`prod_probe_readonly.txt` / `prod_probe_console_redacted.txt` | 修订前旧生产探测（11 个 HTTP GET，含 `/parse`、`/batch`、`/agent`、`/debug-tasks` 等**超出新白名单**；仅作背景参考、不纳入证据；密钥已脱敏） |
| 【参考，不纳证】`_probe_prod_readonly.py` | 旧探测脚本（同上，超出新白名单） |
| `prod_ssh_baseline.txt` / `prod_ssh_process.txt` / `prod_proc_env_keys.txt` | 早期 SSH/进程/环境（仅键名）**系统级只读**采集，非 HTTP 探测（保留作背景） |
| **`prod_system_readonly.txt` / `_probe_system_readonly.py`** | **系统级只读证据（非 HTTP）**：pm2 状态/restarts/created_at（17:40）、端口 3001、内存、artifacts、`.env` 键 SET/ABSENT（值脱敏）、`/proc` 键名 |
| `readonly_proof.txt` / `final_status_snapshot.txt` | git 只读证明 + HEAD/并发改动/并发重启说明 + 会话快照 |
| `M2_RISK_REGISTER.json` | 24 条风险逐条登记（id/级别/类别/文件:行/触发/证据/建议/实测方式），供修复排期 |
| **引用** `_eval/round3_acceptance/p0_guard_eval_20261204.json` | 视觉宕机 → `need_manual`/`autoFixCount=0`；并发峰值 3；几何断言 8/8 |
| **引用** `teacher-api/testdata/round3_m1/kill9_recovery.test.mjs` | kill -9 恢复语义与断言（本次未执行，原因见 OPEN_QUESTIONS） |
| **引用** `_eval/round3_acceptance/FOOTNOTE_GRADING_20261204.md`、`ACCEPTANCE_RULES_20261204.md` | L0/L1/L2 脚注分级、R1-R4 验收规则 |

### 4.4 审计局限

1. **未对生产做任何 POST**（遵守“生产只读 + 新白名单”约束）：`/api/ai/orchestrate`、`/api/decompose-process` 的“无鉴权可实际利用”结论来自**代码审阅**（handler 无 secret 校验 + 白名单放行），未构造任何 POST/业务调用（避免刷 AI/写状态）；旧探测中的 405/401 均属白名单外，只作参考、不纳证。
2. **未跑真实 AI 重绘/解析**（禁止触发重绘类重任务）：门禁结论来自代码审阅 + 12/4 已冻结的 p0 验收结果 + 本地确定性探针。
3. **kill -9 恢复测试未执行**：本机无 PostgreSQL；测试脚本要求 `TRUNCATE agent_tasks` 等写操作，生产库禁止写。
4. 生产内存/CPU 峰值未采样（未压测）；仅记录空闲基线。
5. 审计期间有并发提交（`e733fa5`）与并发目录写入（`layout_v2_20261205`），均非本审计员所为，已在只读证明中标注。
6. **行号漂移**：报告行号基线为 `e733fa5`；审计快照后另一工作流修改了 5 个被引用文件（v2 版式 + conic 模板），且 17:44 起出现并发 merge 冲突（UU，详见 §4.5 提示），当前工作树行号处于变动中；行号映射以基线为准（§4.5）。安全结论所依赖的代码语义（fail-closed、图片 URL 拼接、SSRF fetch 等）在冲突前版本逐点复核仍然存在。

### 4.5 行号对照：基线 `e733fa5` → 当前工作树（并发改动后）

| 报告引用点 | 基线行号 | 当前工作树行号 | 说明 |
|---|---|---|---|
| `examLayoutEngine.js` `figureHtml` / 未转义 `<img src>` | 98-108 | **98-108** | 未偏移（改动都发生在 145 行之后）；未转义拼接仍在 |
| `examLayoutEngine.js` `--paper-title/accent` 未转义 CSS 注入 | 312-318 | **340-346** | 版式 v2 在 :145 附近 +27 行导致后移 |
| `examLayoutEngine.js` Puppeteer `--no-sandbox` + `setContent` | 398-405 | **432-439** | 同上（后移约 34 行） |
| `examLayoutEngine.js` `footerTemplate` 直插 `footerLabel` | 418 | **452** | 同上 |
| `QAAgent.js` figure 三闸（`_reviewFigure`） | 218-300 | **219-301**（约 +1） | 仅 :243 条件扩为 `|| spec.conic || spec.conicMeta`，三闸顺序/ fail-closed 不变 |
| `figureSpecRedraw.js` `validateSpec` | 148-206 | **176-234**（约 +28） | 新增 conic 参数校验分支（更严） |
| `figureSpecRedraw.js` `specRedraw` | 212-286 | **249-323**（约 +37） | 同上 |
| `figureGeometryAssert.js` | 文件级引用 | 文件级引用 | 新增 `assertConicSpec`（+66 行），原 8 种标准体断言不变；本地探针重跑仍 8/8 全绿 |
| `ggbTextbookFigure.js` | 文件级引用 | 文件级引用 | 新增 conic 渲染能力（+101 行），未改动标准体模板；`standardRedraw` 的模板+断言主路径不变 |
| 其余被引用文件 | — | 未变 | `structuredPaper.js`/`tightVisual.js`/`figureNoiseGate.js`/`imageToWord.js`/`server.js`/`identityMiddleware.js`/`agentTaskStore.js`/`standardRedraw.js` 等均未被并发改动 |

> 注：本地探针已在 17:23（基线）与 17:29（并发改动后）各跑一次，均为 **21/21 PASS**；`evidence/local_probe_result.json` 为最新一次（17:29，当前工作树）。

> ⚠️ **仓库状态提示（2026-12-04 17:44 记录）**：审计快照后并发工作流持续写入，截至 17:44 工作区已出现**并发 git merge 冲突**（`UU`：`figureGeometryAssert.js`、`figureSpecRedraw.js`、`ggbTextbookFigure.js`、`testdata/round3_b2/fold_default.png`；另有多个 staged 新增/修改，均**非本审计员所为**）。因此「当前工作树行号」处于变动中、仅供参考；**报告权威基线仍是 `e733fa5`**，行号以基线为准、按上表映射。本审计员交付物只写 `_eval/round3_acceptance/m2_audit/`，未参与该 merge。

### 4.6 探测白名单与执行记录（2026-12-04 修订约束 · 逐请求清单）

**约束**：静态审计为主；HTTP 探测仅允许 `/api/batch/health`、未鉴权应 401 的受保护 GET、`OPTIONS`、`HEAD`；串行、总数 ≤10；发现未鉴权 2xx 立即停止并标 P0。

**执行方式**：2026-12-04 17:38:27（Asia/Shanghai），从生产机 `127.0.0.1:3001` 本地串行发出（curl 单请求逐个等待完成，无并发/无 body/无鉴权头）。原始输出：`evidence/probe_whitelist_execution_raw.json`、`evidence/probe_whitelist_execution_console.txt`。

> **执行时点背景（重要，如实记录）**：该探测发出前约 4 分钟（17:34:12），另一并发工作流重启过 teacher-api（pm2 restarts 362→365，`created_at=2026-12-04T09:34:12Z`），因此本次探测针对**重启后的进程**；401/204/200 结果与代码预期一致。该重启与 17:39 新产生的 `tightvis_reject_*` 产物均**非本审计员所为**（证据：`evidence/prod_system_readonly.txt` 的 pm2/artifacts 段）。

| # | 方法 | URL | 状态码 | curl 耗时(s) | 期望 | 结果 |
|---|---|---|---|---|---|---|
| R1 | OPTIONS | `/api/batch/health` | 204 | 0.0015 | CORS 预检 204 | 符合（白名单允许的 OPTIONS） |
| R2 | HEAD | `/api/paper-tools/paper-sizes` | 401 | 0.0015 | 受保护 HEAD 应 401 | 符合 |
| R3 | GET | `/api/paper-tools/paper-sizes` | 401 | 0.0025 | 受保护 GET 应 401 | 符合 |
| R4 | GET | `/api/paper-tools/images-to-pdf` | 401 | 0.0026 | 受保护 GET 应 401 | 符合 |
| R5 | HEAD | `/api/paper-tools/images-to-pdf` | 401 | 0.0020 | 受保护 HEAD 应 401 | 符合 |
| R6 | GET | `/api/batch/health` | 200 | 0.0478 | 白名单公开健康检查 200 | 符合（显式白名单的公开健康检查） |

- **总请求数**：**6（≤10）**；**全部串行**；**是否触发停止**：**否**（无任何受保护端点出现未鉴权 2xx）。
- **2xx 说明**：本次仅两处 2xx —— R1 `OPTIONS` 预检 204 与 R6 `GET /api/batch/health` 200，均为约束第 1 条**显式白名单允许**的项；**受保护端点全部 401，未出现未鉴权 2xx**，故不触发“停止并标 P0”规则。若主脑要求对“未鉴权 2xx”字面从严（即把 health/OPTIONS 也计入），请裁决（见 OPEN_QUESTIONS Q16）。
- **旧探测（修订前，超出新白名单，仅作参考、不纳入证据）**：`prod_probe_readonly.txt` 中 11 个 HTTP GET —— `GET /api`、`GET /api/paper-tools/paper-sizes`、`GET /api/paper-tools/parse`、`GET /api/agent/tools`、`GET /api/agent/tasks`、`GET /api/batch/health`、`GET /api/batch/worker`、`GET /api/ai/orchestrate`、`GET /api/decompose-process`、`GET /api/debug-tasks`、`GET /api/batch/results`。其中 `/parse`、`/batch`、`/agent` 属新约束明令禁止的路径；全部 11 个请求**不再作为证据**，报告中涉及生产行为结论改以「代码审阅 + 新白名单 6 请求」为准（`/api/batch/health` 200 的结论两者一致）。
- **非 HTTP 的系统级只读采集**（不受 HTTP 白名单约束）：`pm2 describe/jlist`、`ss`、`free`、`ls/du artifacts`、`.env` 键存在性（只记 SET/ABSENT）、`/proc/<pid>/environ`（仅键名，脱敏）——均无写操作；见 `prod_ssh_*` 与 `prod_proc_env_keys.txt`。
- **本地确定性探针**（`_probe_local.mjs`）为进程内函数调用（stub req/res、纯计算），**不属于 HTTP 探测**，不受请求数限制。

---

## 5. 建议（供主脑裁决，本次不改码）

> 只列“若修复”最小改动方向，不代表已批准实施。

1. **P0 止血（入口鉴权）**：`/api/ai/orchestrate` 加独立 secret 或从白名单移除；`/api/decompose-process` 生产补 `DECOMPOSE_PROCESS_SECRET`；`AUTH_TOKEN_SECRET` 强制生产配置（缺失拒绝启动，参考 `resourceRoute.assertAdminToken` 模式）；`auth/register` 已有账号禁止改密（改用登录/重置口令流程）。
2. **P1 配图 fail-closed**：B4/B5/B6 三条兜底路径改为 `source='figure-missing'` 留白（或至少强制 `unverified` 脚注并计入 stats/告警）；B2 把多模态 judge REJECT 纳入不放行；脏图门禁视觉 `UNKNOWN` 时按 `needRedraw` 处理（fail-closed）。
3. **P1 复用校验**：`normalizeStructuredInput` 对 `source` 做服务端白名单并禁止 `http(s)://` figure URL；`images-to-word` 只接受 `data:image/*` 或同源受控存储 URL（禁 SSRF）；`examLayoutEngine` 对 `dataUrl`/`layout` 颜色/`footerLabel` 做属性转义/白名单。
4. **P1 资源**：`pdf-to-images` 改 `execFile` 异步或加全局并发锁；parse/PDF 增加每用户并发与整体超时。
5. **P2 可观测/幂等**：paper-tools 日志补 userId/requestId + “入卷图 source 审计”落盘；agent 任务加业务幂等键；artifacts 增加 TTL/属主目录。

---

## 6. 待裁决问题

见同目录 `OPEN_QUESTIONS.md`。
