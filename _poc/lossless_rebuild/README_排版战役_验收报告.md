# 最后两项冲刺任务 · 验收报告

日期：2026-12-02　｜　状态：任务一 ✅ / 任务二 ✅，均已部署生产并真机验证

---

## 任务一：彻底修复 Word 导出图片路径 Bug（生死线）

### 根因
- 无损路径的 `tiptapToTextbookDoc` 确实用本地绝对路径写 markdown，但**没有统一兜底层**。
- AI 老路径、`doc.assetBase`、`Tool_ParseDocumentLossless` 产物中任何残留的 `/api/textbook-assets/image1.png` 类 URL，传到 8803 pandoc 后被当磁盘路径读取 → `pandoc: /api/textbook-assets/image1.png: does not exist`，整份讲义导出失败。

### 修复（双目录同源同步）
| 文件 | 改动 |
|---|---|
| `teacher-api/server/teacher/textbook/exportDocx.js`（+ `server/` 同源副本） | 新增 `resolveMarkdownImages(markdown, opts)`：正则 `!\[..\]\(URL\)` 精准匹配，把 `/api/...` 与 `http(s)://...` 图片 URL 按「taskId 目录 → assetDir → storageRoot/assets → 环境变量多根 → 生产默认根」顺序查找本地文件并替换；找不到不静默丢弃，替换为「⚠️配图缺失」提示并汇总 `missingImages` |
| `exportToDocx()` | 发送 pandoc 前统一调用替换层，`missingImages` 显式告警 |
| `textbookPipeline.js` | 导出调用传入 `assetDir`（无损引擎落盘目录）与 `storageRoot` |

### 真机验证（同一原稿《立体几何中档及培优.docx》）
```
无损解析完成：63 例题 / 698 公式 / 691 OLE 零失败 / 53 配图
生成完成（1623 ms）
导出 Word：OMML 原生公式 697 / 图片 53 张全部嵌入 / 例题 62
```
- markdown 中「配图缺失」提示数 = **0**
- 残留 `/api/` 图片 URL = **0**（兜底层全部替换干净）
- 无 `does not exist` 报错，教师可直接把 Word 发给学生，公式可双击编辑

---

## 任务二：数海漫游级排版战役

### 1. 高亮与颜色体系
- **答案荧光黄高亮**：`.answer-line` + `.ans-highlight`，模拟荧光笔（渐变透明→#fff2a8），配「答案」琥珀标签。
- **点睛评析 / 考点总结**：`.comment-box` 主题绿（#f0fdf4 底 + #16a34a 左边框）；`.comment-box.blue` 蓝色变体；`.kp-tag` 蓝色胶囊考点标签，排在解析最后。
- 落地位置：`handoutStudioPdf.js` 的 `HANDOUT_CSS`（生产 PDF 引擎）+ `src/index.css`（前端所见即所得）。

### 2. 数形结合辅助线
- 范本真实调用 `Tool_CleanAndOverlay` 底层 CV 工具（`cv_figure_tools.py clean_overlay`）：输入三棱柱清洗底图 + AI 语义绑定（A1=5、C=4）+ 辅助线 `A1→C`，检测到 6 顶点、画出红色虚线（像素级对齐顶点，端点红圈红字）。
- 生成的 overlay PNG 以 `.aux-figure`（红色边框 + 图注）精准插入「解析步骤②」下方。
- 生产真机复跑：CV_OK verts=6 lines=[["A1","C"]]，PDF_OK 206278 bytes。

### 3. 基线对齐（行内 KaTeX × 中文）
- `handoutStudioPdf.renderMathInHtml`：行内公式 `vertical-align:middle` → `baseline`，补 `line-height:inherit; font-size:1em`。
- `MathInlineNode.tsx`：行内 style 补 `display:inline-block; verticalAlign:baseline; lineHeight:inherit`。
- `index.css` + PDF CSS：新增 `span[data-math-block="0"] .katex { display:inline-block; vertical-align:baseline }` 覆盖 KaTeX 默认下沉。
- 关键坑：范本脚本里 `\perp`/`\parallel` 在 JS 模板字符串中必须写 `\\perp`，否则反斜杠被吞成 `perp` 文字——已修，最终截图 `⊥`、`∥` 全部正确。

### 范本交付
- `数海漫游排版范本.pdf`（本地生成，133KB）：经典三棱柱垂面证明，含黄色高亮答案 + 绿色点睛评析 + 红色辅助线 + 33 处 KaTeX 公式。
- `shuhai_model_full.png`：浏览器实测截图，五项视觉标准全部达标。
- 生产静态页：`https://huqiyunshiai.online/shuhai_demo/model.html` 与 `数海漫游排版范本.pdf`（HTTP 200）。

---

## 部署清单
- 后端：`handoutStudioPdf.js`（备份 `.bak_shuhai`）、`exportDocx.js`、`textbookPipeline.js` 已更新，node --check 全过，PM2 teacher-api 已重启 health=200。
- 前端：`vite build` 成功（59.8s），dist 173 个 assets 已部署，site=200；TS 类型检查 0 错误。
- 双目录同步：`teacher-api/` 与 `server/` 的 exportDocx.js 已同步（handoutStudioPdf.js 仅 teacher-api 下存在）。

## 边界说明
- 「点睛评析 / 考点总结」为本次新增排版模块与范本范式；AI 解析 Prompt 尚未强制每题生成该字段，需后续在 `structureWithAI` 中加 `summary` 段输出（当前范本由人工组织展示模块能力）。
- 生产缺 `DOUBAO_API_KEY`，Vision-QA 仍 UNAVAILABLE；按纪律 GGB 仍「预览但不入库」不变。
