# 作者题库 v1 导入包执行结果（2026-12-05 15:06）

## 导入包

- 路径：`E:\华祺云师AI\_eval\author_bank_staging\import.sql`（50 条）
- 图片：`E:\华祺云师AI\_eval\author_bank_staging\figures\`（37 张）
- 图片已复制到：`/var/teacher-api/uploads/author_bank/`（37 张，v1 整页图）
- 导入包 SQL 本身使用 `ON CONFLICT (id) DO NOTHING`，幂等。

## 结果

| 项 | 值 |
|---|---|
| 表总条数 | **50** |
| 有图题数 | **50** |
| 图片文件 | **37** |
| 本次执行 | `INSERT 0 0`（此前已从同一 v1 数据导入，id 冲突全部跳过；无重复） |
| 导入前备份 | `/var/backups/pre_v1_20261205_1504.dump`（434MB） |
| 备份 sha256 | `c5169ce34f535750be1e5be1af82042138a4ae4ead5dbee2fcdb1746137b5397` |

> 说明：表内数据来自同一 WorkBuddy v1 数据集（已先行导入并校正图片路径）；本次执行 v1 包按包内 `DO NOTHING` 保持 50 条不变。如需强制用包内文本覆盖，请使用 v2 的 `DO UPDATE` 规则。

## 抽样 5 条

| id | 题干片段 | 图路径 |
|---|---|---|
| CFJ-001 | 已知函数 $f(x)=ae^{x}-\ln(x+1)$… | author_bank/B01_p01_fig.png |
| CFJ-002 | （2）若函数 f(x) 存在两个极值点… | author_bank/B01_p01_fig.png |
| CFJ-003 | （3）若 m,n∈R，满足 f(m)=f(n)+1/e>0… | author_bank/B01_p02_fig.png |
| CFJ-004 | 从正方体六个面的对角线中任取两条… | author_bank/B02_p01_fig.png |
| CFJ-005 | 已知 n∈N*，记 \|A\| 为集合 A 中元素个数… | author_bank/B02_p02_fig.png |

## 回滚

```bash
sudo -u postgres pg_restore --clean --if-exists -d teacherapi \
  /var/backups/pre_v1_20261205_1504.dump
# 或仅删作者题库
sudo -u postgres psql -d teacherapi -c "DELETE FROM author_questions"
```

## v2 导入规则（已写入脚本）

- 不再 `DO NOTHING`，按 id 更新：
  `ON CONFLICT (id) DO UPDATE SET figure_path=EXCLUDED.figure_path, stem=EXCLUDED.stem, solution=EXCLUDED.solution, updated_at=now()`
- 导入脚本：`_scripts/import_author_questions.py --upsert`
- 图片仍复制到 `/var/teacher-api/uploads/author_bank/`，不删除旧图；v2 图形区图将覆盖同路径文件。
