#!/bin/bash
# ============================================================
# 第一阶段 P0 止血修复（7 项）— 部署脚本
# 在腾讯云服务器上执行（lighthouse@106.54.29.9）
# ============================================================
#
# 修复清单：
#   P0-1 教辅规划模块跨项目导入 → 拷贝 server/planning/ 进 teacher-api
#   P0-2 批量拆题 results 路由注册（Express + Vercel 双入口）
#   P0-3 markItemProcessing/markItemFailed 错误处理（Worker 不崩）
#   P0-4 PDF 导出端点统一（book/export-pdf ↔ books/export-pdf）+ Chromium 探活降级
#   P0-5 题目版本快照补全字段（options/知识点/难度/LaTeX/标签）
#   P0-6 decomposeTrigger 指数退避重试 + 失败标记
#   P0-7 missingAnswer 不被智能重组清空
#
# 用法：上传 _temp_deploy_p0_fixes.tar.gz 与本脚本到服务器任意目录，
#       bash _deploy_p0_fixes.sh

set -e

PROJECT_DIR="/var/teacher-api"
PACKAGE_NAME="_temp_deploy_p0_fixes.tar.gz"
BACKUP_DIR="/var/teacher-api/_backup_p0_$(date +%Y%m%d_%H%M%S)"

FILES="
server/planningEngine.js
server/planning/planningPrompts.js
server/planning/planningEnrichment.js
server/planning/planningDatabaseReport.js
server/planning/planningReportsService.js
server/planning/planningTargetResolve.js
server/planning/planningToolkitService.js
server/planning/provinceExamProfiles.js
api/batch/[...path].js
api/batch/results.js
server.js
server/batch/batchTaskStore.js
server/batch/batchWorker.js
server/teacher/questionVersionStore.js
server/teacher/decomposeTrigger.js
server/teacher/bookIntelligentRestructure.js
api/teacher/book/export-pdf.js
server/teacher/bookPdfExporter.js
api/teacherApiHandler.js
"

echo "=========================================="
echo "  第一阶段 P0 止血修复部署"
echo "=========================================="
echo ""

# 1. 检查部署包
PACKAGE_PATH=$(find /home /tmp /root /var -maxdepth 3 -name "$PACKAGE_NAME" 2>/dev/null | head -1)
if [ -z "$PACKAGE_PATH" ]; then
  echo "ERROR: 找不到部署包 $PACKAGE_NAME"
  echo "请先通过 OrcaTerm 上传按钮上传文件"
  exit 1
fi
echo "[1/6] 找到部署包: $PACKAGE_PATH"

# 2. 创建备份
echo "[2/6] 创建备份目录: $BACKUP_DIR"
mkdir -p "$BACKUP_DIR"
for f in $FILES; do
  if [ -f "$PROJECT_DIR/$f" ]; then
    mkdir -p "$BACKUP_DIR/$(dirname "$f")"
    cp "$PROJECT_DIR/$f" "$BACKUP_DIR/$f"
  fi
done
echo "      备份完成 → $BACKUP_DIR"

# 3. 解压覆盖
echo "[3/6] 解压部署包到 $PROJECT_DIR"
tar -xzf "$PACKAGE_PATH" -C "$PROJECT_DIR"
echo "      文件已覆盖"

# 4. 语法检查（任一失败立即回滚）
echo "[4/6] 语法检查..."
cd "$PROJECT_DIR"
ERRORS=0
for f in $FILES; do
  if [ -f "$f" ]; then
    if node --check "$f" 2>/tmp/p0_check_err; then
      echo "  ✅ $f"
    else
      echo "  ❌ $f"
      cat /tmp/p0_check_err | head -3
      ERRORS=$((ERRORS+1))
    fi
  fi
done

if [ "$ERRORS" -gt 0 ]; then
  echo ""
  echo "!!!!! 语法检查失败（$ERRORS 个文件），自动回滚 !!!!!"
  for f in $FILES; do
    if [ -f "$BACKUP_DIR/$f" ]; then
      cp "$BACKUP_DIR/$f" "$PROJECT_DIR/$f"
    fi
  done
  echo "已回滚到备份。请检查错误后重新部署。"
  exit 1
fi
echo "      全部通过"

# 5. 重启服务
echo "[5/6] 重启 PM2 进程 teacher-api..."
pm2 restart teacher-api --update-env
sleep 3
pm2 status teacher-api | head -8

# 6. 健康检查
echo "[6/6] 健康检查..."
HEALTH=$(curl -s -m 10 http://127.0.0.1:3001/api/batch/health || curl -s -m 10 http://api.huqiyunshiai.online/api/batch/health)
echo "$HEALTH" | head -c 300
echo ""
if echo "$HEALTH" | grep -qE '"ok"|"status"\s*:\s*"(ok|healthy|up)"'; then
  echo "✅ 服务正常"
else
  echo "⚠️ 健康检查未返回明确 ok，请查看 pm2 logs teacher-api"
fi

# 补充：验证新路由
echo ""
echo "--- 验证新路由 /api/batch/results ---"
curl -s -m 10 "http://127.0.0.1:3001/api/batch/results?limit=1" | head -c 200
echo ""
echo "--- 验证 PDF 导出探活（无 Chromium 时应返回 503 PDF_ENGINE_UNAVAILABLE）---"
curl -s -m 15 -X POST "http://127.0.0.1:3001/api/teacher/book/export-pdf" \
  -H "Content-Type: application/json" \
  -d '{"html":"<h1>探活测试</h1>"}' | head -c 300
echo ""
echo "=========================================="
echo "  部署完成。回滚备份在: $BACKUP_DIR"
echo "=========================================="
