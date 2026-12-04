# 立体几何 · 专家级双题精讲

## 一、例题 3 · 无原图的动态立体几何（建系 + 外接球）

1. 在三棱锥 $A\text{-}BCD$ 中，$AC\perp AB$，$BD\perp AB$，且 $AC=BD=10$，$AB=3$。若三棱锥 $A\text{-}BCD$ 的外接球表面积的取值范围为 $\left[\dfrac{661}{4}\pi,\ 409\pi\right]$，则三棱锥 $A\text{-}BCD$ 体积的取值范围为 ______。

[[FIG:ex3]]

图 1　三棱锥 $A\text{-}BCD$ 的两临界状态（左：$\theta=90^{\circ}$，体积最大；右：$\theta=120^{\circ}$，体积最小）

### 解析：建系定位球心

以 $A$ 为原点，$AB$ 所在直线为 $x$ 轴、$AC$ 所在直线为 $y$ 轴建立空间直角坐标系。由 $AC\perp AB$、$BD\perp AB$，可设

$$
C(0,10,0),\quad D(3,10\cos\theta,\ 10\sin\theta)\quad(0<\theta<\pi),
$$

其中 $\theta$ 就是二面角 $C\text{-}AB\text{-}D$ 的平面角，且 $A(0,0,0)$，$B(3,0,0)$。

设外接球球心 $O(x,y,z)$、半径 $R$。由 $|OA|=|OB|$ 得 $x=\dfrac{3}{2}$；由 $|OA|=|OC|$ 得 $10y=50$，即 $y=5$；由 $|OA|=|OD|$ 得

$$
\dfrac{9}{2}+50\cos\theta+10z\sin\theta=\dfrac{109}{2},
$$

解得 $z=\dfrac{5(1-\cos\theta)}{\sin\theta}=5\tan\dfrac{\theta}{2}$。于是

$$
R^{2}=\dfrac{9}{4}+25+25\tan^{2}\dfrac{\theta}{2}=\dfrac{109}{4}+25\tan^{2}\dfrac{\theta}{2}.
$$

由 $S=4\pi R^{2}\in\left[\dfrac{661}{4}\pi,\ 409\pi\right]$ 得 $R^{2}\in\left[\dfrac{661}{16},\ \dfrac{409}{4}\right]$，即

$$
25\tan^{2}\dfrac{\theta}{2}\in\left[\dfrac{225}{16},\ 75\right]\ \Longrightarrow\ \tan\dfrac{\theta}{2}\in\left[\dfrac{3}{4},\ \sqrt{3}\right],
$$

故 $\theta\in\left[2\arctan\dfrac{3}{4},\ \dfrac{2\pi}{3}\right]$，即 $\theta\in\left[73.74^{\circ},\ 120^{\circ}\right]$。

体积方面，$S_{\triangle ABC}=\dfrac{1}{2}\times 3\times 10=15$，点 $D$ 到平面 $ABC$ 的距离为 $10\sin\theta$，所以

$$
V=\dfrac{1}{3}\times 15\times 10\sin\theta=50\sin\theta .
$$

当 $\theta\in\left[73.74^{\circ},120^{\circ}\right]$ 时 $\sin\theta\in\left[\dfrac{\sqrt{3}}{2},\ 1\right]$，故 $V\in\left[25\sqrt{3},\ 50\right]$。

**点睛评析**：球心必落在 $AB$ 的中垂面上，"$y=5$"这一步定死后，二面角即被表面积区间唯一锁定；体积只随 $\sin\theta$ 变化，端点与顶点都要取到。

## 二、例题 2 · 正六棱锥的斜截面（拓扑 + 比例反解）

2. 正六棱锥 $P\text{-}ABCDEF$ 侧棱长为 $2$，底面棱长为 $1$，过 $A$ 和 $PD$ 中点 $D_{1}$ 的平面 $\alpha$ 将该棱锥分成两部分。（1）当截面 $\alpha$ 不与底面垂直时，记 $\alpha$ 与底面所成锐二面角为 $\theta$，截面除六边形外还可能是何种图形？并给出相应的 $\theta$ 取值范围。（2）截面变化时，求 $P$ 到截面所在平面距离的最大值。（3）当截面与六条侧棱都相交且均不交于点 $P$ 时，截面为六边形 $AB_{1}C_{1}D_{1}E_{1}F_{1}$，记 $\dfrac{PB_{1}}{PB}=t$，$g(t)=\dfrac{V_{P\text{-}D_{1}E_{1}F_{1}A}}{V_{P\text{-}DEFA}}$，求 $g(t)$ 的解析式与定义域。

[[FIG:ex2]]

图 2　正六棱锥与截面六边形（$t=0.8$）；虚线为被遮挡的棱 $DE$、$EF$、$PE$

### （1）截面形态：除六边形外只能是五边形

设底面中心为 $O$，取 $A(1,0,0)$、$B\left(\dfrac{1}{2},\dfrac{\sqrt{3}}{2},0\right)$、$C\left(-\dfrac{1}{2},\dfrac{\sqrt{3}}{2},0\right)$、$D(-1,0,0)$、$E\left(-\dfrac{1}{2},-\dfrac{\sqrt{3}}{2},0\right)$、$F\left(\dfrac{1}{2},-\dfrac{\sqrt{3}}{2},0\right)$。由侧棱 $2$、底面外接圆半径 $1$ 得高 $h=\sqrt{3}$，故 $P(0,0,\sqrt{3})$，$D_{1}\left(-\dfrac{1}{2},0,\dfrac{\sqrt{3}}{2}\right)$。

