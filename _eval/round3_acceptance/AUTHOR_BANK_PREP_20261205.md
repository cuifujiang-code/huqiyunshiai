# 作者题库落生产 · 准备与备份（2026-12-05 14:50 CST）

## 已完成（生产）

- 表 `author_questions` 已创建（`teacher-api/migrations/069_author_questions.sql`）：
  - 字段：id / source / stem / options(jsonb) / solution / review / answer / figure_path / topic / type / style_tag / content_hash / created_at / updated_at
  - 唯一：`content_hash`（部分唯一索引）；id 主键；source/topic/type/style_tag 索引
  - 当前行数：**0**
- 导入前备份：
  - `/var/backups/teacherapi_pre_author_bank_20261205_1449.dump`（434MB）
  - sha256：`beae453cdc8e936a1be35ee89a13150cc0f464fa435a73dd58afbaccf0f290e4`
- 图片目录：
  - `/var/teacher-api/uploads/author_bank/`（ubuntu 可写；不在 dist）
- 幂等导入脚本：
  - `_scripts/import_author_questions.py --sql <import.sql> --images <图片目录>`
  - staging schema 先导入（不改生产表），再 `ON CONFLICT DO NOTHING` 合并；
  - 图片 `cp -n` 不覆盖；`figure_path` 归一为 `author_bank/<basename>`；
  - 每次导入前重新 pg_dump 备份。

## 等待 WorkBuddy 交付

- `import.sql`
- 图片目录
- 本机未找到这两个文件（主仓、W 工作树、`_eval`、工作区、`/tmp`、服务器均未找到），因此**尚未导入**，无法回条数/抽样 5 条。

## 回滚方式

```bash
sudo -u postgres pg_restore --clean --if-exists -d teacherapi /var/backups/teacherapi_pre_author_bank_20261205_1449.dump
# 或仅删本次来源：
sudo -u postgres psql -d teacherapi -c "DELETE FROM author_questions WHERE source='<source>'"
```

## 下一步

请提供 `import.sql` 与图片目录路径；我执行导入后回：总条数、抽样 5 条（id/来源/题干片段/知识点/题型/图片路径）、回滚备份路径。
