# 前端部署（重建模式主 bundle 可见）· 2026-12-04 23:40 CST

## 1) 站点根目录（nginx 确认）

```bash
grep -r "huqiyunshiai.online" /etc/nginx/sites-enabled/
grep -nE '^[[:space:]]*root ' /etc/nginx/sites-enabled/huqiyunshiai
```
- root：**`/var/www/huqiyunshiai`**（证书块 `/var/www/certbot`）
- 托管：腾讯云 CVM nginx 1.24.0（非 Vercel）

## 2) 构建

- `npx vite build`（不用 npm run build）
- `REBUILD_MODE_BUILD_TAG=2026-12-04T23:44+08:00` 写入主 bundle marker
- 新入口：**`assets/index-B4Kht1aU.js`**（333,851B 线上）

## 3) 上传（权限坑）

- 先传 tar 到 `/tmp/huqiyunshiai_dist.tgz`，解包 `/tmp/huqiyunshiai_dist/`
- 目标目录 **不是纯静态**（含 `assets_prev_*`、`demo_*`、`ROLLBACK*` 与备份）；因此 **不能直接全量 `--delete`**。
- 用 `rsync -a --delete --exclude-from=/tmp/rsync_exclude.txt`：
  - exclude 列表动态生成 = 根目录中所有非 dist 顶层条目（demo/备份/ROLLBACK 等）；
  - `--delete` 只清理旧 dist 的 stale assets，不删用户/演示/备份内容。

## 4) 备份与生效

- 备份：**`/var/www/huqiyunshiai_bak_20261204_2340`**（整站 `cp -a`）
- `nginx -t` 成功 → `systemctl reload nginx` → reloaded
- 发布时间：**2026-12-04 23:40:46 CST**

## 5) 线上自查

- `https://huqiyunshiai.online/` → 200，bundle：**`assets/index-B4Kht1aU.js`**
- 线上 bundle grep：`重建模式=YES`、`重手写卷=YES`、`rebuildMode=YES`、`paper/render=YES`、`2026-12-04T23:44=YES`
- `/teacher/paper-tools` → 200；DOM 命中「重建模式（重手写卷）」开关（headless Edge）
- （注入 marker 前线上为 `index-M4UXbNhA.js`，现为 `index-B4Kht1aU.js`，确认新构建已生效）

## 6) 回滚

```bash
sudo rsync -a --delete /var/www/huqiyunshiai_bak_20261204_2340/ /var/www/huqiyunshiai/
sudo nginx -t && sudo systemctl reload nginx
```
