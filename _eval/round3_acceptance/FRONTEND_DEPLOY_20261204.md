# 前端上线记录：重建模式可见（2026-12-04）

## 1. 托管与域名

- **托管**：腾讯云 CVM `106.54.29.9` 上的 **nginx 1.24.0**（不是 Vercel；仓库里的 `vercel.json` 只是历史/维护页配置）。
- **站点根目录**：`/var/www/huqiyunshiai`
- **实际访问域名**：
  - https://huqiyunshiai.online （主域，`www` 同站）
  - `106.54.29.9` 直连同样可用
- `/api/*` 由 nginx 反代到 `127.0.0.1:3001`（teacher-api，pm2）。
- 前端构建：`npm run build`（tsc + vite）→ `dist/`。

## 2. 发布记录

- 发布时间：**2026-12-04 22:55:32 CST**（服务器时间）
- 发布内容：最新 `dist/`（含「干净原卷 PDF」Tab 的 **重建模式（重手写卷）** 开关；重建模式走 `/api/paper/render` → PDF）。
- 同时在 teacher-api 部署了 `api/paper/render.js`（`format:"pdf"` 分支，examLayoutEngine 出 PDF）与 `server/office/renderIrDocx.js`，pm2 已重启。
- 发布校验：
  - `GET https://huqiyunshiai.online/teacher/paper-tools` → **200**（SPA index 946B，非维护页）；
  - 线上 assets 包含 `重修模式（重手写卷）`/`/api/paper/render`（`TeacherPaperToolsPage-CkM8o9Ve.js`）；
  - headless Edge 登录态打开页面 → DOM 含「干净原卷 PDF」「重建模式（重手写卷）」（`ui_selfcheck.json` + `ui_paper_tools_check.png`）；
  - UI 真机：上传 real03 → 开重建模式 → 点击「重建并重写出卷 PDF」→ `/api/paper/render` **200 application/pdf**，页面提示「生成成功：数学试题_重建卷.pdf（0.23 MB）」（`ui_e2e_rebuild.json` + `ui_e2e_rebuild_check.png`）；
  - 独立 API 产物：`real03_rebuilt_prod.pdf`（225KB，`%PDF` 头）。

## 3. 回滚方式

发布前旧版本已备份：
- `index.html.bak_20261204_225532`
- `assets_prev_20261204_225532/`（旧 assets 整目录）

一键回滚脚本（服务器上）：
```bash
sudo /var/www/huqiyunshiai/ROLLBACK_20261204_225532.sh
```
脚本内容：把当前 assets 移为 `assets_new_20261204_225532`，恢复 `assets_prev_20261204_225532` 为 `assets`，恢复旧 `index.html`。
回滚后 `curl -I https://huqiyunshiai.online/` 验证 200，并强刷浏览器。

## 4. 证据文件

- `_eval/round3_acceptance/ui_selfcheck.json` / `ui_paper_tools_check.png`
- `_eval/round3_acceptance/ui_e2e_rebuild.json` / `ui_e2e_rebuild_check.png`
- `_eval/round3_acceptance/real03_rebuilt_prod.pdf`
