#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MTEF → LaTeX 提取器（服务端用）

输入：docx 字节
输出：{ mediaPath: latex } 映射
     mediaPath 形如 "media/image10.wmf"（word/ 下的相对路径）
     latex 为 KaTeX 兼容的 $...$ 字符串

原理：Word 里 MathType 公式是 <w:object>：
    <v:imagedata r:id="rIdX"/>  → 显示用的 WMF 图
    <o:OLEObject r:id="rIdY"/>  → Equation.DSMT4 的 MTEF 数据
  两者配对，OLE 里才是真正的公式结构（MTEF），直接翻译成 LaTeX。
"""
import re
import sys
import os
import json

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mtef_pkg import mtef

# ---------------- KaTeX 兼容性清洗 ----------------

# Unicode 数学符号 → LaTeX 命令
UNI2TEX = {
    '≤': r'\leq', '≥': r'\geq', '≠': r'\neq', '≈': r'\approx',
    '≡': r'\equiv', '∞': r'\infty', '→': r'\rightarrow', '←': r'\leftarrow',
    '⇒': r'\Rightarrow', '⇔': r'\Leftrightarrow', '∈': r'\in',
    '∉': r'\notin', '⊂': r'\subset', '∪': r'\cup', '∩': r'\cap',
    '∅': r'\emptyset', '∀': r'\forall', '∃': r'\exists',
    '⊥': r'\perp', '∥': r'\parallel', '∠': r'\angle', '°': r'^\circ',
    '∑': r'\sum', '∏': r'\prod', '∫': r'\int', '∂': r'\partial',
    '∇': r'\nabla', '…': r'\ldots', '⋯': r'\cdots', '⋮': r'\vdots',
    'α': r'\alpha', 'β': r'\beta', 'γ': r'\gamma', 'δ': r'\delta',
    'ε': r'\varepsilon', 'ζ': r'\zeta', 'η': r'\eta', 'θ': r'\theta',
    'ι': r'\iota', 'κ': r'\kappa', 'λ': r'\lambda', 'μ': r'\mu',
    'ν': r'\nu', 'ξ': r'\xi', 'π': r'\pi', 'ρ': r'\rho',
    'σ': r'\sigma', 'τ': r'\tau', 'υ': r'\upsilon', 'φ': r'\varphi',
    'χ': r'\chi', 'ψ': r'\psi', 'ω': r'\omega',
    'Γ': r'\Gamma', 'Δ': r'\Delta', 'Θ': r'\Theta', 'Λ': r'\Lambda',
    'Ξ': r'\Xi', 'Π': r'\Pi', 'Σ': r'\Sigma', 'Φ': r'\Phi',
    'Ψ': r'\Psi', 'Ω': r'\Omega',
    '×': r'\times', '÷': r'\div', '±': r'\pm', '−': '-',
    '△': r'\triangle', '⊙': r'\odot', '⊗': r'\otimes',
    'ℝ': r'\mathbb{R}', 'ℕ': r'\mathbb{N}', 'ℤ': r'\mathbb{Z}',
    'ℚ': r'\mathbb{Q}', 'ℂ': r'\mathbb{C}',
    '′': "'", '″': "''", '∣': '|',
    '⊄': r'\not\subset', '⊆': r'\subseteq', '⊇': r'\supseteq',
    '⊕': r'\oplus', '⊗': r'\otimes', '⊙': r'\odot',
    '′': "'", '∀': r'\forall', '∃': r'\exists',
}

# 常见的 MathType 正体标记：\rm{...} / \rm{ }  → \mathrm{...}
RE_RM = re.compile(r'\\rm\s*\{([^{}]*)\}')
RE_IT = re.compile(r'\\it\s*\{([^{}]*)\}')
RE_BF = re.compile(r'\\bf\s*\{([^{}]*)\}')

# mtef-latex 输出的命令名集合（用于「命令后补空格」修复）
#
# 这里必须用「最长匹配扫描」而不是正则交替，原因：
#   多个命令互为前缀 —— in/infty、sin/sinh、cos/cosh、tan/tanh、
#   arc/arcsin、arccos/arctan、subset/subseteq、left/leftarrow、
#   right/rightarrow……
#   正则交替在「断言失败」时会回退到较短的前缀，
#   例如 \infty{ 先试 infty（下一个是 {，断言失败）→ 回退到 in
#   → 后面的 'f' 是字母 → 输出 "\in fty"，直接把命令拆坏。
#   所以 KNOWN_CMDS 按长度降序排列，用扫描方式取最长匹配。
KNOWN_CMDS = [
    'left', 'right', 'frac', 'sqrt', 'mathrm', 'mathit', 'mathbf', 'mathbb',
    'mathcal', 'mathfrak', 'angle', 'triangle', 'perp', 'parallel', 'infty',
    'emptyset', 'varnothing', 'cap', 'cup', 'subset', 'subseteq', 'supset',
    'neq', 'leq', 'geq', 'approx', 'equiv', 'sim', 'simeq', 'cong', 'propto',
    'pm', 'times', 'div', 'cdot', 'overrightarrow', 'overleftarrow',
    'overleftrightarrow', 'rightarrow', 'leftarrow', 'Rightarrow',
    'Leftarrow', 'leftrightarrow', 'Leftrightarrow', 'notin', 'in', 'forall',
    'exists', 'partial', 'nabla', 'sum', 'prod', 'int', 'oint', 'iint',
    'log', 'ln', 'exp', 'lim', 'max', 'min', 'sin', 'cos', 'tan', 'cot',
    'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
    'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta',
    'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'rho', 'sigma', 'tau',
    'upsilon', 'varphi', 'phi', 'chi', 'psi', 'omega',
    'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Phi', 'Psi',
    'Omega', 'ldots', 'cdots', 'vdots', 'ddots', 'prime', 'circ', 'quad',
    'qquad', 'binom', 'choose', 'text', 'mathop', 'overline', 'underline',
    'widehat', 'widetilde', 'vec', 'bar', 'hat', 'tilde',
    'overbrace', 'underbrace', 'overset', 'underset', 'substack', 'colon',
    'degree', 'ell', 'aleph', 'imath', 'jmath', 'Re', 'Im',
]
# 长名优先（扫描时取第一个匹配到的即最长）
KNOWN_CMDS.sort(key=len, reverse=True)


def _space_after_commands(s):
    """在 LaTeX 命令与紧随的字母之间插入空格（KaTeX 必需）

    例：\\triangleABM → \\triangle ABM
    用最长匹配扫描而非正则交替，避免前缀命令互相拆坏。
    """
    out = []
    i = 0
    n = len(s)
    while i < n:
        if s[i] == '\\' and i + 1 < n:
            matched = None
            for c in KNOWN_CMDS:
                if s.startswith('\\' + c, i):
                    matched = c
                    break
            if matched:
                out.append('\\' + matched)
                i += 1 + len(matched)
                # 后面紧跟字母 → 补一个空格分隔命令名
                if i < n and s[i].isalpha():
                    out.append(' ')
                continue
        out.append(s[i])
        i += 1
    return ''.join(out)


# mtef-latex 的 \overset 输出缺少参数括号：\overset\rightarrow { a }
# 正确写法应为 \overset{\rightarrow}{a}
# 注意：必须在 _space_after_commands 之前处理，否则 \rightarrow 会被拆成 \right arrow
RE_OVERSET = re.compile(
    r'\\overset\s*\\(rightarrow|leftarrow|leftrightarrow|Leftarrow|Rightarrow)'
    r'\s*\{([^{}]*)\}'
)

# mtef-latex 的 \overrightarrow 等修饰符把主元丢在前面：
#   "b \overrightarrow"  →  "\overrightarrow{b}"
# 需要重排的修饰符
# 注意 lookbehind：不能是反斜杠或字母（那样主元本身是命令，如 \alpha\overrightarrow），
# 但允许前面是数字 —— "2b \overrightarrow" 的主元是 b。
RE_TRAIL_EMBELL = re.compile(
    r'(?<![\\A-Za-z])((?:\w|\{|\}|\\frac\s*\{[^{}]*\}\s*\{[^{}]*\}))'
    r'\s*\\(overrightarrow|overleftarrow|overleftrightarrow|overline|underline|'
    r'widehat|widetilde|hat|tilde|bar|vec|ddot|dddot)\s*(?![a-zA-Z{])'
)

# 嵌套下标：mtef 输出 "S_{ABF}_{1}"，KaTeX 报 "Double subscript"
# 正确语义是 S_{ABF_{1}}（下标里含下标）
RE_DOUBLE_SUB = re.compile(
    r'_\{([^{}]*)\}\s*_\{\s*_\{\s*([^{}]*?)\s*\}\s*\}'
)


def _fix_overset(s):
    """\\overset\\rightarrow { a } → \\overset{\\rightarrow}{a}

    注意：正则替换串里反斜杠要写成单个 \\（raw string），
    写成 \\\\ 会多出一个反斜杠，导致后续 \\rightarrow 被误拆成 "\\right arrow"。
    """
    return RE_OVERSET.sub(
        lambda m: '\\overset{\\%s}{%s}' % (m.group(1), m.group(2)), s)


def _fix_trailing_embell(s):
    """把 "x \\overrightarrow" 重排为 "\\overrightarrow{x}"

    mtef-latex 在处理 embellishment（箭头/上划线等）时，
    会把被修饰的主体输出在修饰符之前，且修饰符后不带参数，
    KaTeX 无法解析（"Unexpected end of input in a macro argument"）。
    这里按 LaTeX 语义重排。
    """
    def repl(m):
        base = m.group(1)
        cmd = m.group(2)
        base = base.strip()
        if not base:
            return m.group(0)
        # 花括号平衡检查：只重排单字符或简单命令，避免破坏复杂结构
        if base.startswith('{'):
            return '\\%s{%s}' % (cmd, base)
        if base.startswith('\\'):
            return '\\%s{%s}' % (cmd, base)
        # 单个字母/数字
        if len(base) == 1:
            return '\\%s{%s}' % (cmd, base)
        # 多字符且非花括号开头：可能是 \frac{}{} 之类已处理，或多字母变量
        return '\\%s{%s}' % (cmd, base)

    prev = None
    while prev != s:
        prev = s
        s = RE_TRAIL_EMBELL.sub(repl, s)
    return s


def to_katex(raw):
    """把 mtef-latex 的输出清洗成 KaTeX 可渲染的片段"""
    if not raw:
        return None
    s = raw.strip()

    # 去掉外层 $ ... $
    if s.startswith('$') and s.endswith('$') and len(s) >= 2:
        s = s[1:-1].strip()
    if not s:
        return None

    # \rm{x} → \mathrm{x}   \it{x} → \mathit{x}   \bf{x} → \mathbf{x}
    for _ in range(3):
        s = RE_RM.sub(lambda m: r'\mathrm{' + m.group(1) + '}', s)
        s = RE_IT.sub(lambda m: r'\mathit{' + m.group(1) + '}', s)
        s = RE_BF.sub(lambda m: r'\mathbf{' + m.group(1) + '}', s)

    # \sqrt[] {x} → \sqrt{x}   （空的可选参数 KaTeX 不接受）
    s = re.sub(r'\\sqrt\s*\[\s*\]', r'\\sqrt', s)

    # Unicode 符号 → LaTeX 命令（跳过已被 \ 保护的）
    def repl(m):
        ch = m.group(0)
        return UNI2TEX.get(ch, ch)
    s = re.sub(r'[^\x00-\x7f]', repl, s)

    # 公式里混入中文标点/全角符号（MathType 偶尔把逗号顿号当普通文本），
    # KaTeX 会报 "Unicode text character used in math mode"，转成数学等价物。
    s = s.replace('，', ',').replace('、', ',')
    s = s.replace('．', '.').replace('､', ',')
    s = s.replace('；', ';').replace('：', ':')
    s = s.replace('（', '(').replace('）', ')')
    s = s.replace('［', '[').replace('］', ']')
    s = s.replace('｛', '{').replace('｝', '}')

    # ---- 修复 mtef-latex 的两处输出缺陷 ----
    # 顺序很重要：\overset 必须先修，否则 \rightarrow 会被 _space_after_commands
    # 拆成 "\right arrow"（\right 是 KaTeX 的配对命令，会引发 "Expected 'EOF'"）
    s = _fix_overset(s)
    s = _fix_trailing_embell(s)

    # 嵌套下标合并：S_{ABF}_{1} → S_{ABF_{1}}
    s = RE_DOUBLE_SUB.sub(lambda m: '_{%s_{%s}}' % (m.group(1), m.group(2)), s)

    # ---- 关键修复：LaTeX 命令后必须跟非字母，否则被并进命令名 ----
    # 例：\triangleABM → \triangle ABM
    # （KaTeX 报 "Undefined control sequence: \triangleABM"）
    s = _space_after_commands(s)

    # 归一化空格：LaTeX 命令后的空格是分隔符，压缩但保留必要分隔
    s = re.sub(r'[ \t]+', ' ', s).strip()

    # 删除空的可选参数残留：\left . → \left.
    s = re.sub(r'\\left\s+\.', r'\\left.', s)
    s = re.sub(r'\\right\s+\.', r'\\right.', s)

    # \left\{ ... \right\} 里的花括号本身要转义（mtef 已输出 \{ \right \}，保持）
    # 去掉孤立的 \begin{array}{l} ... \end{array} 中多行带来的问题：保留即可

    # KaTeX 不支持 \begin{array}{l} 内的 \left| 这种组合？实际支持。
    # 但空 array 列格式 {l} → {c} 更安全
    s = s.replace(r'\begin{array}{l}', r'\begin{array}{l}')

    if not s:
        return None
    # 太短或只含空白 → 无效
    if len(re.sub(r'[\s\\{}]', '', s)) < 1:
        return None
    return s


def is_katex_safe(tex):
    """判断这段 LaTeX 用 KaTeX 渲染是否安全（不安全则降级回 SVG）

    KaTeX 渲染失败不会崩页面，但会显示红色错误文字，很难看。
    这里在服务端提前判断，把有问题的公式交给 SVG 兜底。
    """
    if not tex:
        return False
    s = tex

    # mtef-latex 对矩阵模板未实现，输出空列格式 \begin{array} {}，KaTeX 必错
    if re.search(r'\\begin\{array\}\s*\{\s*\}', s):
        return False
    # \begin{array} 必须有列格式且至少一列
    for m in re.finditer(r'\\begin\{array\}', s):
        rest = s[m.end():]
        if not re.match(r'\s*\{[^{}]*\}', rest):
            return False

    # 大括号平衡（忽略 \{ \} 转义）
    tmp = re.sub(r'\\[{}]', '', s)
    depth = 0
    for ch in tmp:
        if ch == '{':
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth < 0:
                return False
    if depth != 0:
        return False

    # 非法命令（KaTeX 不支持且常见的 mtef 产物）
    for bad in ('\\rm ', '\\it ', '\\bf ', '\\Font'):
        if bad in s:
            return False

    # 修饰符后没有参数（mtef 丢了主元）：\overrightarrow 结尾 / 后面不是 {
    # 这种 KaTeX 必报 "Unexpected end of input in a macro argument"
    for cmd in ('overrightarrow', 'overleftarrow', 'overline', 'widehat',
                'widehat', 'widetilde', 'hat', 'tilde', 'vec', 'bar'):
        if '\\' + cmd in s:
            for m in re.finditer(re.escape('\\' + cmd), s):
                rest = s[m.end():].lstrip()
                if not rest.startswith('{'):
                    return False

    return True


# ---------------- docx 解析 ----------------

RE_RELS = re.compile(r'<Relationship\b[^>]*?Id="([^"]+)"[^>]*?Target="([^"]+)"[^>]*?/>')
RE_OBJECT = re.compile(r'<w:object[\s\S]*?</w:object>|<w:pict[\s\S]*?</w:pict>')


def parse_rels(zip_bytes):
    import zipfile, io
    z = zipfile.ZipFile(io.BytesIO(zip_bytes))
    try:
        entry = z.getinfo('word/_rels/document.xml.rels')
    except KeyError:
        return {}
    xml = z.read('word/_rels/document.xml.rels').decode('utf-8', 'replace')
    out = {}
    for m in RE_RELS.finditer(xml):
        out[m.group(1)] = m.group(2)
    return out


def extract_latex_map(docx_bytes):
    """
    返回 { 'media/image10.wmf': '$latex$', ... }
    同时返回 stats
    """
    import zipfile, io
    z = zipfile.ZipFile(io.BytesIO(docx_bytes))
    try:
        doc = z.read('word/document.xml').decode('utf-8', 'replace')
    except KeyError:
        return {}, {'objects': 0, 'withOle': 0, 'ok': 0, 'fail': 0}

    rels = parse_rels(docx_bytes)

    out = {}
    n_obj = 0
    n_ole = 0
    n_ok = 0
    n_fail = 0
    n_unsafe = 0

    for m in RE_OBJECT.finditer(doc):
        block = m.group(0)
        n_obj += 1

        # 找出 imagedata（显示图）与 OLEObject（MTEF 数据）各自的 r:id
        img_rid = None
        ole_rid = None
        im = re.search(r'<v:imagedata[^>]*r:id="(rId\d+)"', block)
        if im:
            img_rid = im.group(1)
        om = re.search(r'<o:OLEObject[^>]*r:id="(rId\d+)"', block)
        if om:
            ole_rid = om.group(1)

        # 兜底：任一 r:id
        if not ole_rid:
            allr = re.findall(r'r:id="(rId\d+)"', block)
            if len(allr) >= 2:
                img_rid, ole_rid = allr[0], allr[1]
            elif allr:
                img_rid = ole_rid = allr[0]

        if not ole_rid or ole_rid not in rels:
            continue
        ole_target = rels[ole_rid]
        if 'embeddings' not in ole_target:
            continue

        # 媒体路径（用于和 SVG 渲染结果对齐）
        media_path = None
        if img_rid and img_rid in rels:
            media_path = rels[img_rid]
        n_ole += 1

        try:
            data = z.read('word/' + ole_target.replace('^\\./', '').lstrip('./'))
        except KeyError:
            try:
                data = z.read(ole_target)
            except KeyError:
                n_fail += 1
                continue

        try:
            obj, err = mtef.MTEF.OpenBytes(data)
            if err or obj is None:
                n_fail += 1
                continue
            raw = obj.Translate()
            tex = to_katex(raw)
            if not tex:
                n_fail += 1
                continue
            n_ok += 1
            if media_path:
                key = 'word/' + media_path.replace('^\\./', '').lstrip('./')
                if is_katex_safe(tex):
                    out[key] = tex
                else:
                    n_unsafe += 1
        except Exception:
            n_fail += 1
            continue

    return out, {'objects': n_obj, 'withOle': n_ole, 'ok': n_ok, 'fail': n_fail,
                 'unsafe': n_unsafe}


if __name__ == '__main__':
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument('docx')
    ap.add_argument('--json', action='store_true')
    a = ap.parse_args()
    b = open(a.docx, 'rb').read()
    m, st = extract_latex_map(b)
    if a.json:
        print(json.dumps({'map': m, 'stats': st}, ensure_ascii=False))
    else:
        print('stats:', st)
        for k, v in list(m.items())[:20]:
            print(' ', k, '→', v)
