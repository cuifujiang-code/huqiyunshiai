# 集成与真机验收报告 · 2026-12-04（W-B2 合并版）

## 一、集成（按指定顺序）

| 步骤 | 结果 |
|---|---|
| `round3/w-b2`(c684d58/21af39e) → `round3/b` | merge commit `c53ccca`（无冲突）；B2 代码来自 W，未自写 B2 |
| 修正 `figureGeometryAssert` h 写死 | 已参数化：梯形面积 `area = 1.5·s·h`，`h = area/(1.5s)`；`ggbTextbookFigure.foldTrapezoidGeometry` 接受 `area/h`；`assert` 只校验 `h === meta.h`，**不再出现 2√3/s 写死** |
| 新增「不同面积」单测 | `fold_trapezoid.test.mjs` 新增：area=6/8 合法（h=area/(1.5s) 精确）、area=100 过大被 `validateSpec` 拒绝 |
| 测试 | B1 `round3_b.test.mjs` **12/12 PASS**；B2 `fold_trapezoid.test.mjs` **8/8 PASS**（含不同面积）；M1 `kill9_recovery.test.mjs` **7/7 PASS**（真 PG 测试库 teacrapi_m1test） |
| 合并 main | `round3/b` → main：`3745b4d`；`round3/m1` 单独合并：`31215b3`（含迁移 067） |

## 二、测试原始结论

- B1：12 PASS / 0 FAIL（低清模板命中、不可确定留白、0 读图、脚注仅一次、统计互斥、门禁防误判、禁止文件零 diff、unverified 守护）
- B2：8 PASS / 0 FAIL（几何不变量 8/8、断言全绿、非法参数 4/4 拒绝、**不同面积参数化**、t×θ 36 组虚实线与遮挡一致、渲染两图）
- M1：7 PASS / 0 FAIL（任务落盘→processing→kill -9→自动重排 attempt2→再次 kill -9→failed/WORKER_INTERRUPTED→无永久卡死）

## 三、部署（备份→校验→重启→health）

- 部署 commit：**main `ba1c20f`**（部署清单 17 个文件：A 引擎 5 + B0/B1/B2 9 + M1 agentTaskStore/agentWorker + migration 067）
- 备份：`/var/teacher-api/_bak_round3_20261204_1535/`
- `node --check`/`py ast` 全过 → `pm2 restart teacher-api` → **health 200**
- 迁移 067 已在生产库 `teacherapi` 执行：`agent_tasks` 新增 `attempt_count/max_attempts/heartbeat_at/interrupted_at/interrupt_reason` + `agent_worker_heartbeats` 表 + 索引（psql 输出 ALTER×5/UPDATE/CREATE INDEX/CREATE TABLE/CREATE INDEX）
- 回滚：备份目录覆盖回同名文件 + `pm2 restart teacher-api --update-env`；迁移 067 为幂等新增列/表（回滚可保留）

## 四、18_real 端到端（必须项）

线上 `/parse`（894×284，低清判定=源图高<400px → 标准重绘通道，0 次读图）：

```
figureCount=1  standardRedrawFigures=1  unverifiedSchematicFigures=0
warnings: 已使用「标准重绘（非原卷复刻）」，请核对图形与题干是否一致
PDF: 题干 → fold spec(area 参数) → 模板渲染 → 脚注「标准重绘（非原卷复刻），请核对」  ✅
```

验收判定：**PASS**（`standardRedrawFigures=1` + PDF 有图 + 脚注；单测不作为依据）。证据：`_eval/round3_acceptance/18_real.pdf` / `18_real_p1.png`。

## 五、回归与真机 11 张

- high_clean：`tightVisualFigures=1`、unverified=0 → **PASS**
- high_dirty：`commanderRedrawFigures=1`、unverified=0 → **PASS**
- 11 张真机（`_eval/round3_fixtures/real/`，原图 sha256 与 refs 一致）：三张表见 `real_accept_tables.md`

### 表 A · 内容完整度

| 照片 | 题号 | 题干 | 选项 | 小问 | 公式缺字 | 手写混入 |
|---|---|---|---|---|---|---|
| real01–real08, real10, real11 | 见报告 | Y | Y | Y | N | N |
| **real09** | 1–7 | Y | **N（缺 D）** | Y | **Y** | N |

### 表 B · 图形结果（本轮部署后）

| 结果 | 数量 | 明细 |
|---|---|---|
| 已交付（主控重绘） | 6 | real02 cube、real04 坐标系、real05 prism4、real08 椭圆、real10 双纽线、real11 prism3 |
| 缺失 | 5 | real06（平行六面体+图2）、real07（组合体）、real09（三棱锥图）、real10 图2 |
| 错图 | 0 | 交付图均过门禁；抽查 PDF 目视一致 |
| 未验证 | 0 | 无未验证示意图入卷 |

