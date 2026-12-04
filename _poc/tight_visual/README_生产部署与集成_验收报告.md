# 动静双轨几何引擎 · 生产部署与工作台集成验收报告

日期：2026-12-02　环境：106.54.29.9（Ubuntu 24.04 / PM2 / Nginx / https://huqiyunshiai.online）

## 一、生产部署（任务一）

### 1. 环境变量（`/var/teacher-api/.env.local`）
```
PUPPETEER_EXECUTABLE_PATH=/opt/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell
CV_PYTHON=/usr/bin/python3
GGB_DEPLOY_PATH=/var/www/huqiyunshiai/ggb/deployggb.js
```
- 服务器 Python 3.12.3；`python3-venv` 已装但 opencv wheel 下载超时，改用 `apt install python3-opencv python3-numpy python3-pil`（cv2 4.6.0 / numpy 1.26.4 / Pillow 10.2.0）。CV 工具内 `HoughLinesP` 已用 `reshape(-1,4)` 兼容 4.x/5.x。
- GGB 静态资源 `deployggb.js` SHA-256 与本地一致：`fde1932f…`，无需重传。

### 2. 代码同步（采用「生产为基底 + 精准补丁」，不整包覆盖）
关键发现：生产 `server.js` 为 977 行，本地 `teacher-api/server.js` 仅 434 行，整包覆盖会摧毁生产路由。故：
- `toolRegistry.js`：以生产版为基底，插入 3 个新工具块（保留生产已有的 `Tool_AuditAndDeleteBadQuestion` 视觉质检）。
- `AgentRouter.js`：保留生产规则 9（视觉质检/主动拦截），追加规则 10/11（动静双轨），补 labels/narration/failure hint/fallbackPlan。
- `geometryMode.js`、`figureAgentTools.js`、`dynamicGgb.js`、`cv_figure_tools.py`、`handoutStudioPdf.js`、`identityMiddleware.js`：直接覆盖（备份在 `/var/teacher-api/_bak_figure_20261202/`）。
- `server.js`：仅打 4 个小补丁：产物白名单放行 `.ggb/.html`、MIME、签名 URL 放行、`/api/teacher/handout/dynamic-3d` 接口。
- 全部文件 `node --check` 通过；`sudo pm2 restart teacher-api` 后 `local_api:200`。

### 3. 线上真机调用
- `Tool_MakeDynamicGGB`：`SUCCESS=true`，`animation=enabled:α`，3 帧 PNG + 42KB preview HTML + 2.5KB `.ggb` + 讲义 HTML，文件全部落盘 `/var/teacher-api/artifacts/agent/`。
- `Tool_GetQuestionVertices`：用真实三棱柱原图调用，`verts=6`（cv2 4.6 同样准确）。

## 二、工作台 UI 集成（任务二）

新增文件：
- `src/components/editor/Dynamic3DCard.tsx`：Tiptap 块级 atom 节点，payload 以 base64 JSON 存 `data-dynamic-3d`；NodeView 显示三帧缩略图 + ▶按钮，renderHTML 输出导出态静态卡片。
- `src/components/editor/Dynamic3DDialog.tsx`：题干输入 → 调生产接口 → 生成成功预览 → 插入讲义。
- `TeacherHandoutStudioPage.tsx`：工具栏新增紫色「插入动态 3D 演示」按钮（选中文本自动带入）；卡片插入；iframe 弹窗交互；卡片 CSS。
- 后端新增 `POST /api/teacher/handout/dynamic-3d`：调 Agent Tool 真实生成，返回 7 天 HMAC 签名产物 URL。
- `handoutStudioPdf.js`：讲义/试卷两套 CSS 均加入 `.dynamic-3d-card` 排版（三帧 + 说明 + 二维码位）。

**踩坑三连（均已修复）**：
1. `frames` 映射用了 `f.angle`，但 artifact 对象无该字段 → 改为按 `keyframes[i]` 取角度。
2. `<img>` 请求被全局 identity guard 401 → `identityMiddleware.isPublicGet` 放行 `/api/agent/artifacts/*`，由 agent 路由做 HMAC 校验；未签名仍拒绝。
3. 首次补丁误伤 `student-self` 路由（相同代码模式）→ 已回退，补丁限定在 Agent Router 区块内。
4. 签名图片带 `Content-Disposition: attachment` 导致 Chrome 不解码 → 签名请求改 `inline`。

验收截图：`out/prod_ui_01_toolbar.png`、`prod_ui_02_generated.png`、`prod_ui_03_card.png`、`prod_ui_04_interactive.png`。三帧缩略图自然宽 554px 真实加载，弹窗可见 θ 滑块与自动播放按钮。

## 三、旧讲义跑批（任务三）

源：`F:\崔福江\2027届高考复习讲义\立体几何中档及培优.docx`（2.8MB，594 张原生图，1682 段）。
- `batch_extract_docx.py`：提取 62 道例题与原生配图，其中 1 道命中动态关键词（例5 全国Ⅱ卷 T17 · 沿 EF 翻折）。
- `batch_run.mjs`：静态题 4 道走 `Tool_CleanAndOverlay`（原图无损清洗，白底黑线，拓扑不变）；动态题走生产 `Tool_MakeDynamicGGB`，取回 0°/45°/90° 三帧 + 真实预览二维码。
- 产物：`out/立体几何讲义_静动双轨跑批.pdf`（170KB）、`out/batch_full_page.png`（整页截图）。

**已知边界**：DOCX 中的 MathType/OLE 公式对象在轻量文本提取路径里为空（题干中「且，．」），本题库生产管线已有 OMML/MTEF→LaTeX 模块负责该部分；本次验收聚焦图题路由与配图/动态卡片的端到端正确性。

## 四、总判定

| 项 | 结果 |
|---|---|
| 生产环境变量与依赖 | ✅ |
| 后端脚本同步（不覆盖生产路由） | ✅ |
| 线上真实调用 Tool_MakeDynamicGGB / CV 提点 | ✅ |
| 工作台「插入动态3D演示」按钮与卡片 | ✅ |
| 三帧缩略图 + 交互弹窗 | ✅ |
| 旧讲义跑批 PDF（静态清洗 + 动态三帧 + 二维码） | ✅ |

总览截图：`out/production_final_acceptance.png`。
