#!/bin/bash
# ============================================================
# 第二阶段 P1 体验提升 · 部署脚本
# 修复内容：
#   P1-15 AI 提供商运行时熔断降级（豆包→DeepSeek）
#   P1-10 批量拆题接入后处理质量管线
#   P1-12 状态修正收敛为单一 resolveTaskStatus
#   P1-7  浙江 admission_plans records 格式兼容
#   P1-8  stub 估算显式标记（isEstimate + warning）
#   P1-9  方案更新防丢失（先插后删）
#   +     PDF 引擎 Chromium 安装（可选）
#
# 用法（在服务器上、与 tar.gz 同目录执行）：
#   bash _deploy_p1_fixes.sh              # 只部署代码
#   INSTALL_CHROME=1 bash _deploy_p1_fixes.sh  # 部署代码 + 安装 Chromium
# ============================================================
set -u

APP_DIR="/var/teacher-api"
TAR_FILE="_temp_deploy_p1_fixes.tar.gz"
BACKUP_DIR="/home/ubuntu/_backup_p1_$(date +%Y%m%d_%H%M%S)"
FILES=(
  "server/aiCircuitBreaker.js"
  "server/doubaoClient.js"
  "server/batch/robustDecomposer.js"
  "server/batch/batchTaskStore.js"
  "server/batch/volunteerApi.js"
  "server/volunteer/zhejiang/rankScoreBridge.js"
  "server/volunteer/zhejiang/recommendEngine.js"
)

echo "=== 1/6 检查部署包 ==="
if [ ! -f "$TAR_FILE" ]; then
  echo "错误：找不到 $TAR_FILE（请先通过 OrcaTerm 上传到当前目录）"
  exit 1
fi
ls -la "$TAR_FILE"

echo "=== 2/6 备份现有文件 ==="
mkdir -p "$BACKUP_DIR"
BACKUP_OK=1
for f in "${FILES[@]}"; do
  if [ -f "$APP_DIR/$f" ]; then
    mkdir -p "$BACKUP_DIR/$(dirname "$f")"
    cp "$APP_DIR/$f" "$BACKUP_DIR/$f" || BACKUP_OK=0
  fi
done
if [ "$BACKUP_OK" -ne 1 ]; then
  echo "错误：备份失败，中止部署"
  exit 1
fi
echo "已备份到 $BACKUP_DIR"

echo "=== 3/6 解压覆盖 ==="
tar -xzf "$TAR_FILE" -C "$APP_DIR"
if [ $? -ne 0 ]; then
  echo "错误：解压失败，回滚"
  cp -r "$BACKUP_DIR/." "$APP_DIR/"
  exit 1
fi

echo "=== 4/6 语法检查 ==="
SYNTAX_OK=1
for f in "${FILES[@]}"; do
  if node --check "$APP_DIR/$f" 2>/dev/null; then
    echo "  OK  $f"
  else
    echo "  FAIL $f"
    SYNTAX_OK=0
  fi
done
if [ "$SYNTAX_OK" -ne 1 ]; then
  echo "语法检查失败，回滚到备份"
  cp -r "$BACKUP_DIR/." "$APP_DIR/"
  exit 1
fi

echo "=== 5/6 重启服务 ==="
# 清理可能残留的旧进程，避免 EADDRINUSE
sudo fuser -k 3001/tcp 2>/dev/null
sleep 2
pm2 delete teacher-api 2>/dev/null
pm2 flush teacher-api 2>/dev/null
cd "$APP_DIR" && pm2 start server.js --name teacher-api && pm2 save
sleep 5
pm2 status teacher-api

echo "=== 6/6 验证 ==="
echo "--- 6.1 健康检查 ---"
curl -s -m 10 http://127.0.0.1:3001/api/batch/health | head -c 400
echo ""
echo "--- 6.2 志愿换算 stub 显式标记（应含 isEstimate:true）---"
curl -s -m 10 -X POST http://127.0.0.1:3001/api/volunteer/zhejiang/convert \
  -H "Content-Type: application/json" \
  -d '{"score":600}' | head -c 500
echo ""

if [ "${INSTALL_CHROME:-0}" = "1" ]; then
  echo "=== 可选：安装 Chromium PDF 引擎 ==="
  cd "$APP_DIR"
  # 系统依赖（Ubuntu 24.04）
  sudo apt-get update -qq
  sudo apt-get install -y -qq libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 \
    libcups2t64 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 \
    libxrandr2 libgbm1 libasound2t64 libatspi2.0-0 libx11-6 2>/dev/null
  # 下载 Chrome 到 ~/.cache/puppeteer（puppeteer.executablePath() 会自动找到）
  npx puppeteer browsers install chrome
  pm2 restart teacher-api
  sleep 5
  echo "--- 6.3 PDF 引擎验证（应不再是 PDF_ENGINE_UNAVAILABLE）---"
  curl -s -m 30 -o /dev/null -w "HTTP %{http_code}\n" -X POST \
    http://127.0.0.1:3001/api/teacher/book/export-pdf \
    -H "Content-Type: application/json" \
    -d '{"bookId":"test","style":"k12"}'
  curl -s -m 30 -X POST http://127.0.0.1:3001/api/teacher/book/export-pdf \
    -H "Content-Type: application/json" \
    -d '{"bookId":"test","style":"k12"}' | head -c 300
  echo ""
else
  echo "提示：安装 PDF 引擎请执行  INSTALL_CHROME=1 bash _deploy_p1_fixes.sh"
fi

echo ""
echo "=== 部署完成 ==="
echo "回滚命令（如出问题）：cp -r $BACKUP_DIR/. $APP_DIR/ && pm2 restart teacher-api"