平面 $\alpha$ 恒过直线 $AD_{1}$，绕该直线旋转即得全部截面。$\theta$ 的最小值出现在 $\alpha$ 与底面夹角最小时，即 $\arctan\dfrac{\sqrt{3}/2}{3/2}=30^{\circ}$；最大值 $90^{\circ}$ 对应 $\alpha$ 过 $P$（此时截面为 $\triangle PAD$，但题设已排除 $\alpha\perp$ 底面）。

对平面与七张面逐一求交、按凸包取边界作连续扫描，截面边数只在

$$
\theta=\arccos\dfrac{\sqrt{21}}{7}\approx 49.11^{\circ}
$$

处发生变化：$\theta\in\left[30^{\circ},\ \arccos\dfrac{\sqrt{21}}{7}\right]$ 为六边形，$\theta\in\left(\arccos\dfrac{\sqrt{21}}{7},\ 90^{\circ}\right)$ 为五边形。该临界角正是 $\alpha$ 同时过 $C$（或 $E$）的时刻。

故除六边形外，截面只能是**五边形**，对应 $\theta\in\left(\arccos\dfrac{\sqrt{21}}{7},\ 90^{\circ}\right)$。

### （2）$P$ 到截面的最大距离为 1

因 $D_{1}\in\alpha$，故 $d(P,\alpha)\le |PD_{1}|$。由 $P(0,0,\sqrt{3})$、$D_{1}\left(-\dfrac{1}{2},0,\dfrac{\sqrt{3}}{2}\right)$ 得 $|PD_{1}|=1$，且

$$
\overrightarrow{D_{1}P}=\left(\dfrac{1}{2},0,\dfrac{\sqrt{3}}{2}\right),\qquad \overrightarrow{AD_{1}}=\left(-\dfrac{3}{2},0,\dfrac{\sqrt{3}}{2}\right),
$$

二者数量积为 $-\dfrac{3}{4}+\dfrac{3}{4}=0$，即 $PD_{1}\perp AD_{1}$。于是把 $\alpha$ 绕 $AD_{1}$ 转到与 $PD_{1}$ 垂直时等号成立，最大值为 $1$。

### （3）比例反解与 $g(t)$

设 $\alpha$ 与各侧棱交点自 $P$ 起的比例为 $s_{X}=\dfrac{PX_{1}}{PX}$。由 $X_{1}=(1-s_{X})P+s_{X}X$ 且各底面顶点共面，可得 $\dfrac{1}{s_{X}}$ 是底面坐标的仿射函数：

$$
\dfrac{1}{s_{X}}=L(X),\qquad L(x,y)=-\dfrac{x}{2}+by+\dfrac{3}{2}.
$$

由 $s_{A}=1$、$s_{D}=\dfrac{1}{2}$ 定出 $L(A)=1$、$L(D)=2$；再由 $L(B)=\dfrac{1}{t}$ 定出 $b$。于是

$$
s_{B}=t,\quad s_{C}=\dfrac{2t}{2+t},\quad s_{D}=\dfrac{1}{2},\quad s_{E}=\dfrac{t}{3t-1},\quad s_{F}=\dfrac{2t}{5t-2}.
$$

体积按"顶点 $P$、底面四边形"分解计算。记 $h=\sqrt{3}$，$S_{\triangle DEF}=\dfrac{\sqrt{3}}{4}$，$S_{\triangle DFA}=\dfrac{\sqrt{3}}{2}$，则

$$
V_{P\text{-}DEFA}=\dfrac{h}{3}\left(S_{\triangle DEF}+S_{\triangle DFA}\right)=\dfrac{3}{4}.
$$

同理，$V_{P\text{-}D_{1}E_{1}F_{1}A}$ 的每条棱按比例缩放（$D_{1}$ 取 $\dfrac{1}{2}$、$E_{1}$ 取 $s_{E}$、$F_{1}$ 取 $s_{F}$、$A$ 取 $1$），得

$$
V_{P\text{-}D_{1}E_{1}F_{1}A}=\dfrac{1}{2}s_{F}\left(\dfrac{1}{4}s_{E}+\dfrac{1}{2}\right)=\dfrac{s_{E}s_{F}}{8}+\dfrac{s_{F}}{4}.
$$

故

$$
g(t)=\dfrac{V_{P\text{-}D_{1}E_{1}F_{1}A}}{V_{P\text{-}DEFA}}=\dfrac{s_{E}s_{F}}{6}+\dfrac{s_{F}}{3}=\dfrac{7t^{2}-2t}{3(3t-1)(5t-2)}.
$$

定义域要求六个交点都落在线段上（$0<s_{X}\le 1$）：由 $s_{F}\le 1$ 得 $t\ge\dfrac{2}{3}$，由 $s_{E}\le 1$ 得 $t\ge\dfrac{1}{2}$，又 $t\le 1$，且 $t\ne\dfrac{2}{5}$、$t\ne\dfrac{1}{3}$ 自动满足。故

$$
t\in\left(\dfrac{2}{3},\ 1\right).
$$


**点睛评析**：截面过定点 $A$ 与 $D_{1}$，本质是"绕定直线转平面"；把 $\dfrac{1}{s_{X}}$ 看作底面坐标的仿射函数，五条棱上的比例可一次反解到底——这是斜截棱锥的通法。
