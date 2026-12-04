# 动静双轨几何引擎 · 四任务验收报告

**日期**：2026-12-02
**战略**：静态题走「原图清洗 + 2D 坐标叠加」保证 1:1；动态题（动点/翻折/旋转/轨迹/含参）走 GGB 3D 约束建模，用交互与动画解决静态图讲不清的问题。GGB 不是降级，而是动态题的降维打击武器。

---

## 总判定：四步全部跑通，全自动闭环

| 任务 | 判定 | 关键证据 |
|---|---|---|
| 1 动态题自动识别 | ✅ | 翻折题 score=9 → `folding`；静态证明题 score=0 → `static` |
| 2 动态 GGB + 三关键帧 | ✅ | `Slider(theta,0°,90°,1°)` + `Rotate(D,theta,h)`；0/45/90° 三帧；动画对象 `α` 已启用 |
| 3 三个 Agent Tools 注册 | ✅ | 注册表 31→34；三个工具逐个 invoke 冒烟全部 success |
| 4 全链路闭环 | ✅ | 真实翻折题 → 识别 → GGB → 三帧讲义 + PDF + 网页交互，截图已交付 |

---

## 任务一：动态题自动识别

**模块**：`teacher-api/server/agent/geometryMode.js`
`classifyGeometryMode({stem, analysis, question_text})` 用确定性正则规则打分，命中 ≥3 分即动态题：
- `folding` 翻折/折叠/折痕/fold（权重5）
- `moving_point` 动点/移动/滑动/moving point（权重5）
- `trajectory` 轨迹/locus（权重5）
- `rotation` 旋转/绕轴（权重4）
- `parameter` 参数 t/θ、含参、t∈（权重4）
- `continuous_angle` 角度连续变化（权重3）

返回 `{mode:'dynamic'|'static', pipeline, dynamic:<类型>, signals, score, confidence}`。

**实测**：
- “将正方形 ABCD 沿对角线 AC 翻折…” → dynamic/folding，score 9，命中「沿对角线 AC 翻折」「绕折痕 AC 连续旋转」
- “点 P 在棱 BC 上运动” → dynamic/moving_point
- “参数 t∈[0,1]” → dynamic/parameter
- “四棱锥中 AB⊥CD，求证 AC⊥BD” → static

已接入 `AgentRouter.js`：System Prompt 规则 9/10 强制动态题调用 `Tool_MakeDynamicGGB`，禁用静态图代替；确定性降级 `fallbackPlan()` 也按同一规则路由（实测步骤：`Tool_MakeDynamicGGB -> Tool_GenerateLayout`）。

---

## 任务二：动态 GGB 自动生成

**模块**：`teacher-api/server/paperTools/dynamicGgb.js`

真实 case：正方形 ABCD 沿对角线 AC 翻折，D 为动点。
- 底面 A(-1,-1,0)、B(1,-1,0)、C(1,1,0)、D(-1,1,0)，折痕 `h=Line(A,C)`
- 动点 `DRot=Rotate(D,theta,h)`；固定面 ABC，运动面 A-C-DRot
- `Slider(theta,0°,90°,1°)` 生成原生滑块

**四个硬坑与修复**：
1. **滑块对象名不是 theta**：`Slider(theta,...)` 实际可动画对象叫 `α`。用 `setAnimating` 逐对象探测，实测 `enabled:α`。
2. **showLabel 命令在部分 3D 版本返回 false**：改用 `api.setLabelVisible()`，且只保留 A/B/C/D/DRot，隐藏 sAB/t1 等辅助标签。
3. **相机注入目标错了会改到 2D 视图**：必须只替换 `<euclidianView3D>` 内部的 `<coordSystem>`；同时把该块内 `evSettings axes=false`、`<axis show=false>`、`<plate show=false>` 才能去掉坐标轴和灰底板。
4. **预览页 GGB 自带代数面板把滑块挤没**：在 HTML 预览层加显式 θ range + 自动播放按钮，直接 `evalCommand('theta=..°')`；`.ggb` 工程内部仍保留原生滑块。

