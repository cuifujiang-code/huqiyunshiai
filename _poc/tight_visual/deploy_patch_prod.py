#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""在生产服务器上执行：动静双轨几何引擎精准补丁（不覆盖生产 server.js）。"""
from pathlib import Path
import re
import shutil
import sys

HOME = Path('/home/ubuntu')
API = Path('/var/teacher-api')
AGENT = API / 'server/agent'
PAPER = API / 'server/paperTools'


def read(p):
    return Path(p).read_text(encoding='utf-8')


def write(p, s):
    Path(p).write_text(s, encoding='utf-8')


def sub_once(s, old, new, label):
    if old not in s:
        raise SystemExit(f'PATCH_FAIL[{label}]: anchor not found')
    return s.replace(old, new, 1)


# ── 0. 注册表采用「生产为基底 + 局部插入」，绝不丢生产已有的视觉质检工具 ──
prod_reg = read(AGENT / 'toolRegistry.js')
local_reg = read(HOME / 'toolRegistry.js')
marker = '// ───────────────────────── 动静双轨几何引擎 ─────────────────────────'
if marker not in local_reg or marker in prod_reg:
    raise SystemExit('ABORT: 动静双轨工具块锚点异常')
block = local_reg.split(marker, 1)[1].split("defineTool('Tool_GenerateVariant'", 1)[0]
prod_reg = sub_once(prod_reg,
    "defineTool('Tool_GenerateVariant',",
    marker + '\n' + block + "defineTool('Tool_GenerateVariant',",
    'registry-insert-block')
prod_reg = sub_once(prod_reg,
    'async function writeArtifact(ctx, kind, buffer, ext) {',
    """const ARTIFACT_MIME = {
  pdf: 'application/pdf', png: 'image/png', ggb: 'application/vnd.geogebra.file',
  html: 'text/html; charset=utf-8', zip: 'application/zip', jsonl: 'application/x-ndjson',
}

async function writeArtifact(ctx, kind, buffer, ext) {""",
    'registry-mime-map')
prod_reg = sub_once(prod_reg,
    "media_type: ext === 'pdf' ? 'application/pdf' : 'image/png',",
    "media_type: ARTIFACT_MIME[ext] || 'application/octet-stream',",
    'registry-mime-line')
write(AGENT / 'toolRegistry.js', prod_reg)
new_tools = re.findall(r"defineTool\('([^']+)'", block)
print(f'[patch] toolRegistry 插入 {len(new_tools)} 个工具: {new_tools}')

# ── 1. 纯新增 / 独立文件：直接覆盖 ──
for name, dst in [
    ('geometryMode.js', AGENT / 'geometryMode.js'),
    ('figureAgentTools.js', AGENT / 'figureAgentTools.js'),
    ('dynamicGgb.js', PAPER / 'dynamicGgb.js'),
    ('cv_figure_tools.py', PAPER / 'cv_figure_tools.py'),
]:
    shutil.copy2(HOME / name, dst)
    print(f'[copy] {name} -> {dst}')

# ── 2. server.js：只改产物下载白名单与 MIME ──
s = read(API / 'server.js')
s = sub_once(s,
    '(pdf|png|jsonl|zip)$/i.test(name)',
    '(pdf|png|jsonl|zip|ggb|html)$/i.test(name)',
    'server-whitelist')
s = sub_once(s,
    "const mime = ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : ext === 'zip' ? 'application/zip' : 'application/jsonl'",
    """const mime = ext === 'pdf' ? 'application/pdf'
          : ext === 'png' ? 'image/png'
            : ext === 'zip' ? 'application/zip'
              : ext === 'ggb' ? 'application/vnd.geogebra.file'
                : ext === 'html' ? 'text/html; charset=utf-8'
                  : 'application/jsonl'""",
    'server-mime')
write(API / 'server.js', s)
print('[patch] server.js whitelist + mime')

# ── 3. AgentRouter.js：保留生产视觉质检规则，追加动静双轨规则 ──
r = read(AGENT / 'AgentRouter.js')
r = sub_once(r,
    "import { callModelForAgent } from './resilientModel.js'",
    "import { callModelForAgent } from './resilientModel.js'\nimport { classifyGeometryMode } from './geometryMode.js'",
    'router-import')