### 表 C · 汇总

| 门槛 | 要求 | 实际 | 判定 |
|---|---|---|---|
| 内容完整 | 11/11 | **10/11** | ❌（real09 选项 D 被手写完全遮挡，照片缺陷） |
| 手写混入 | 0 | 0/11 | ✅ |
| 错图 | 0 | 0 | ✅ |
| 未验证 | 0 | 0 | ✅ |
| 出图率 | — | **6/11** | 未达标 |

### 根因（逐条）

1. **real09 内容**：第 7 题选项 D 被密集手写演算覆盖，原 JPEG 无可用像素（OCR 原文「选项D印刷内容被遮挡，无法识别」；证据 `real_accept_tables` 目录 `real09_q7_optionD_occluded.png`）→ 需重拍。
2. **real06 图缺失**：p1_f1 平行六面体 239×216px，低清标准重绘 3 次仍被确定性断言拒绝（`漏虚化[B|D1]`，prism4 遮挡面集不适用斜棱平行六面体）；p1_f2 `shape=none`（坐标系示意图无模板）。
3. **real07 图缺失**：正方形 ADEF+梯形 ABCD 空间坐标系组合体，模板覆盖缺口；1:1 复刻 F1 0.556/SSIM 0.694 未过门禁。
4. **real09/real10 图缺失（本轮出现）**：同一部署下结论与上一轮不一致（real05 上一轮缺失本轮已出图；real09/real10 图 2 上一轮交付本轮被拒），根因是 **AI 结构/虚线判定在门禁边界抖动**，需把「1:1 漏虚线」类失败纳入模板/提示词修复，不能靠运气。

## 六、结论与待办

- 集成、测试、部署、18_real 端到端：**全部通过**；
- 真机 11 张：内容 10/11、错图 0、未验证 0、出图率 6/11 —— **未达 100% 硬门槛**，卡点全部为「模板覆盖缺口 + real09 照片遮挡 + 门禁边界抖动」，已逐条列证据与根因；
- 待办（09:00 前）：real09 重拍；平行六面体 FACES/组合体模板；把「漏虚线」类失败固化到 specRedraw 提示词/Fixer；复跑 real06/07/09/10 后出终版报告。

## 七、最终复跑（2026-12-04 16:05，部署 `_bak_round3_20261204_1555`）

本轮新增「确定性虚实线纠正」：`figureSpecRedraw` 对所有 specRedraw 路径（主控/标准重绘）按
`geometryOcclusion` 重算遮挡并把 AI 辅助线归入实/虚，保留线条不丢图；`standardRedraw` 同步内置。

- 18_real：PASS（`standardRedrawFigures=1` + PDF 有图 + 脚注）；
- high_clean：PASS（`tightVisualFigures=1`）；high_dirty：PASS（`commanderRedrawFigures=1`）；
- 真机 11 张最新结果：内容 10/11、手写混入 0、错图 0、未验证 0、**出图率 7/11**（缺失 4：real05、real06 图2、real07、real09）。

| 变化 | 说明 |
|---|---|
| real06 图 1 | 低清标准重绘（prism4，虚实线纠正后通过）→ 本轮新增出图 |
| real10 | 2/2 出图（双纽线 + prism4，主控）→ 本轮新增 1 张 |
| real05 | 直四棱柱：裁切被 25.7% 铅笔/阴影污染，1:1 F1 0.388 拒绝、主控 QA 未过 → 留白（跨轮次在门禁边界抖动） |
| real09 图 | 三棱锥：1:1 漏三条虚线被拒、主控未过 → 留白；且第 7 题选项 D 被手写完全遮挡（内容门槛唯一缺口） |
| real07 图 | 正方形 ADEF+梯形 ABCD 组合体：模板覆盖缺口 → 留白 |

**未达 100% 硬门槛的硬伤**（不粉饰）：内容 10/11（real09 照片遮挡）、出图率 7/11（模板缺口 3 张 + real05 脏裁切 1 张）。
## 八、第18题线上 1:1 验收（2026-12-04 16:15）

生产环境 `/parse`（第18题翻折图，300dpi 卷面源图）：

```
figureCount=1  tightVisualFigures=1  unverifiedSchematicFigures=0  warnings=[]
redraw: tight-visual  PASS  F1=0.9371(>=0.75)  SSIM=0.8787(>=0.85)  chamfer=0.651px(<=2.0)  recall=0.9228(>=0.75)
```

叠印证据：`_eval/round3_acceptance/fig18_1to1/fig18_online_1to1_evidence.png`（原图 / 线上复刻 / 叠印三联）。

