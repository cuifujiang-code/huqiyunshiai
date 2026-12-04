#!/usr/bin/env bash
# render_docx_backup.sh —— 每日备份 W pandoc 渲染器（report-docx）
# 备份：/var/teacher-api/server/office/*.py + pm2 配置；保留 14 天；失败不影响主服务。
set -euo pipefail
STAMP="$(date +%Y%m%d)"
DEST="/var/backups/teacher-api/render-docx"
mkdir -p "$DEST"
FILE="$DEST/render-docx-$STAMP.tar.gz"
tar -czf "$FILE" \
  -C /var/teacher-api/server/office . \
  -C /var/teacher-api api/paper 2>/dev/null || true
find "$DEST" -name 'render-docx-*.tar.gz' -mtime +14 -delete
echo "[backup] $(date -Is) $FILE $(du -h "$FILE" 2>/dev/null | cut -f1)"
