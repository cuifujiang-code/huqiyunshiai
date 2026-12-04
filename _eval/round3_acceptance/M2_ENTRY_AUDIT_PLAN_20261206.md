# M2 入口审计计划（2026-12-06 起 · 先审计不改）

> 原则：**审计阶段只读**，不修改任何业务代码/配置；发现问题先登记证据与复现，改与不改由你裁决。
> 审计对象：试卷工具箱对外入口 + 配图链路调用面。

## 1. 入口清单（待审计）

| 入口 | 文件/路由 | 关键风险 |
|---|---|---|
| 解析入口 | `api/paper-tools/index.js` → `POST /api/paper-tools/parse` | 图片体积/张数上限、超时、并发、错误信息泄露 |
| PDF 生成 | `POST /api/paper-tools/images-to-pdf` | 结构化 payload 校验、HTML 注入（markdown/figcaption）、渲染资源耗尽 |
| 批量/异步任务 | `server/agent/*`（agentWorker/agentTaskStore） | 任务落盘一致性、kill -9 恢复、心跳/超时、重复执行幂等 |
| 主控重绘 | `MasterCommander` + `QAAgent`/`FixerAgent` | 执行期异常是否绕过 QA、自愈上限、视觉服务宕机挂起 |
| 配图门禁/裁剪 | `figureNoiseGate` / `structuredPaper.cropFigure` | 脏图误判、裁切越界、放大/缩小异常 |
| 1:1 复刻 | `tightVisual` + `tight_visual_cv.py` | 阈值篡改、REJECT 产物泄漏、内存/CPU 峰值 |
| 标准重绘 | `standardRedraw` / `figureSpecRedraw` / 模板库 | 0 读图约束、模板断言绕过、AI 输出注入 |

## 2. 审计检查项（每项出证据）

1. **鉴权/身份**：未登录/越权身份能否调 parse/PDF；`identity` 是否可伪造（header/body）。
2. **输入边界**：超大图片（>20MB）、超多图（>N）、非图片二进制、恶意 base64、空 payload、超大 markdown。
3. **并发/资源**：并发 3 条以上是否排队；PM2 内存/CPU 峰值；单请求最长耗时与超时处理。
4. **执行期异常**：人为注入视觉服务 5xx/超时，确认立即 `need_manual`、不空转、不绕过 QA（复用 `_eval/run_p0_guard_eval.mjs` 思路）。
5. **幂等/恢复**：重复提交同任务、kill -9 后重排是否重复计费/重复执行；`attempt_count`/`max_attempts` 语义。
6. **门禁完整性**：构造脏图/裁切越界/AI 非法输出，确认 fail-closed（留白 + warning），无未验证图入卷。
7. **数据泄漏**：错误栈/路径/密钥是否出现在响应；AI 缓存目录是否可被越权读取。
8. **日志/审计**：关键事件（重绘/拒绝/留白/QA 失败）是否有可追溯日志与统计口径。

## 3. 交付物（审计报告，不改代码）

- `_eval/round3_acceptance/m2_audit/` 下：逐项结论 + 复现命令 + 截图/日志 + 风险等级（P0/P1/P2）；
- 只读证明：`git status --porcelain` 为空；审计期间无部署。

## 4. 时间

- 2026-12-06 起开始；首轮目标 1 个工作日完成入口清单 1-7 的只读审计；
- 修复排期与是否修改，等审计报告评审后由你决定。
