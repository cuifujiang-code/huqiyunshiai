# 机器验收报告（Round 3 · B 包合并版）· 2026-12-04

> 分支：`round3/b`（worktree `E:\华祺云师AI-b`，基于 main `95d8d1b`，含 WorkBuddy B2 `round3/w-b2` 合并）
> 机器验收执行：线上真实 `paper-tools` parse → PDF（非本地桩）

## 0. 硬约束声明（逐条可验证）

| 约束 | 状态 | 证据 |
|---|---|---|
| SSIM 0.85 / chamfer 2.0 / F1 0.75 / recall 0.75 **不下调** | ✅ 未改 | `tightVisual.js` 相对 main 零 diff（`git diff main..HEAD -- teacher-api/server/paperTools/tightVisual.js` 为空） |
| 低清标准重绘 **0 次读图** | ✅ | `standardRedraw()` 签名不接收 imageBase64；低清分支在 MasterCommander 之前直接 return；`unit_b1.txt` NEW-3/B1-4 断言 |
| 未验证示意图永不入卷 | ✅ | 4 样张 `unverifiedSchematicFigures=0`；B1 档 B 留白 + 提示「请上传清晰原图」 |
| 禁止文件零改动 | ✅ | 相对 merge-base `95d8d1b`：tightVisual / tight_visual_cv / figure_clean / MasterCommander / QAAgent / FixerAgent / .gitignore / DEPLOY.md **diff 全空** |
| 每步单独 commit | ✅ | B0 `277000e`(+evidence `06961d4`)、B1 `14f828a`(+evidence `a03596c`)、B2 合入 `c53ccca`、整合修复 `0bf1519`/`755bc6b`、版式 `1c1d…`（见 `git log --oneline`） |
| 部署走备份 → node --check → pm2 restart → health 200 | ✅ | 备份目录 `_bak_round3_20261204_1433 / 1439 / 1449 / 1503 / 1506 / 1508 / 1510`，每次 deploy 输出 health OK |

## 1. 四样张机器验收（全 PASS）

| 样张 | 判定 | 关键结果 |
|---|---|---|
| **high_clean**（A4 整页干净卷） | ✅ PASS | `figureCount=1, tightVisualFigures=1, unverified=0`；PDF 内为矢量 1:1 复刻 |
| **high_dirty**（A4 整页 + 红笔涂鸦） | ✅ PASS | `commanderRedrawFigures=1, unverified=0`；主控走 fold-trapezoid 模板重绘并过 QA |
| **low_res**（700×990 低清页） | ✅ PASS | `standardRedrawFigures=1, unverified=0`；PDF 含「标准重绘（非原卷复刻），请核对」脚注；低清图元 174×156px，全程 0 次读图 |
| **18_real**（用户真题照片 894×284） | ✅ PASS | `figureCount=1, unverified=0`（低清/单图，出图并留警示；不做 1:1 承诺） |

证据目录：`_eval/round3_acceptance/b2_20261204/`（每例 stats 原文 + PDF + 首页截图 + 单测原始输出）。
版式：按 `_eval/refs/reference-paper.docx` 对齐 —— A4 单栏、左右 19mm、上下 16/25mm、标题居中 16pt、图形上限 42mm 黑白线稿。

## 2. 单测（原 14 条 + 新增 4 条）

- B1 清单 1-6 + 守护 12-14 + 新增 4 条：**12/12 PASS**（`unit_b1.txt`）
  - 低清模板命中 / 不可确定留白 / 空题干拒绝 / 非法图片不影响（0 读图）/ 脚注仅一次 / 统计互斥 / 干净图不误判 / 裁切文字行识别 / fold 模板不变量 / 禁止文件零 diff / unverified 守护
- B2 清单 7-11 + t×θ 扫描 + 渲染：**7/7 PASS**（`unit_b2.txt`）
  - 折叠梯形几何不变量 8/8、断言全绿、非法参数 4/4 拒绝、36 组虚实线遮挡重算一致、真实遮挡样本存在、两幅渲染成功

## 3. 本轮修复摘要（B0/B1/B2 收口）

1. **B0**：figureNoiseGate 像素级重构（图形笔画/文字笔画/残留噪点分离，被清洗掉的压缩噪点不计脏）；裁切清洗自检回退 light；干净图 auto 先走 1:1；REJECT 带 F1/SSIM/chamfer/recall 明细。
2. **B1**：`standardRedraw.js`（0 读图，模板+几何断言）；低清三档；`standardRedrawFigures` 互斥；`.fig-footnote`；低清分支前置于主控。
3. **B2（WorkBuddy）+ 整合**：fold-trapezoid 模板（Rodrigues 折起 + 遮挡重算）、与原卷印刷图对齐（A 参考点、A1A/A1C/A1D 实线、AB/AD 折前轮廓虚线）、AI 标签归一化（A_1→A1）、几何断言与测试集成。

## 4. 待办 / 依赖（如实报告）

1. **夜间 10 张实拍批处理**：目前只有 1 张真实照片（18_real），需要再提供 **9 张**真实手机实拍卷面（不同题/光照/角度），才能出「10 张批处理真机结果」；
2. **第 18 题真机 1:1 叠印证据**：需要一张**高分辨率**（图形区域 ≥600px）的 18 题手机实拍；现有 894×284 照片只能走标准重绘（非 1:1），PDF 已带脚注，不会冒充 1:1；
3. B 分支待用户确认后合并回 main（`round3/b` 已 push，`--force-with-lease` 历史见分支）。

## 5. 复现命令

```powershell
cd E:\华祺云师AI-b
python _scripts\round3_acceptance.py deploy      # 备份+校验+重启+health
python _scripts\round3_acceptance.py all         # 三样张
python _scripts\round3_acceptance.py case 18_real
cd teacher-api
node --env-file=../.env --env-file=../.env.local testdata/round3_b.test.mjs
node --env-file=../.env --env-file=../.env.local testdata/round3_b2/fold_trapezoid.test.mjs
```
