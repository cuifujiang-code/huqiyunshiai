# 前端上线（重建模式）· 2026-12-04 23:01 CST

## 1. 站点根目录（服务器确认）

```bash
grep -r "huqiyunshiai.online" /etc/nginx/sites-enabled/
grep -nE '^[[:space:]]*root ' /etc/nginx/sites-enabled/huqiyunshiai
# root /var/www/huqiyunshiai;   (certbot 块 root /var/www/certbot)
```

- 托管：腾讯云 CVM `106.54.29.9` · **nginx 1.24.0**
- 站点根：**`/var/www/huqiyunshiai`**（不是 `/var/www/huqiyunshiai/dist`）
- 域名：**https://huqiyunshiai.online**（www 同站；IP 直连可用）
- `/api/` → `proxy_pass http://127.0.0.1:3001`（teacher-api pm2）

## 2. 备份

- 发布前旧版整站备份：**`/var/www/huqiyunshiai_bak_20261204_2301`**（574M，`cp -a`）
- 另保留上一轮的细粒度备份：`index.html.bak_20261204_225532`、`assets_prev_20261204_225532/`、`ROLLBACK_20261204_225532.sh`

## 3. 构建与发布

- 本地构建：**`npx vite build`**（按指示绕过 tsc 既有错误；构建成功 1.61s）
- 上传解包后：
  - `rsync -a --delete /tmp/frontend_new2/assets/ /var/www/huqiyunshiai/assets/`
    （**--delete 仅作用于 assets/**：该目录只含 dist 静态文件；根目录下 demo_*/assets_prev_*/ROLLBACK* 等非 dist 内容不受影响，已确认）
  - `rsync -a --exclude=assets /tmp/frontend_new2/ /var/www/huqiyunshiai/`（顶层文件无删除）
- `nginx -t` → **syntax is ok / test is successful**；`systemctl reload nginx` → **reloaded**
- **发布时间：2026-12-04 23:01 CST**（服务器时间；构建时间 23:01:45）

## 4. 新 assets 哈希

- 入口 JS：**`assets/index-BBH4q_Ni.js`**
- 重建模式页面 chunk：**`assets/TeacherPaperToolsPage-CkM8o9Ve.js`**（含「重建模式（重手写卷）」与 `/api/paper/render`）

## 5. 验收结果

| 项 | 结果 |
|---|---|
| `https://huqiyunshiai.online/` | **200**，HTML 引用新 hash `assets/index-BBH4q_Ni.js` ✅ |
| `/teacher/paper-tools` | **200**（946B SPA，非维护页） ✅ |
| PDF Tab「重建模式（重手写卷）」 | headless Edge 登录态 DOM 命中、可勾选 ✅ |
| 开开关上传 real03 → 下载 | `/api/paper/render` **200 application/pdf**；浏览器实际下载 **243,426 bytes，`%PDF-`**；页面提示「生成成功…（0.23 MB）」 ✅ |

证据：`ui_selfcheck.json`、`ui_e2e_rebuild.json`、`ui_e2e_download.json`、`ui_e2e_download_check.png`、`real03_ui_download.pdf`。

## 6. 回滚

**推荐（整站备份回滚）**：
```bash
sudo rsync -a --delete /var/www/huqiyunshiai_bak_20261204_2301/assets/ /var/www/huqiyunshiai/assets/
sudo cp -a /var/www/huqiyunshiai_bak_20261204_2301/index.html /var/www/huqiyunshiai/index.html
# 或整目录替换（停 nginx 短暂风险）：
# sudo mv /var/www/huqiyunshiai /var/www/huqiyunshiai_new_20261204_2301
# sudo mv /var/www/huqiyunshiai_bak_20261204_2301 /var/www/huqiyunshiai
sudo nginx -t && sudo systemctl reload nginx
```
回滚后强刷浏览器并验证 `curl -I https://huqiyunshiai.online/` 200。

> 自查用临时教师账号 `19900000001`（建议后续清理）。
