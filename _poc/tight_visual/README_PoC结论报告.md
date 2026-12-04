# Tight Visual 1:1 紧复刻 · PoC 三步探路结论报告

日期：2026-12-02
目录：`E:\华祺云师AI\_poc\tight_visual\`
执行纪律：写一个 → 测一个 → 汇报一个，未跑通不写后续节点。

---

## 第一步：GGB XML 相机注入探路 —— ✅ 通过（含两处方案修正）

### 取证
本地 Edge(Chromium) + puppeteer + 同源 HTTP server（规避 `setContent` opaque origin 坑），
加载真实 GeoGebra 5.4.936.0 3D applet，导出工程 XML。

GGB 3D 相机参数真实存在于：
```xml
<euclidianView3D>
  <coordSystem xZero="0" yZero="0" zZero="-1.5" scale="50" xAngle="20" zAngle="-60"/>
  <evSettings axes="true" grid="false" .../>
  <projection type="0"/>
</euclidianView3D>
```

### 验证结果
| 测试 | 参数 | 结果 |
|---|---|---|
| A baseline | xAngle=20, zAngle=-60, proj=0 | 正常 3D 视图 |
| B tilt | xAngle=55, zAngle=-25, proj=0 | 与 A 相差 **30.16% 像素**，灰坐标平面旋转、棱柱投影位移，几何渲染正常 |
| C perspective | proj=0→1 | 相差 4.85% 像素，透视有响应（效果较弱） |

目视核对 `out/step1_A_baseline.png` vs `out/step1_B_tilt.png`：确实是视角变化，不是渲染错乱。

### 两处必须修正方案措辞
1. **节点名不是 `<camera>`**，而是 `<coordSystem xAngle=... zAngle=...>` + 同级 `<projection type=...>`。
2. **`ggbBase64` 启动参数路线不通**：携带相机 XML 作为 `ggbBase64` 注入时，applet 120 秒加载超时（`step1_base64.mjs`）。
   唯一可行通道是 **`api.setXML(xml)` 在 applet 起来后回灌**。

### 另一重要约束
`setXML()` 后 `getXML()` 回读会**剥离 xAngle/zAngle**（只剩 `xZero/yZero/scale`）。
即：相机角不持久化在导出 XML 中。每次出图必须在 setXML 时重新注入相机参数。

### 结论
**GGB 3D 保留为渲染器可行，不必切换到 matplotlib/Three.js/CindyJS。**
但注入通道锁定为 setXML，且需在每次加载时重写相机参数。

---

## 第二步：Python 数值优化器反求 3D —— ✅ 通过

脚本：`step2_optimizer.py`（scipy differential_evolution，无大模型）

模型：
- 正交投影 `px = P·r·s + tx, py = −P·u·s + ty`，相机 `(az=zAngle, el=xAngle)` 与 GGB 3D 语义对齐。
- 棱柱几何约束：底面三点共面(z=0)，三条侧棱共享同一向量 `h`。
- 14 维搜索，目标函数 **minimax**（压最大误差），多起点重启。

| 测试 | 平均误差 | 最大误差 | 耗时 | 判定 |
|---|---|---|---|---|
| 合成真值 | 0.000px | 0.000px | 1.78s | PASS |
| 原图手量坐标（目测） | 2.09px | **2.374px** | **1.65s** | PASS（门禁 max≤4px, t<3s） |

关键认知：
1. 这是**欠定反求**（12 观测 vs 14 未知）。反求出的 3D 顶点数值与"真值"不同，
   但投影后像素对齐——这正是 Tight Visual 的本质：**视觉等价解不唯一**。
2. 优化目标必须用 **minimax** 而非 mean。mean 最优时个别顶点仍卡在 4.5px 外，
   minimax 能把最差点压到 2.37px。
3. 多起点重启必要：seed=3 曾落局部极小（max 10px），seed=11 一次即达标。

### 端到端警示（第三步发现，见下）
把"骨架提取的真值坐标"喂给同一优化器时，max 误差反而升到 5.41px。
诊断：无约束自由拟合可达 0px（数据自洽），但**骨架真值与棱柱约束不相容**。
原因在第三步提取环节，不在优化器。

---

## 第三步：多模态像素锚点提取 —— ⚠️ 部分通过，暴露关键约束

### 视觉读点精度（有网格辅助）
用带 20px 坐标网格的放大图（`out/original_grid.png`）辅助视觉读点，
与骨架线段拟合得到的"机器真值"（`step3_skeleton.py` + `out/step3_machine_truth.json`）对照：

| 顶点 | 视觉读数 | 骨架真值 | 误差 |
|---|---|---|---|
| A1 | (80,18) | (83.35,17.23) | 3.44px |
| B1 | (205,62) | (205.81,60.08) | 2.08px |
| C1 | (272,18) | (276.77,14.98) | **5.65px** |
| A | (12,223) | (16.92,224.96) | **5.30px** |
| B | (155,270) | (157.68,270.41) | 2.71px |
| C | (220,223) | (220.23,223.22) | 0.32px |

平均 3.25px，最大 5.65px。**结论：视觉模型不是乱给，但 C1/A 两点超出 4px 门禁。**

### 骨架预处理的有效性与边界
`step3_skeleton.py`（纯 numpy+PIL，不依赖 cv2）：管状 ROI + 全最小二乘(TLS)直线拟合 + 交点求顶点，
六条主要边拟合像素数 111–509，能给出客观参考真值。

但把它用于端到端时发现：
- 骨架真值 + 正交棱柱模型：最优 max 5.41px（不达标）
- 骨架真值 + 无约束 6 点自由拟合：0px（数据自洽）

说明骨架 ROI 把辅助线 EF、字母笔画混入了部分边的像素集合，导致 A/C1 等顶点偏移，
破坏了棱柱约束的相容性。**单纯骨架预处理不足以稳定达标，但可作为视觉读点的交叉校验基准。**

### 实用结论
- 视觉读点 + 网格辅助：平均 3.25px，可用但需对抗离群点。
- 骨架拟合：提供客观基准，可揪出视觉离群点（本例 C1、A），但自身也有 ROI 污染风险。
- **推荐融合策略**：视觉读点为主 → 骨架真值校验 → 偏差>4px 的点以骨架为准或触发第二视觉模型复核。
- 这一步不需要在 PoC 阶段深挖到完美；它已经证明了"需要融合预处理"这一判断成立。

---

## 总体判定与后续建议

| 环节 | 判定 | 可否进入 7 节点流水线 |
|---|---|---|
| GGB XML 相机注入 | PASS | ✅ 是（注入通道=setXML，每次重写相机） |
| 反求优化器 ≤4px/<3s | PASS | ✅ 是（minimax + 多起点，已定稿 optimize_minimax） |
| 多模态像素锚点 | 条件通过 | ⚠️ 需加视觉+骨架融合与离群点复核 |

建议：7 节点流水线可以在此基础上开工，但**节点 2（视觉解析）必须内置骨架交叉校验 +
离群点二次视觉复核**，否则端到端误差会被个别顶点拖到 5px 以上。

## 产物索引
- `probe.html` / `step1_probe.mjs` / `step1_inject.mjs` / `step1_base64.mjs` —— 第一步
- `step2_optimizer.py` —— 第二步（含 `optimize_minimax()` 定稿接口）
- `step3_skeleton.py` —— 第三步骨架基准
- `out/step1_*.png` —— 相机注入对比图
- `out/original_grid.png` —— 带网格视觉读点图
- `out/step3_machine_truth.json` —— 骨架机器真值