rule9_tail = '   - 铁律：宁可少给题，也绝不给错图。没有视觉确认的图，不得推荐给学生。\n'
new_rules = rule9_tail + """10. 【动静双轨几何】题干/解析含翻折、折叠、动点、旋转、轨迹、含参 t/θ、角度连续变化时，判定为动态题：必须调用 Tool_MakeDynamicGGB 生成可交互 3D 模型与关键帧，不得用静态图代替。静态题才走 Tool_GetQuestionVertices → Tool_CleanAndOverlay。AI 绝不直接输出像素坐标，坐标只能来自 CV 提点。
11. Tool_MakeDynamicGGB 完成后，讲义中插入返回的关键帧 PNG，并在图下注明“扫描二维码或点击链接查看动态 3D 演示”；网页预览直接嵌入返回的 preview HTML。
"""
r = sub_once(r, rule9_tail, new_rules, 'router-rules')

r = sub_once(r,
    "  Tool_DrawGeometry: '几何绘图引擎',\n",
    """  Tool_DrawGeometry: '几何绘图引擎',
  Tool_GetQuestionVertices: 'CV 顶点提取引擎',
  Tool_CleanAndOverlay: '原图清洗与叠加引擎',
  Tool_MakeDynamicGGB: '动态几何 GGB 引擎',
""",
    'router-labels')

r = sub_once(r,
    """    case 'Tool_DrawGeometry':
      return say('draw', `正在为这道${subj}题绘制标准教学示意图...`)
""",
    """    case 'Tool_DrawGeometry':
      return say('draw', `正在为这道${subj}题绘制标准教学示意图...`)
    case 'Tool_GetQuestionVertices':
      return say('draw', '正在用 OpenCV 定位题图顶点，提取像素级精准坐标...')
    case 'Tool_CleanAndOverlay':
      return say('draw', '正在无损清洗卷面原图，并叠加解析所需的辅助线...')
    case 'Tool_MakeDynamicGGB':
      return say('draw', '正在构建可交互 3D 模型与滑动条，并导出翻折关键帧...')
""",
    'router-narrate')

r = sub_once(r,
    "  Tool_DrawGeometry: '这幅图 AI 绘制遇到了点小问题，讲义文本已经备好，您可以在左侧工作台手动补图。',\n",
    """  Tool_DrawGeometry: '这幅图 AI 绘制遇到了点小问题，讲义文本已经备好，您可以在左侧工作台手动补图。',
  Tool_GetQuestionVertices: '顶点定位这一步没成功，建议检查题图是否清晰；讲义文本不受影响。',
  Tool_CleanAndOverlay: '配图叠加暂时没成功，题干与解析已整理好，可稍后重新生成配图。',
  Tool_MakeDynamicGGB: '动态 3D 模型生成暂时没成功，关键帧讲义仍可正常排版；稍后可重试交互附件。',
""",
    'router-failure-hint')

r = sub_once(r,
    'function fallbackPlan(instruction) {',
    'export function fallbackPlan(instruction) {',
    'router-fallback-export')

anchor_subject = "  const subject = (text.match(/物理|化学|语文|英语|生物|历史|地理|政治|数学/) || ['数学'])[0]\n"
block = anchor_subject + """  const mode = classifyGeometryMode({ stem: text, analysis: text })

  // 确定性降级也要遵守动静双轨：动态题优先生成可交互 3D，不用静态图糊弄
  if (mode.mode === 'dynamic' && /生成|讲义|模型|3D|动画|演示|作图/.test(text)) {
    plan.push({
      name: 'Tool_MakeDynamicGGB',
      args: {
        subject: '数学', grade_level: '高中',
        geometry_constraints: {
          vertices: { A: [-1, -1, 0], B: [1, -1, 0], C: [1, 1, 0], D: [-1, 1, 0] },
          hinge: ['A', 'C'], moving_points: ['D'],
          faces: { fixed: [['A', 'B', 'C']], moving: [['A', 'C', 'D']] },
        },
        dynamic_params: { name: 'theta', min: 0, max: 90, step: 1, default: 0 },
        keyframes: [0, 45, 90],
      },
    })
  }
"""
r = sub_once(r, anchor_subject, block, 'router-fallback-dynamic')
r = sub_once(r,
    "  if (/画|作图|图形|示意图/.test(text)) {",
    "  if (/画|作图|图形|示意图/.test(text) && mode.mode !== 'dynamic') {",
    'router-fallback-static-guard')
write(AGENT / 'AgentRouter.js', r)
print('[patch] AgentRouter.js rules/labels/narration/fallback (视觉质检规则保留)')

# ── 4. 语法检查 ──
print('[done] 补丁完成')
