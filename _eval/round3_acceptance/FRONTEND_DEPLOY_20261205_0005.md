# 前端修复发布 · 多图上传竞态（2026-12-05 00:05 CST）

## 1) 源码提交

- 已提交 W 的前端修复：`src/pages/TeacherPaperToolsPage.tsx`
  - `imagesRef` 实时追加、`uploadSeqRef` 丢弃旧批次 OCR、`sourceImageNames` 指纹校验；
  - 附带 `src/pages/help/AcceptanceMapPage.tsx` 跟踪改动；
  - commit `9479b2e`。
- 工作树里的 nightly/重建证据运行产物已 **revert**，未混入提交。
- 新增主 bundle 校验标记：`sourceImageNames`（`src/lib/rebuildModeMarker.ts`，commit 随后）。

## 2) 构建与发布

- `npx vite build`（未用 `npm run build`）。
- 新主 bundle：**`assets/index-CPwnuwC-.js`**（333,879B）
- 修复 chunk：`assets/TeacherPaperToolsPage-*.js`（均含 `sourceImageNames`）
- 站点根：**`/var/www/huqiyunshiai`**（nginx 1.24.0，腾讯云）
- 备份：**`/var/www/huqiyunshiai_bak_20261205_0005`**
- 上传：tar → `/tmp/huqiyunshiai_dist/`，`rsync -a --delete --exclude-from`（保护 demo/备份/旧 assets 等非 dist 条目）
- `nginx -t` 成功 → `systemctl reload nginx`
- 发布时间：**2026-12-05 00:05:48 CST**（index.html mtime）

## 3) 线上核查

- `https://huqiyunshiai.online/` → 200，bundle `assets/index-CPwnuwC-.js`
- 主 bundle grep：`重建模式=YES`、`sourceImageNames=YES`、构建标记 `2026-12-05T00:12=YES`
- `/teacher/paper-tools` → 200

## 4) 真机验收（逐张连续选择 real01–04）

- 操作：登录态 headless Edge，逐张连续选图（模拟竞态）→ 已选 4 张 → 开重建模式 → 生成；
- **parse 事件**：`(200, images=4, questionCount=19)`，另有旧批次 `(200, images=1, q=9)` 返回但被 `uploadSeqRef` 丢弃；
- `/api/paper/render` 请求：markdown 4,969 字，题号 **1–19 连续**；
- 下载 PDF：**785,076 bytes**；
- PDF 校验（PyMuPDF）：**5 页，1–19 全部存在、无缺号** ✅
- 证据：`ui_race_accept.json`、`ui_race_check.png`、`real01_04_ui_race_rebuild.pdf`

## 5) 测试账号清理

- 删除调试账号 `13900000099`（W 调试注册）与 `19900000001`（A 自查注册）：
  - `DELETE auth_sessions 3 条`、`DELETE auth_accounts 2 条`，剩余 0；
  - 旧 token `/api/auth/me` → `{"session":null,"user":null}`（已失效）。
- `PAPER_EVAL_TOKEN`（评测服务令牌）未轮换，避免影响 WorkBuddy 评测入口；如需轮换请另行通知。

## 6) 回滚

```bash
sudo rsync -a --delete /var/www/huqiyunshiai_bak_20261205_0005/ /var/www/huqiyunshiai/
sudo nginx -t && sudo systemctl reload nginx
```