说明：用户提供的 18 题手机照片仅 894×284（图形区约 240×156px），物理上无法做 1:1，已走「标准重绘（0 读图）+ 脚注」并 PASS；
本节的 1:1 验收基于 300dpi 卷面源图（打印级分辨率），"真机手机 1:1" 仍需一张图形区域 ≥600px 的高清实拍。
## 九、real09 内容缺口复核（16:30，增强后仍不可读）

对 real09 第 7 题区域做「红/蓝/绿手写去除 + inpaint + 2.2× 放大 + CLAHE」增强后：
选项 A.3 / B.5/2 / C.√3 清晰可读，**选项 D 位置被黑色手绘双曲线草图与演算笔迹完全覆盖，无任何印刷像素残留**。
证据：`_eval/round3_acceptance/real_20261204/real09_q7_enhanced_evidence.png`。

结论：real09 内容 11/11 无法通过任何图像增强/OCR 恢复，必须重拍该页（硬门槛唯一缺口，属外部输入）。
## 十、新增模板与最新真机复跑（16:25）

新增 `square-trapezoid` 组合体模板（正方形 ADEF ⊥ 梯形 ABCD）：`ggbTextbookFigure` 模板+参数分支、
`geometryOcclusion.FACES`、`figureSpecRedraw` prompt/validate、单测（不变量+断言+渲染）全过。
测试：B1 12/12、B2 **9/9**（新增组合体用例）。部署 `_bak_round3_20261204_1612`，health 200。

最新 11 张真机（同一部署）：

| 指标 | 旧值 | 新值 |
|---|---|---|
| 出图率 | 7/11 | **8/11**（real05/real09 恢复；real04 因提示词变更回退） |
| 缺失 | 4 | **3**（real04、real06 图2、real07） |
| 错图 | 0 | 0 |
| 未验证 | 0 | 0 |
| 内容完整 | 10/11 | 10/11（real09 选项 D 照片遮挡） |

回归：18_real PASS（standardRedraw=1+脚注）、high_clean PASS（TV=1）、high_dirty PASS（commander=1）。

结论：组合体模板已就位（单测证明几何正确），但本批 real07 的 AI 结构仍输出 `none`/不可用，未命中模板；
real04（双纽线/坐标系）因 shape 列表扩容后 AI 答案变化而回退 —— 说明「提示词变更引起的 AI 决策抖动」仍是出图率的主要方差源。
下一步优先：real04 坐标系类固定走 `shape=none+curves` 路径（不再让 AI 在模板间摇摆）。
## 十一、解析几何判定修复与最新 11 张复跑（16:35）

提示词新增确定性判定规则：
- 解析几何/坐标系/轨迹曲线 → `shape="none"` + `curves`（禁止套立体模板）；
- 「正方形××与梯形××所在平面互相垂直」→ `shape="square-trapezoid"`。

效果（同一部署 `_bak_round3_20261204_1624`，B1 12/12、B2 9/9 全过）：
- **real04 恢复出图**（双纽线/轨迹坐标系，主控重绘）；
- 最新 11 张：**出图率 9/11**（缺失仅 real06 图2、real07），错图 0、未验证 0、内容 10/11；
- real07 仍未出图：文本侧已能正确产出 `square-trapezoid`，但带图主控链路仍失败（疑似 QA 视觉对手写批注裁切判定不过），待后续查 QA 日志/放宽判据（仅针对模板重绘的「原图为手写草图」情形）。
## 十二、real07 修复：square-trapezoid 棱上分点（16:40）

根因定位：`square-trapezoid` 模板分支在早期 return 前**未解析 `extraPoints`**（M 在 EC 上），
导致 ① 顶点数校验 6≠7 ② 附加点缺坐标；同时额外线未参与遮挡重算。
修复：在该分支内先解析 `extraPoints`（edge+t / at），再统一走 `geometryOcclusion` 重算虚实线；单测新增 M@EC + 附加线用例。

效果（部署 `_bak_round3_20261204_1631`，B1 12/12、B2 9/9）：
- **real07 出图**（square-trapezoid，主控重绘，PDF 见 `real_20261204/real07_p1.png`）；
- 最新 11 张：**出图率 10/11**，缺失仅 real06 图2（195×165px 坐标系示意图），错图 0、未验证 0、
  内容 10/11（real09 选项 D 照片遮挡）、手写混入 0。

真机 11 张图形分布：commander 重绘 9 张（cube/none/prism4/square-trapezoid/pyramid3/prism3）、
标准重绘 1 张（real06 图1 prism4），无 tight-visual（真机均有手写/脏污，符合门禁预期）。