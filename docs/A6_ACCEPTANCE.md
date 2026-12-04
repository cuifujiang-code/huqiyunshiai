# A6 线上回归验收（三张样张）

> A5 部署完成（B 包应用 + 备份 + 重启 + 健康 200）后执行。
> 执行器：`python _scripts/round3_acceptance.py all`
> 样张：`_eval/round3_fixtures/`；证据输出：`_eval/round3_acceptance/`

## 样张与判据

| 样张 | 文件 | 内容 | 通过判据 |
|---|---|---|---|
| 高清干净 | `high_clean.png`（2180×850, 300dpi 原卷段） | 第18题题干 + 翻折图，无手写 | `tightVisualFigures >= 1` 且 `unverifiedSchematicFigures == 0` |
| 高清脏图 | `high_dirty.png`（2198×896） | 同一段 + 红笔涂鸦 + 轻微旋转/阴影（手机拍图模拟） | `commanderRedrawFigures >= 1` 且 `unverifiedSchematicFigures == 0` |
| 低清 | `low_res.png`（894×284，教师截图） | 真实低清上传样本 | `standardRedrawFigures >= 1`（B 包统计）、PDF 提示含「标准重绘」、`unverifiedSchematicFigures == 0` |

> `standardRedrawFigures` 是 B 包新增统计字段；B 包未交付前该项显示 PENDING。

## 证据要求（缺一不可）

1. `_eval/round3_acceptance/<case>_stats.json`：stats 原文 + warnings + figures 来源；
2. `_eval/round3_acceptance/<case>.pdf`：线上真实生成的 PDF；
3. `_eval/round3_acceptance/<case>_p1.png`：PDF 首页截图（人工核对图是否干净、是否有「标准重绘」脚注）；
4. 部署 commit（仓库 HEAD）与备份目录 `_bak_round3_<yyyymmdd_hhmm>`。

## 执行顺序

```bash
git fetch --tags && git checkout round3/workbuddy      # 或 merge 到 main
python _scripts/round3_acceptance.py deploy            # 读 round3_deploy_manifest.txt
python _scripts/round3_acceptance.py health
python _scripts/round3_acceptance.py case high_clean
python _scripts/round3_acceptance.py case high_dirty
python _scripts/round3_acceptance.py case low_res
```
