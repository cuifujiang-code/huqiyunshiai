# 前端上线（2026-12-04 23:12 CST）

## 1) 站点根目录

- 托管：腾讯云 CVM `106.54.29.9` · nginx 1.24.0（非 Vercel）
- 根目录：**`/var/www/huqiyunshiai`**
- 域名：**https://huqiyunshiai.online**

## 2) 备份

- 发布前旧版整站：**`/var/www/huqiyunshiai_bak_20261204_2312`**（`cp -a`，574M）
- 上一轮备份仍保留：`/var/www/huqiyunshiai_bak_20261204_2301`

## 3) 构建 / 发布

- `npx vite build`（未用 `npm run build`，绕过 tsc 历史错误）
- `rsync -a --delete` 仅用于 `assets/`（该目录只含 dist 静态文件，非 dist 目录/备份不受影响）；顶层 `rsync -a --exclude=assets`
- `nginx -t` → 成功；`systemctl reload nginx` → reloaded
- **发布时间：2026-12-04 23:12 CST**

## 4) 新 assets 哈希

- 入口 JS：**`assets/index-BBH4q_Ni.js`**
- 重建模式 chunk：`assets/TeacherPaperToolsPage-CkM8o9Ve.js`

## 5) 验收

| 项 | 结果 |
|---|---|
| `https://huqiyunshiai.online/` | 200，新 hash `index-BBH4q_Ni.js` ✅ |
| `/teacher/paper-tools` | 200，DOM 含「干净原卷 PDF」「重建模式（重手写卷）」✅ |
| 开重建模式上传 real03 | 下载 **`数学试题_重建卷.pdf`，243,426 bytes，`%PDF-`** ✅ |

## 6) 回滚

```bash
sudo rsync -a --delete /var/www/huqiyunshiai_bak_20261204_2312/assets/ /var/www/huqiyunshiai/assets/
sudo cp -a /var/www/huqiyunshiai_bak_20261204_2312/index.html /var/www/huqiyunshiai/index.html
sudo nginx -t && sudo systemctl reload nginx
```
