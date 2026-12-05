# 真机 11 张复跑报告（修复后 · 2026-12-05 13:40）

- 运行环境：干净 detached worktree `E:\华祺云师AI_clean_20261205`（HEAD 7db6739）
- 证据目录：`E:\华祺云师AI\_eval\round3_acceptance\real_20261205_fixall`
- 修复：real10 重绘失败 → 原图裁切兜底；real09 完整性 pending → PDF 红框「待补」

## 逐图出图率

| 图 | 图数 | 出图 | 出图率 | 缺失 | 错图 | 未验证 | source | v1 |
|---|---:|---:|---|---:|---:|---:|---|---|
| real01 | 0 | 0 | 无图 | 0 | 0 | 0 | — | 无图 |
| real02 | 1 | 1 | 1/1 | 0 | 0 | 0 | redrawn-commander | 1/1 |
| real03 | 0 | 0 | 无图 | 0 | 0 | 0 | — | 无图 |
| real04 | 1 | 1 | 1/1 | 0 | 0 | 0 | redrawn-commander | 1/1 |
| real05 | 1 | 1 | 1/1 | 0 | 0 | 0 | redrawn-commander | 1/1 |
| real06 | 2 | 2 | 2/2 | 0 | 0 | 0 | standard-redraw | 1/2 |
| real07 | 1 | 1 | 1/1 | 0 | 0 | 0 | redrawn-commander | 1/1 |
| real08 | 1 | 1 | 1/1 | 0 | 0 | 0 | redrawn-commander | 1/1 |
| real09 | 1 | 1 | 1/1 | 0 | 0 | 0 | redrawn-commander | 1/1 |
| real10 | 2 | 2 | 2/2 | 0 | 0 | 0 | original-crop/redrawn-commander | 2/2 |
| real11 | 1 | 1 | 1/1 | 0 | 0 | 0 | redrawn-commander | 1/1 |

## 汇总（表 C）

- 内容完整：**10/11**（real09 Q7 缺 D，已红框待补）
- 手写混入：**0/11**
- 错图：**0**；缺失图：**0**；未验证：**0**
- 出图率：**11/11**（修复前 10/11）

## 修复点

- **real10 双纽线**：重绘失败时不再留白，回退原图裁切（清洗后，`original-crop`，图注「原图照录（清洗后）」），本轮 2/2 出图；若原图裁切也不可用则整卷阻断。
- **real09 Q7**：完整性 pending 在题块内插入 `[[PENDING:...]]`，PDF 渲染红色「⚠️ 待补：第 7 题缺：选项 D，请核对原卷」，不静默。

## 三张表

- `E:\华祺云师AI\_eval\round3_acceptance\real_20261205_fixall\real_accept_tables.md`（A 内容 / B 图形 / C 汇总）
- `E:\华祺云师AI\_eval\round3_acceptance\real_20261205_fixall\real_accept_tables.json`

## 遗留

- WorkBuddy 20 题专项集 / 泄漏扫描脚本不在本机仓库，未找到路径；需用户提供后执行主因线上复核。
