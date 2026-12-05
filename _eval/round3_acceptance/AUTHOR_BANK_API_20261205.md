# 作者题库只读 API（最小）· 2026-12-05

## 接口

- `GET /api/author-bank/questions?topic=&type=&q=&page=`
  - 每页 20 条；返回 `page/pageSize/total/totalPages/items`
  - `q` 仅模糊匹配题干；`topic`/`type` 精确匹配
- `GET /api/author-bank/questions/:id`
  - 返回题干/选项/解法/点评/答案/图路径/图 URL
- 鉴权：`globalIdentityGuard` 要求登录用户；未登录 401；写请求 405（管理员写接口未开放）
- 图为可直接打开的 URL：`https://huqiyunshiai.online/uploads/author_bank/<file>`

## 返回字段

`id/source/stem/options/solution/review/answer/figure_path/topic/type/style_tag/content_hash/created_at/updated_at` + `figure_url`。

## 图片映射

- nginx：`location /uploads/ { alias /var/teacher-api/uploads/; }`（已加，原配置备份）
- Express 兜底：`app.use('/uploads', express.static('/var/teacher-api/uploads'))`
- 图片仍存 `/var/teacher-api/uploads/author_bank/`，不进 dist。

## 生产验证（2026-12-05 15:15）

| 用例 | 结果 |
|---|---|
| 未登录列表 | **401** |
| 登录列表 | **200**，total=50，page=1/pageSize=20/totalPages=3 |
| 筛选 `topic=导数·切线&type=解答` | **200**，total=1 |
| 详情 CFJ-001 | **200**，含 figure_url `https://huqiyunshiai.online/uploads/author_bank/B01_p01_fig.png` |
| 不存在 id | **404** |
| 写请求 | **405**（只读） |
| 图片 URL | **200 image/png 260617 bytes** |

## 代码

- `teacher-api/server/authorBankRoute.js`
- `teacher-api/server.js`（注册路由 + `/uploads` 静态兜底）
- 已部署 `/var/teacher-api` 并 `pm2 restart teacher-api`；日志 `Loaded: author-bank`。

## 未做

- 管理员写接口（按需求先只做读）；
- 全文/知识点搜索优化、排序可配置。
