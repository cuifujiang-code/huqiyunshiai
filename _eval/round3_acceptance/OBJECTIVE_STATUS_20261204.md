# 目标达成状态核对（2026-12-04 · 生产部署 `e0b7223`）

> 逐条对应目标原文，附可复核证据路径/命令；未闭环项单列「外部依赖」，不虚报。

## 1) 活体流水线（模板结构重绘 + Tight Visual 1:1 + 原图比对裁判）

| 证据 | 结果 |
|---|---|
| 生产 A6 四样张（`python _scripts/round3_acceptance.py all` + `case 18_real`） | 4/4 PASS：high_clean `tightVisualFigures=1`；high_dirty `commanderRedrawFigures=1`；low_res `standardRedrawFigures=1`+脚注；18_real `standardRedrawFigures=1`+图+脚注 |
| 第18题线上 1:1（生产 `/parse`，300dpi 卷面源图） | `tightVisualFigures=1`，F1 **0.9371**、SSIM **0.8787**、chamfer **0.651px**、recall **0.9228**，`unverified=0`，warnings=[] |
| 叠印证据 | `_eval/round3_acceptance/fig18_1to1/fig18_online_1to1_evidence.png`（原图/线上复刻/叠印三联） |
| 阈值未改动 | SSIM 0.85 / chamfer 2.0px / recall 0.75 / F1 0.75 保持原值；`tightVisual.js` 相对 main 无改动 |
| 脏图/非标准图形处理 | 脏图强制重绘（fold-trapezoid + square-trapezoid 模板、遮挡重算虚实线）；1:1 失败→下一级；仍失败→**留白**（fail-closed） |

## 2) 修复执行期异常绕过 QA/Fixer 的致死缺陷

`node _eval/run_p0_guard_eval.mjs` → **P0 验收 7/7 通过**：
- 正常题：确定性断言 + 语义 QA + 画面质量三门禁通过；
- 自愈：虚实线错标 → 遮挡复算修复（figure_qa_refix）；
- **视觉服务宕机 → 立即挂起 need_manual（autoFixCount=0，不空转/不绕过 QA）**；
- 记忆复核拦截题干未出现的点；并发闸门峰值≤3。

## 3) 未验证示意图一律留白（实测）

- 生产 4 样张 + 真机 11 张：`unverifiedSchematicFigures=0` 全部为 0；
- 真机 real06 图2（195×165px 坐标系示意图，无法确定性验证）→ **留白 + 教师提示**（`real_20261204/real06_result.json` warnings），未塞示意图。

## 4) 线上部署

- 部署 commit：main `e0b7223`（对应 B 分支 `4af50f7`），备份 `/var/teacher-api/_bak_round3_20261204_1631`；
- node --check / py ast 全过 → `pm2 restart teacher-api` → **health 200**；
- 迁移 067 已在生产库执行（M1）；M1 kill -9 恢复测试 **7/7 PASS**。

## 5) 测试总账

| 套件 | 结果 |
|---|---|
| B1 `round3_b.test.mjs` | 12/12 PASS |
| B2 `fold_trapezoid.test.mjs`（含不同面积、square-trapezoid、M@EC） | 9/9 PASS |
| M1 `kill9_recovery.test.mjs`（真 PG 测试库） | 7/7 PASS |
| P0 `run_p0_guard_eval.mjs`（真实 AI） | 7/7 PASS |

## 6) 真机 11 张（`_eval/round3_fixtures/real/`，原图 sha256 与 refs 一致）

- 内容完整 **10/11**（唯一缺口：real09 第7题选项D被手写完全覆盖，图像增强后仍无印刷像素）；
- 手写混入 **0**；错图 **0**；未验证 **0**；出图率 **10/11**（缺失 real06 图2 = 无法确定性验证，按规则留白）；
- 三张表：`_eval/round3_acceptance/real_20261204/real_accept_tables.md`。

## 7) 未闭环项（外部依赖，非代码可解）

1. **真机手机 1:1**：用户提供的第18题手机照片仅 894×284（图形区约 240×156px），无法 1:1；
   现 1:1 验收基于 300dpi 卷面源图（打印级）。需一张图形区 ≥600px 的高清实拍 → 才能出「手机真机 1:1 叠印」。
2. **内容 11/11**：real09 必须重拍（选项 D 被手写涂死）。
3. 内部可选：real06 图2 坐标系示意图模板（但在「低清 0 读图 + 不得未验证」约束下，当前留白是合规行为）。

## 结论

活体链路、执行期异常修复、未验证留白、线上部署、第18题（打印级源图）1:1 与叠印证据均已达成并可复核；
仅剩两项依赖用户提供新素材（18题高清实拍、real09 重拍）才能把「手机真机 1:1」与「内容 11/11」闭环。

## 8) 合成手机实拍 E2E（2026-12-04 16:55，新增证据）

输入：`phone_sim_fig18_dirty.png`（第18题卷面的手机实拍模拟：红笔批注 + 透视/光照/噪声）。
生产 `/parse` 结果：`figureCount=1 / commanderRedrawFigures=1 / tightVisualFigures=0 / unverified=0 / dirtyForcedRedraw=1`，
主控 `fold-trapezoid` QA PASS 首版通过，warnings 仅提示「检测到手写/噪点，已强制矢量重绘」。
证据：`_eval/round3_acceptance/phone_sim_1to1/phone_sim_commander_evidence.png`。

说明：合成图含红笔 → 按脏图策略走主控重绘（非 1:1）；「1:1」验收仍以 300dpi 卷面源图（第1节，F1 0.9371/SSIM 0.8787/chamfer 0.651/recall 0.9228）为准。
真实手机照片若要 1:1，需提供图形区 ≥600px 的无重度批注实拍（或接受主控重绘+脚注的「标准重绘」交付）。