**交付产物**（`_poc/tight_visual/out/`）：
- `dynamic_fold.ggb` —— ZIP 格式可交互工程（2494 B，含原生滑块与动画）
- `dynamic_fold_preview.html` —— 自包含网页，实测 theta=0°、动画对象启用、22 个对象
- `dynamic_fold_0.png` / `dynamic_fold_45.png` / `dynamic_fold_90.png` —— 三张关键帧
- `dynamic_fold_handout.html` / `.pdf` / `.png` —— 三帧讲义，图下含「扫描二维码或点击链接查看动态 3D 演示」与二维码
- `dynamic_final_acceptance.png` —— 讲义 + 网页并排最终验收截图

三帧视觉效果：0° 平面菱形 → 45° 三角面立起 → 90° 近竖直；坐标轴/底板已隐藏，只留关键顶点标签。

---

## 任务三：三个 Agent Tools 注册

改动 `teacher-api/server/agent/toolRegistry.js`：

| Tool | 输入 | 产物 |
|---|---|---|
| `Tool_GetQuestionVertices` | subject_image、可选 crop | 6 顶点坐标 + 带编号标注图 artifact |
| `Tool_CleanAndOverlay` | subject_image、vertex_binding、auxiliary_lines | 清洗底图 + 红虚线叠加图 artifacts |
| `Tool_MakeDynamicGGB` | geometry_constraints、dynamic_params、keyframes、title/stem | .ggb + preview.html + 关键帧 PNG + handout.html artifacts |

配套改动：
- `figureAgentTools.js`：spawn Python CV 工具，解释器由 `CV_PYTHON` 指定
- `paperTools/cv_figure_tools.py`：OpenCV 提点 / 清洗 / 红虚线叠加，返回 JSON + base64
- `writeArtifact()` 增加 `.ggb`/`.html` MIME 映射；`server.js` 产物下载白名单放行 ggb/html
- `AgentRouter.js`：工具中文标签、拟人化话术、失败兜底、动静双轨规则

**冒烟结果**：注册表总数 31→34；三个工具 invoke 全部 success；
- vertices：6 点，编号图 42316 B
- overlay：画出 A1-C，清洗图 7464 B / 叠加图 9631 B
- dynamic：animation=`enabled:α`，ggb 2495 B / preview 42699 B / frames=3 / handout html 已生成

**注意**：CV 顶点编号顺序会随图像变化，必须用 `Tool_GetQuestionVertices` 返回的编号图重新做「字母→编号」语义绑定，再传给 `Tool_CleanAndOverlay`；不能复用旧编号。

---

## 任务四：全链路闭环

真实题：“将正方形 ABCD 沿对角线 AC 翻折…求异面直线 BD 与 AC 所成的角…”
1. 自动识别：dynamic/folding
2. 生成 GGB：滑动条 0–90°，动画对象 α，三关键帧
3. 讲义：三帧图 + θ 标注 + 二维码 + 动态演示链接，导出 PDF
4. 网页：显式 θ 滑块 + 自动播放 + 可旋转 3D 模型，实测截图通过

最终效果见 `out/dynamic_final_acceptance.png`（左讲义、右网页）。

---

## 部署/复现环境

- CV 工具需 `opencv-python-headless numpy pillow`；本地验证用 `_poc/tight_visual/.venv`（uv venv + 阿里云镜像）
- 运行 Agent Tool 时需设置 `CV_PYTHON`（Python 解释器路径）
- GGB 渲染需 `PUPPETEER_EXECUTABLE_PATH`（服务器为 chrome-headless-shell，本地演示为 Edge）
- `GGB_DEPLOY_PATH` 指向 deployggb.js；服务器上走站点 `/ggb/...` 镜像
- 产物归属仍由 `ctx.userId` 前缀保护，下载接口 401/403/400 校验逻辑未改

## 下一步

把 `Tool_MakeDynamicGGB` 接到讲义编辑器的「插入动态演示」按钮，并把 `makeDynamicHandoutHtml` 输出改成 Tiptap block HTML，这样 Agent 一条指令就能产出可继续编辑的讲义正文。
