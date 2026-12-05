# 作者题库落生产 · 导入报告（2026-12-05 15:05 CST）

## 结果

| 项 | 值 |
|---|---|
| 表 | `author_questions`（单版本，无 student/teacher 字段） |
| 总条数 | **50** |
| 有图题数 | **50** |
| 图片文件 | **37 个**（`/var/teacher-api/uploads/author_bank/`） |
| 幂等 | 连续导入两次：第二次新增 **0**，总数保持 **50** |
| 导入前备份 | `/var/backups/pre_author_20261205_1501.dump`（434MB） |
| 备份 sha256 | `c2ca864f5d88dcb4004ce2018134994782a098821e890758212d5fdf6700d1d4` |

## 抽样 5 条

| id | source | 题干（前 50 字） | topic | type | figure_path |
|---|---|---|---|---|---|
| CFJ-001 | B01 | 已知函数 $f(x)=ae^{x}-ln(x+1)$，a∈R… | 导数·切线 | 解答 | author_bank/B01_p01_fig.png |
| CFJ-002 | B01 | （2）若函数 f(x) 存在两个极值点… | 导数·极值点 | 解答 | author_bank/B01_p01_fig.png |
| CFJ-003 | B01 | （3）若 m,n∈R，满足 f(m)=f(n)+1/e>0… | 导数·双变量证明 | 证明 | author_bank/B01_p02_fig.png |
| CFJ-004 | B02 | 从正方体六个面的对角线中任取两条… | 立体几何·异面直线角 | 选择 | author_bank/B02_p01_fig.png |
| CFJ-005 | B02 | 已知 n∈N*，记 |A| 为集合 A 中元素个数… | 集合·新定义 | 多选 | author_bank/B02_p02_fig.png |

## 导入修正（WorkBuddy import.sql）

- 原 `import.sql` 的 `layout_json`/`figure_box` 字面量未加引号（`{...}::jsonb`、`[...]::jsonb`），直接执行语法错误；已修复为合法 JSON 字符串（62 处）。
- 原 import.sql 的 `figure_path` 与图片目录不一致；已按 `question_bank_v1.json` 的 `figure` 字段统一修正为 `author_bank/<basename>`，50 题全部有图且文件存在。
- `content_hash` 不能做全局唯一（有同题干/同图多小问），已改为非唯一索引；幂等由 `id` + `ON CONFLICT DO NOTHING` 保证。

## 回滚

```bash
sudo -u postgres pg_restore --clean --if-exists -d teacherapi \
  /var/backups/pre_author_20261205_1501.dump
# 或仅删作者题库
sudo -u postgres psql -d teacherapi -c "DELETE FROM author_questions"
```

## 产物

- `_eval/author_bank_staging/import_final.sql`（修复后导入脚本）
- `_eval/author_bank_staging/fix_figure_paths.sql`（图片路径修正）
- `_eval/round3_acceptance/author_bank_import_check.json`（最终核验）
