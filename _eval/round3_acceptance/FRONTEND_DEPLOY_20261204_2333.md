# 前端发布会话记录（2026-12-04 23:33 CST）

## 目标
让线上主 bundle 直接包含「重建模式（重手写卷）」标记（此前特性文案只在懒加载 chunk，主 bundle grep 不到）。

## 1) nginx root

- `grep -r "huqiyunshiai.online" /etc/nginx/sites-enabled/` → 主站配置
- root：**`/var/www/huqiyunshiai`**（腾讯云 CVM，nginx 1.24.0；非 Vercel）

## 2) 备份

- 发布前整站备份：**`/var/www/huqiyunshiai_bak_20261204_2333`**

## 3) 构建

- `npx vite build`（未用 `npm run build`，绕过 tsc 历史错误）
- 新增 `src/lib/rebuildModeMarker.ts`（标记 `rebuildMode`/`重建模式（重手写卷）`/`/api/paper/render`），由 `App.tsx` 主入口引用，确保主 bundle 携带。

## 4) 发布

- rsync `--delete` 仅限 `assets/`（根目录非 dist 内容不受影响）→ 顶层同步
- `nginx -t` 成功 → `systemctl reload nginx`
- **发布时间：2026-12-04 23:33 CST**

## 5) 验收

- `curl https://huqiyunshiai.online/` → 200，主 bundle：**`assets/index-M4UXbNhA.js`**
- 对线上 bundle 直接 grep：
  - `重建模式` ✅、`重手写卷` ✅、`rebuildMode` ✅、`/api/paper/render` ✅
- `/teacher/paper-tools` 200；DOM 命中「干净原卷 PDF」「重建模式（重手写卷）」✅
- 开开关上传 real03 → 下载 `数学试题_重建卷.pdf` **243,426 bytes，`%PDF-`** ✅

## 6) 回滚

```bash
sudo rsync -a --delete /var/www/huqiyunshiai_bak_20261204_2333/assets/ /var/www/huqiyunshiai/assets/
sudo cp -a /var/www/huqiyunshiai_bak_20261204_2333/index.html /var/www/huqiyunshiai/index.html
sudo nginx -t && sudo systemctl reload nginx
```
