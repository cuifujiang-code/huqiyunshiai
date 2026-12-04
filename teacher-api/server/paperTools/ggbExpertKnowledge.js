/**
 * ggbExpertKnowledge.js —— GGB 专家级知识库 + 强约束 Prompt
 * ------------------------------------------------------------------
 * 存在意义：过去的 GGB 生成是"套模板"——不管题干是什么，都用 A(-1,-1,0)…D(-1,1,0)
 * 加一条 hinge 线去 Rotate，结果必然"形似神不似"。本知识库把"数学家的做法"写成硬约束：
 * 先把题干条件翻译成坐标，再逐条推导被遮棱，最后控制视角与线型。
 *
 * 全部条目均为本项目实测结论（含踩过的坑），可直接注入主脑 Prompt。
 */

/** 建模协议：从条件到坐标的硬步骤 */
export const MODELING_PROTOCOL = `
【GGB 专家级建模协议 · 不可跳步】
1. 建系先行：读完题干，先选定坐标系（原点、三轴方向），并把"垂直/平行/等长/中点/角度"逐条翻译成坐标方程。
   例：AC⊥AB 且 BD⊥AB ⇒ 令 A(0,0,0)、B(3,0,0)，则 C 必在 x=0 平面上、D 必在 x=3 平面上，
       写 C=(0,10cosα,10sinα)、D=(3,10cosβ,10sinβ)；二面角即 α-β。
2. 个数校验：立体图形顶点数、被截棱数必须与题干一致（正六棱锥是 7 个顶点 12 条棱，不是 4 个顶点）。
3. 尺寸保真：所有长度必须按题干真实比例建坐标（AC=10 就写 10，不得归一化成 1 再"看起来差不多"）。
4. 动态量显式化：翻折/动点/截面移动，一律建 Slider 或参数表达式驱动，绝不逐帧硬编码。
   · 翻折：Hinge=Line(A,B) 作折痕，动点 D'=Rotate(D, θ, Hinge)，θ 由 Slider 驱动。
   · 动点：P₁=P+t(Q-P)，t 由 Slider 驱动；比例关系用表达式写（如 PC₁/PC=2t/(2+t)）。
5. 虚实判定：GeoGebra 3D 不会自动画虚线。必须按视线方向做遮挡判定，逐棱 SetLineStyle(棱,1)。
6. 视角取景：xAngle(俯角) 决定底面是否被压扁，经验值 25°~40°；zAngle(方位) 决定哪个顶点在前。
   形心必须平移到视图原点，否则最高顶点会被裁出画面。
7. 标注避让：标签不得压线、不得互相重叠，按"从形心指向该点"的屏幕方向外推 0.08~0.12 倍尺度。
`.trim()

/** 命令手册（只列本项目验证可用的） */
export const COMMAND_MANUAL = `
【已验证可用的 GeoGebra 3D 命令】
构造类（evalCommand 可靠，返回 true 表示成功）：
  A=(x,y,z)                      建点（名字必须以大写字母开头）
  Segment(A,B) / Polyline(A,B,C) 线段/折线
  Polygon(A,B,C,…)               多边形（自动生成边）
  Rotate(P, θ, Line(A,B))        绕轴旋转（翻折核心）
  Midpoint(P,D)                  中点
  Line(A,B) / Plane(A,B,C)       直线/平面
  Intersect(f,g) / Intersect(f,g,t)  交点（可指定第几个解）
  Slider(θ, min, max, step)      滑动条（动态演示核心）
  Text("A", Point)               文本（标签用，可自由定位）
样式类（不要用 evalCommand，必须走 JS API）：
  api.setColor(name, r, g, b)    颜色（0~1 浮点）
  api.setLineThickness(name, n)  线宽 1~13
  api.setLineStyle(name, n)      0 实线 / 1 虚线 / 2 点线 / 3 点划线
  api.setPointSize(name, n)      点径
  api.setPointStyle(name, n)     0 实心圆
  api.setFilling(name, alpha)    填充透明度
  api.setLabelVisible(name, bool) / api.setLabelStyle(name, 3) 3=显示 caption
  api.setCaption(name, "B₁")     改显示名（消掉 DRot 这类机械名）
  api.setFixed(name, true)       锁定不可拖动
  api.setVisible(name, false)    隐藏辅助对象
视图类：
  SetViewDirection((x,y,z))      视线方向（部分 3D 版本不支持 → 必须用 XML 兜底）
  XML 注入 <coordSystem scale=… xAngle=… zAngle=…/>  唯一稳定的相机控制方式
  SetVisibleInView(obj, -1, false)  仅隐藏于 3D 视图（-1 即 3D）
`.trim()

/** 踩坑清单（全部是本项目真实故障） */
export const PITFALLS = `
【GGB 实测坑位 · 违反必炸】
1. 点必须大写开头：q1=(0,0,0) 能建点，但 Segment(q1,q2) 一定返回 false（小写被当成变量）。
2. evalCommand 对 Set* 一律返回 false，但可能已生效 —— 不能据此判定失败，也不能据此判定成功；
   样式必须用 api.set* 并回读 XML 校验（例如统计 lineStyle="1" 的条数）。
3. 3D 视图没有自动隐藏线，必须自己算遮挡；判据：从棱上采样点沿视线方向射线，若与遮挡面相交且 t>0 则被遮。
4. Polygon 传字符串点名字符串（未取坐标）做三角形剖分，会导致遮挡判定永远为"可见"——虚线全丢。
5. 相机：只写 xAngle/zAngle 到 XML 的 coordSystem，且只改 <euclidianView3D> 内部；外层 2D coordSystem 不能动。
6. 形心不为原点时，最高/最远顶点会被裁出画面 —— 必须先把所有坐标平移 -形心。
7. 底面被压扁：俯角低于 20° 时基面几乎成一条带，视觉审查必判"压扁畸形"。
`.trim()

/** 出图自检清单（交给 QA 与 Fixer 共用） */
export const FIGURE_CHECKLIST = [
  '几何体类型与题干一致（棱锥不能画成棱柱，六棱锥不能画成四棱锥）',
  '顶点数、棱数与题干一致，关键顶点不缺失',
  '底面多边形透视正常：无压扁、无三点共线、无自交',
  '隐藏棱为虚线、可见棱为实线，且虚线出现在真正被遮挡的位置',
  '辅助线/截面用对比色突出，且严格贴在对应的棱或面上',
  '顶点字母齐全、清晰、不压线、不互相重叠',
  '坐标轴（建系题）原点清晰、三轴方向正确、单位长度一致',
  '整体取景完整，无顶点被裁切，无大面积空白',
]

/** 注入主脑的强约束 Prompt */
export const GGB_EXPERT_PROMPT = `
${MODELING_PROTOCOL}

${PITFALLS}

【出图自检】交付前逐条核对：${FIGURE_CHECKLIST.join('；')}。
任何一条不满足，先改坐标或改视角重出，不允许"差不多就行"。
`.trim()

export default { MODELING_PROTOCOL, COMMAND_MANUAL, PITFALLS, FIGURE_CHECKLIST, GGB_EXPERT_PROMPT }
