#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""gua 交付前门禁（preflight）—— 一条命令跑完 checklist 的 A–G 组。

**为什么需要它**：`references/checklist.md` 是「软门」——靠模型自觉逐条执行，
弱模型完全可以跳过 B–E 组直接交付。本脚本把它变成**硬门**：退出码非 0 就不该
交付（可直接进 CI / 自动化流程）。

设计原则（三条，都是踩过的坑换来的）：

1. **不跑不许交** —— 任一门禁 FAIL → 退出码 1。
2. **不静默假通过** —— 每项都打印 PASS / FAIL / SKIP / WARN + 实测值；
   SKIP 必须带原因；加 `--strict` 则 SKIP 也算 FAIL。之所以强调这点，是因为
   本 skill 家族最怕的失败模式就是「编译 0 error、日志干净、输出却是错的」：
   缺字形被 xeCJK 静默吞掉、BSD grep 的 `\\|` 静默返回空、图片静默错配。
3. **只读为主** —— 不改 `.tex`；中间件只有显式 `--clean` 才删。

门禁分组（与 `references/checklist.md` 对齐）：

  A 环境      A1 xelatex  A2 模板同层  A3 三族字体
  B 输入结构  B1 题数对账(B4)  B2 环境配对  B3 图数对账  B4 学生版无答案开关
  E-1 源码图  E1.2 图零缺失  E1.3 图显示比例(需 --source)
  C 落笔      C1 缺字形高危字符  C2 `\\djyproblem[题干]` 误用
  G 风格合规  G1 stylelint（风格包判据；可自动修/结构失败 → FAIL，提醒 → WARN）
  D 编译      D1 两遍编译  D2 `^!`==0  D3 Missing==0  D4 Overfull==0  D5 PDF 有效
  E 落版      E1 题号连续  E2 无答案区  E3 图-题全局配对(probe pair)

用法：

  # 最小用法（工作区 = .tex 所在目录）
  python3 preflight.py "42周 滚动测试2.tex" --expect-problems 15

  # 全套（含图-题配对，需源卷 PDF 与 fig/）
  python3 preflight.py 卷.tex --expect-problems 15 --expect-figures 13 \\
      --source "源卷.docx" --fig-dir fig --stem "42周 滚动测试2"

  # 教师版（反向校验：必须有答案区）
  python3 preflight.py 卷.tex --mode answer --expect-problems 15

  # 严格模式：SKIP 也当 FAIL（CI 用）
  python3 preflight.py 卷.tex --expect-problems 15 --strict

  # 跳组：--skip-compile（D）/ --no-probe（E3）/ --no-style（G1）
  python3 preflight.py 卷.tex --expect-problems 15 --skip-compile --no-style

  # 机器可读
  python3 preflight.py 卷.tex --expect-problems 15 --json

退出码：0 = 全过；1 = 有 FAIL（或 --strict 下有 SKIP）；2 = 用法/环境错误。

注：本脚本与 `probe.py` / `check_risky_glyphs.py` / `stylelint.py` 同属「三个 skill 共用」的
   脚本族（`sync_vendor.py` 的 `SHARED_FILES`）。它会**自适应搜索**这几个脚本
    的位置：同目录 → vendor 镜像 → 同级 skill。找不到时该子项 SKIP 并说明原因
    （不阻塞），加 `--strict` 才会因缺件失败。
"""

import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

PASS, FAIL, SKIP, WARN = "PASS", "FAIL", "SKIP", "WARN"
ICON = {PASS: "[PASS]", FAIL: "[FAIL]", SKIP: "[SKIP]", WARN: "[WARN]"}

# 编译中间件（--clean 时删；只留 .tex / .pdf）
JUNK_EXTS = (".aux", ".log", ".toc", ".out", ".synctex.gz", ".fls",
             ".fdb_latexmk", ".nav", ".snm", ".vrb")

# 三族必备字体（按系统字体名加载，见 template_conventions.md §6）
FONT_KEYS = ("SourceHanSerifSC", "SourceHanSansCN", "LXGWWenKai")
FONT_LABEL = "思源宋体 SC / 思源黑体 CN / 霞鹜文楷"

# 学生版不得出现的答案区标志
ANSWER_MARKERS = ("参考答案", "【详解】", "答案与解析", "解析）")


class Report:
    """收集门禁结果并负责打印 / 汇总 / 退出码。"""

    def __init__(self, title, mode, workdir, strict=False):
        self.title = title
        self.mode = mode
        self.workdir = workdir
        self.strict = strict
        self.items = []          # (group, code, status, label, detail)
        self.group = None

    def section(self, name):
        self.group = name

    def add(self, code, status, label, detail=""):
        self.items.append((self.group, code, status, label, detail))
        return status

    # ---- 打印 ----
    def render(self, stream=sys.stdout):
        w = stream.write
        w("=" * 78 + "\n")
        w(f"gua 交付前门禁 (preflight)  ·  {self.title}\n")
        w("=" * 78 + "\n")
        w(f"工作区 : {self.workdir}\n")
        w(f"档位   : {'教师版 / printanswer' if self.mode == 'answer' else '学生版（不带答案）'}\n")
        last = None
        for grp, code, status, label, detail in self.items:
            if grp != last:
                w(f"\n{grp}\n")
                last = grp
            w(f"  {ICON[status]} {code:<4} {label:<22} {detail}\n")

    def counts(self):
        c = {PASS: 0, FAIL: 0, SKIP: 0, WARN: 0}
        for _, _, s, _, _ in self.items:
            c[s] += 1
        return c

    def exit_code(self):
        c = self.counts()
        bad = c[FAIL] + (c[SKIP] if self.strict else 0)
        return 1 if bad else 0

    def summary(self):
        c = self.counts()
        tail = f"{c[PASS]} 过 / {c[FAIL]} 失败 / {c[WARN]} 警告 / {c[SKIP]} 跳过"
        if self.strict and c[SKIP]:
            tail += "（--strict：SKIP 计为失败）"
        return tail


# --------------------------------------------------------------------------
# 定位共用脚本（同目录 → vendor 镜像 → 同级 skill）
# --------------------------------------------------------------------------
def find_sibling_script(name):
    here = Path(__file__).resolve().parent
    skill = here.parent
    skills_root = skill.parent
    cands = [here / name]
    cands += sorted(skill.glob(f"vendor/*/scripts/{name}"))
    if skills_root.is_dir():
        cands += sorted(skills_root.glob(f"*/scripts/{name}"))
        cands += sorted(skills_root.glob(f"*/vendor/*/scripts/{name}"))
    for c in cands:
        if c.is_file():
            return c
    return None


def run(cmd, **kw):
    """跑子进程，返回 (returncode, stdout+stderr)。"""
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, **kw)
        return p.returncode, (p.stdout or "") + (p.stderr or "")
    except FileNotFoundError:
        return 127, f"命令不存在：{cmd[0]}"
    except Exception as e:                                    # noqa: BLE001
        return 128, f"{type(e).__name__}: {e}"


# --------------------------------------------------------------------------
# A 组 —— 环境
# --------------------------------------------------------------------------
def group_a(rep, args, tex_path):
    rep.section("A 环境（开工前）")

    # A1 XeLaTeX
    xelatex = shutil.which("xelatex")
    if xelatex:
        rc, out = run([xelatex, "--version"])
        ver = ""
        m = re.search(r"XeTeX\s+([0-9.]+)", out)
        if m:
            ver = f"XeTeX {m.group(1)}"
        rep.add("A1", PASS, "XeLaTeX 可用", f"{xelatex}  {ver}".strip())
    else:
        rep.add("A1", FAIL, "XeLaTeX 可用",
                "PATH 里没有 xelatex —— 装 TeX Live / MacTeX，或改用 Overleaf")
        return None

    # A2 模板同层（.tex 所在目录要有 .cls + guaStyles.sty）
    work = tex_path.parent
    cls = sorted(glob.glob(str(work / "gua*.cls")))
    sty = (work / "guaStyles.sty").is_file()
    if cls and sty:
        names = " + ".join(Path(c).name for c in cls)
        rep.add("A2", PASS, "模板同层", f"{names} + guaStyles.sty")
    else:
        missing = []
        if not cls:
            missing.append("gua*.cls")
        if not sty:
            missing.append("guaStyles.sty")
        rep.add("A2", FAIL, "模板同层",
                f"缺 {'、'.join(missing)}（应在 {work}）—— 见 Step 0 资产还原")
    return xelatex


# --------------------------------------------------------------------------
# A3 —— 三族字体（尽力而为；真伪由 D 组日志兜底）
# --------------------------------------------------------------------------
def group_a3_fonts(rep):
    """检测三族字体是否装在系统里。

    优先 `fc-list`（跨平台）；不可用时回退到扫描常见字体目录（macOS/Linux）。
    两者都不可用 → SKIP，并明确指向由 D 组兜底，**不静默跳过**。
    """
    names = set()
    method = None

    fc = shutil.which("fc-list")
    if fc:
        rc, out = run([fc, ":", "family"])
        if rc == 0:
            method = "fc-list"
            names = {ln.split(",")[0].strip().replace(" ", "").lower()
                     for ln in out.splitlines()}

    if not names:
        dirs = [Path.home() / "Library/Fonts", Path("/Library/Fonts"),
                Path("/System/Library/Fonts"), Path.home() / ".fonts",
                Path("/usr/share/fonts"), Path("/usr/local/share/fonts")]
        # P2-10 修复：补上 Windows 字体目录，避免误报缺字体。
        if os.name == "nt":
            windir = os.environ.get("WINDIR", r"C:\Windows")
            dirs.insert(0, Path(windir) / "Fonts")
        files = []
        for d in dirs:
            if d.is_dir():
                try:
                    files += [p.name for p in d.iterdir()]
                except OSError:
                    pass
        if files:
            method = "字体目录扫描"
            names = {f.replace(" ", "").lower() for f in files}

    if not names:
        rep.add("A3", SKIP, "三族字体",
                "fc-list 不可用且字体目录不可读 —— 真伪由 D3(Missing character) / "
                "D2(fontspec 报错) 兜底")
        return

    blob = " ".join(names)
    hit = {k: (k.lower() in blob) for k in FONT_KEYS}
    if all(hit.values()):
        rep.add("A3", PASS, "三族字体", f"齐全（{method}）：{FONT_LABEL}")
    else:
        lack = [k for k, v in hit.items() if not v]
        rep.add("A3", FAIL, "三族字体",
                f"缺 {len(lack)} 族（{', '.join(lack)}）—— fontspec 会报 font not found；"
                f"安装包见 gua-learningplan-organizer/assets/fonts/")


# --------------------------------------------------------------------------
# B 组 —— 输入与结构（纯文本层，不需要编译）
# --------------------------------------------------------------------------
def count_env(tex, name):
    return len(re.findall(rf"\\begin\{{{name}\}}", tex)), \
           len(re.findall(rf"\\end\{{{name}\}}", tex))


def group_b(rep, args, tex):
    rep.section("B 输入与结构")

    # B1 题数对账（= checklist §0 那格）
    nb, ne = count_env(tex, "djyproblem")
    if args.expect_problems is None:
        rep.add("B1", SKIP, "题数对账",
                f"未给 --expect-problems（本卷实测 {nb} 个 djyproblem）—— "
                f"请自己把源卷题号点一遍，不要抄上一卷的")
    elif nb == args.expect_problems:
        rep.add("B1", PASS, "题数对账", f"tex {nb} == 源卷 {args.expect_problems}")
    else:
        rep.add("B1", FAIL, "题数对账",
                f"tex {nb} != 源卷 {args.expect_problems}"
                f"（差 {nb - args.expect_problems:+d}）—— 检查是否漏排/多排整题")

    # B2 环境配对
    if nb == ne:
        rep.add("B2", PASS, "djyproblem 配对", f"begin=end={nb}")
    else:
        rep.add("B2", FAIL, "djyproblem 配对", f"begin={nb} 但 end={ne} —— 有未闭合环境")

    # B3 图数对账
    figs = len(re.findall(r"\\includegraphics", tex))
    if args.expect_figures is None:
        rep.add("B3", SKIP, "图数对账", f"未给 --expect-figures（本卷实测 {figs} 处 includegraphics）")
    elif figs == args.expect_figures:
        rep.add("B3", PASS, "图数对账", f"tex {figs} == 预期 {args.expect_figures}")
    else:
        rep.add("B3", FAIL, "图数对账",
                f"tex {figs} != 预期 {args.expect_figures}（差 {figs - args.expect_figures:+d}）")

    # B4 档位与答案开关
    want_print = re.search(r"\\documentclass\s*\[[^\]]*printanswer", tex)
    if args.mode == "student":
        if want_print:
            rep.add("B4", FAIL, "档位/答案开关", "学生版却带 printanswer —— 去掉该选项")
        else:
            rep.add("B4", PASS, "档位/答案开关", "无 printanswer（学生版）")
    else:
        if want_print:
            rep.add("B4", PASS, "档位/答案开关", "带 printanswer（教师版）")
        else:
            rep.add("B4", WARN, "档位/答案开关",
                    "教师版但未带 printanswer —— 答案/解析不会显示")


# --------------------------------------------------------------------------
# E-1 —— 源码层的图片自检（清单 E1.2 / E1.3）
# --------------------------------------------------------------------------
def group_e1_source(rep, args, tex_path):
    """E1.2 图零缺失（tex 引用 vs fig/ 实存）；E1.3 图显示比例（需 --source）。

    E1.3 委托 `probe.py figcheck`（它比 docx `wp:extent` 的 ar 与 fig 原图像素 ar）。
    两者都在 checklist 的 E-1 组里，且都**判不了「对不对」只判「在不在一/比不比例」**，
    所以是硬门；归属正确性仍归 probe pair（E3）与人工目视。
    """
    rep.section("E-1 源码层（图）")

    fig_dir = tex_path.parent / args.fig_dir
    tex = tex_path.read_text(encoding="utf-8", errors="replace")
    refs = re.findall(r"\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}", tex)
    base = sorted({os.path.basename(r) for r in refs})
    if not refs:
        rep.add("E1.2", WARN, "图片零缺失", "tex 里没有 \\includegraphics")
    else:
        absent = [r for r in base if not (fig_dir / r).is_file()]
        if absent:
            rep.add("E1.2", FAIL, "图片零缺失",
                    f"缺 {len(absent)}/{len(base)} 个（{args.fig_dir}/ 里找不到）："
                    f"{', '.join(absent[:3])}{' …' if len(absent) > 3 else ''}")
        else:
            rep.add("E1.2", PASS, "图片零缺失", f"{len(base)} 个引用文件都在 {args.fig_dir}/")

    probe = find_sibling_script("probe.py")
    if not args.source:
        rep.add("E1.3", SKIP, "图显示比例", "未给 --source <源.docx>（无法比对 wp:extent）")
        return
    if not probe:
        rep.add("E1.3", SKIP, "图显示比例", "未找到 probe.py（同目录 / vendor / 同级 skill 都没有）")
        return
    cmd = [sys.executable, str(probe), "figcheck", "--tex", str(tex_path),
           "--fig-dir", args.fig_dir, "--src", args.source]
    rc, out = run(cmd, cwd=str(tex_path.parent))
    # 解析 figcheck 的稳定小结行：`# SUMMARY missing=N bad=M shown=K`
    m = re.search(r"#\s*SUMMARY\s+missing=(\d+)\s+bad=(\d+)\s+shown=(\d+)", out)
    if not m:
        rep.add("E1.3", WARN, "图显示比例", f"figcheck 未给出小结：{out.strip()[-70:]}")
        return
    bad, shown = int(m.group(2)), int(m.group(3))
    if shown == 0:
        rep.add("E1.3", SKIP, "图显示比例",
                "没有可对上的图（media 与 fig/ 未 md5 匹配，先跑 probe.py media-map）")
    elif bad:
        rep.add("E1.3", FAIL, "图显示比例",
                f"{bad}/{shown} 张 |Δar|>0.05 —— 源文拖拽拉伸过，改用 width=Xcm,height=Ycm")
    else:
        rep.add("E1.3", PASS, "图显示比例", f"{shown} 张 |Δar|<=0.05")


# --------------------------------------------------------------------------
# C 组 —— 落笔（缺字形高危字符）
# --------------------------------------------------------------------------
def group_c(rep, args, tex_path):
    rep.section("C 落笔")

    script = find_sibling_script("check_risky_glyphs.py")
    if not script:
        rep.add("C1", SKIP, "缺字形高危字符",
                "未找到 check_risky_glyphs.py（同目录 / vendor / 同级 skill 都没有）")
    else:
        rc, out = run([sys.executable, str(script), str(tex_path)])
        if rc == 0:
            rep.add("C1", PASS, "缺字形高危字符", f"干净（{script.name}）")
        elif rc == 1:
            first = [ln.strip() for ln in out.splitlines() if ln.strip().startswith("[X]")]
            rep.add("C1", FAIL, "缺字形高危字符",
                    f"{first[0] if first else '发现高危字符'} —— 详见 {script.name} 原始输出")
        else:
            rep.add("C1", WARN, "缺字形高危字符", f"脚本退出码 {rc}（异常）：{out.strip()[:80]}")

    # C2 `\djyproblem[题干]` 误用（题干必须写在环境首行，不能塞进可选参数）
    bad = re.findall(r"\\djyproblem\s*\[[^\]]{4,}\]", tex_path.read_text(encoding="utf-8"))
    if bad:
        rep.add("C2", FAIL, "djyproblem[题干] 误用",
                f"{len(bad)} 处 —— 可选参数必须留空，题干写进环境首行：{bad[0][:40]}…")
    else:
        rep.add("C2", PASS, "djyproblem[题干] 误用", "无")


# --------------------------------------------------------------------------
# G 组 —— 风格合规（stylelint：把 dongjy-tex 风格包压成可执行判据）
# --------------------------------------------------------------------------
def group_g(rep, args, tex_path):
    """G1 风格合规（`stylelint.py`，只读，不改 .tex）。

    判据来源：`dongjy-tex-style/dongjy-tex-rules.json`（44 条）+ gua `references/`
    的明文裁定。**只看能机械判定的部分** —— 图位按题型、根号罩谁、A/B 档笔误等
    仍归 LLM / PDF 几何（`probe figcheck` / `verify_diff`），不在本组。

    失败口径（三档，与 `stylelint.py --list` 一致）：
      * 可自动修（F 档）= 还没跑 `--fix`     → **FAIL**（跑一次就没了，别带着交付）
      * 结构失败（R 档 FAIL）＝ 需要人判断   → **FAIL**
      * 提醒（WARN）＝ 有语境依赖、可能有意为之 → WARN，**不阻塞**
      * 仅记录（INFO）＝ 语料实测与风格包**相反** → **不计入**；
        这类（行内数学空格）本门禁不替作者裁决，只报数字（见 stylelint.py docstring）
    """
    rep.section("G 风格合规")

    if args.no_style:
        rep.add("G1", SKIP, "风格合规(stylelint)", "--no-style")
        return

    script = find_sibling_script("stylelint.py")
    if not script:
        rep.add("G1", SKIP, "风格合规(stylelint)",
                "未找到 stylelint.py（同目录 / vendor / 同级 skill 都没有）")
        return

    rc, out = run([sys.executable, str(script), "--quiet", str(tex_path)])
    if rc == 2:
        rep.add("G1", WARN, "风格合规(stylelint)",
                f"脚本异常（退出码 2）：{out.strip()[:80]}")
        return

    m = re.search(r"# SUMMARY\s+mode=(\S+)\s+files=(\d+)\s+fixable=(\d+)\s+"
                  r"fail=(\d+)\s+warn=(\d+)\s+info=(\d+)", out)
    if not m:
        rep.add("G1", WARN, "风格合规(stylelint)",
                f"没读到 SUMMARY 行（退出码 {rc}）：{out.strip()[:80]}")
        return

    fixable, fail, warn, info = (int(m.group(i)) for i in (3, 4, 5, 6))
    detail = f"可自动修 {fixable} / 失败 {fail} / 提醒 {warn} / 仅记录 {info}"
    if fixable or fail:
        hint = []
        if fixable:
            hint.append(f"跑 `{script.name} --fix`")
        if fail:
            hint.append(f"逐处看 `{script.name} \"{tex_path.name}\"`")
        rep.add("G1", FAIL, "风格合规(stylelint)",
                detail + ("；" + "；".join(hint) if hint else ""))
    elif warn:
        rep.add("G1", WARN, "风格合规(stylelint)", detail)
    else:
        rep.add("G1", PASS, "风格合规(stylelint)", detail)


# --------------------------------------------------------------------------
# D 组 —— 编译（两遍 + 三条日志口径）
# --------------------------------------------------------------------------
def group_d(rep, args, tex_path, xelatex):
    rep.section("D 编译")

    if args.skip_compile:
        for code, label in (("D1", "两遍编译"), ("D2", "硬错误 ^!"),
                            ("D3", "Missing character"), ("D4", "Overfull")):
            rep.add(code, SKIP, label, "--skip-compile")
        done = tex_path.with_suffix(".pdf")
        if done.is_file():
            rep.add("D5", PASS, "PDF 有效",
                    f"复用已有 {done.name}（{done.stat().st_size / 1024:.0f} KB，未重编译）")
            return done
        rep.add("D5", FAIL, "PDF 有效", "--skip-compile 但同目录没有 PDF 可检")
        return None

    if not xelatex:
        for code, label in (("D1", "两遍编译"), ("D2", "硬错误 ^!"),
                            ("D3", "Missing character"), ("D4", "Overfull"),
                            ("D5", "PDF 有效")):
            rep.add(code, SKIP, label, "无 xelatex")
        return None

    work = tex_path.parent
    stem = tex_path.stem
    cmd = [xelatex, "-interaction=nonstopmode", "-halt-on-error", tex_path.name]

    rcs = []
    for i in (1, 2):
        # -halt-on-error 只在第一遍用：第二遍若因交叉引用报错也该看到完整日志
        c = cmd if i == 1 else [xelatex, "-interaction=nonstopmode", tex_path.name]
        rc, _ = run(c, cwd=str(work))
        rcs.append(rc)

    log = work / f"{stem}.log"
    pdf = work / f"{stem}.pdf"

    if rcs[0] != 0:
        rep.add("D1", FAIL, "两遍编译", f"第 1 遍退出码 {rcs[0]}（见 {log.name}）")
    elif rcs[1] != 0:
        rep.add("D1", WARN, "两遍编译", f"第 1 遍 0、第 2 遍 {rcs[1]}（通常是交叉引用，无碍）")
    else:
        rep.add("D1", PASS, "两遍编译", "两遍均退出码 0")

    if not log.is_file():
        rep.add("D2", FAIL, "硬错误 ^!", f"没有 {log.name} —— 编译根本没跑起来")
        rep.add("D3", SKIP, "Missing character", "无日志")
        rep.add("D4", SKIP, "Overfull", "无日志")
        rep.add("D5", SKIP, "PDF 有效", "无日志")
        return pdf

    text = log.read_text(encoding="utf-8", errors="replace")

    errs = re.findall(r"(?m)^!.*$", text)
    if errs:
        rep.add("D2", FAIL, "硬错误 ^!", f"{len(errs)} 条，首条：{errs[0][:70]}")
    else:
        rep.add("D2", PASS, "硬错误 ^!", "0 条")

    n_miss = text.count("Missing character")
    if n_miss:
        rep.add("D3", FAIL, "Missing character",
                f"{n_miss} 处 —— 缺字形被静默吞掉（编译 0 error 但输出空白/错字）")
    else:
        rep.add("D3", PASS, "Missing character", "0 处")

    n_over = len(re.findall(r"Overfull \\hbox", text))
    n_under = len(re.findall(r"Underfull \\hbox", text))
    if n_over:
        rep.add("D4", FAIL, "Overfull", f"{n_over} 处（硬门，必须为 0）；Underfull {n_under} 处（非阻断）")
    else:
        rep.add("D4", PASS, "Overfull", f"0 处；Underfull {n_under} 处（非阻断）")

    if pdf.is_file() and pdf.stat().st_size > 0:
        rep.add("D5", PASS, "PDF 有效", f"{pdf.name}  {pdf.stat().st_size / 1024:.0f} KB")
    else:
        rep.add("D5", FAIL, "PDF 有效", "PDF 未生成或为 0 字节")
        return None
    return pdf


# --------------------------------------------------------------------------
# E 组 —— 落版自检（读成品 PDF）
# --------------------------------------------------------------------------
def pdf_text(pdf):
    try:
        import pymupdf  # noqa: PLC0415
    except ImportError:
        return None, "未安装 pymupdf（pip install pymupdf）"
    try:
        with pymupdf.open(str(pdf)) as doc:
            return "\n".join(p.get_text() for p in doc), None
    except Exception as e:                                    # noqa: BLE001
        return None, f"{type(e).__name__}: {e}"


def group_e(rep, args, tex_path, pdf):
    rep.section("E 落版自检（成品 PDF）")

    if pdf is None:
        for code, label in (("E1", "题号连续"), ("E2", "答案区"), ("E3", "图-题配对")):
            rep.add(code, SKIP, label, "无 PDF（D 组未产出）")
        return

    text, err = pdf_text(pdf)
    if text is None:
        for code, label in (("E1", "题号连续"), ("E2", "答案区"), ("E3", "图-题配对")):
            rep.add(code, SKIP, label, f"无法读取 PDF：{err}")
        return

    # E1 题号连续
    nums = {int(m) for m in re.findall(r"(?m)^[ \t]*(\d{1,2})[.．]", text)}
    if args.expect_problems is None:
        if nums:
            rep.add("E1", SKIP, "题号连续",
                    f"未给 --expect-problems；实测题号 {min(nums)}–{max(nums)}（{len(nums)} 个）")
        else:
            rep.add("E1", WARN, "题号连续", "未给 --expect-problems，且文本层没提取到行首题号")
    else:
        missing = [n for n in range(1, args.expect_problems + 1) if n not in nums]
        if missing:
            rep.add("E1", FAIL, "题号连续",
                    f"缺 {missing}（源卷共 {args.expect_problems} 题）—— 可能整题未渲染")
        else:
            rep.add("E1", PASS, "题号连续", f"1–{args.expect_problems} 齐全")

    # E2 答案区（学生版必须没有；教师版必须有）
    found = [m for m in ANSWER_MARKERS if m in text]
    if args.mode == "student":
        if found:
            rep.add("E2", FAIL, "答案区", f"学生版却出现 {found} —— 答案区被带进来了")
        else:
            rep.add("E2", PASS, "答案区", "无「参考答案 / 详解」（学生版正确）")
    else:
        if found:
            rep.add("E2", PASS, "答案区", f"含 {found}（教师版正确）")
        else:
            rep.add("E2", WARN, "答案区", "教师版但文本层没有答案区标志 —— 确认 printanswer 是否生效")

    # E3 图-题全局配对（probe pair）
    if args.no_probe:
        rep.add("E3", SKIP, "图-题配对", "--no-probe")
        return
    probe = find_sibling_script("probe.py")
    if not probe:
        rep.add("E3", SKIP, "图-题配对", "未找到 probe.py（同目录 / vendor / 同级 skill 都没有）")
        return
    if not (tex_path.parent / args.fig_dir).is_dir():
        rep.add("E3", SKIP, "图-题配对", f"没有 {args.fig_dir}/ 目录（图片还没放？）")
        return
    stem = args.stem or tex_path.stem
    cmd = [sys.executable, str(probe), "pair", str(pdf),
           "--fig-dir", args.fig_dir, "--stem", stem]
    rc, out = run(cmd, cwd=str(tex_path.parent))

    # 解析 probe 的**真实文案**（见 probe.py cmd_pair，别凭印象写正则）：
    #   成功  -> "# [ok] 题区图逐张配对完成，没有未识别图。"
    #   漏图  -> "# [!] N 张题区图没在 fig/ 里找到对应文件："
    #   无候选-> "# 未读 fig/ —— 只列 PDF 侧。…"
    m_zone = re.search(r"题区图\s*(\d+)\s*张", out)
    m_bad = re.search(r"\[!\]\s*(\d+)\s*张题区图没在", out)
    n_tex = len(re.findall(r"\\includegraphics",
                           tex_path.read_text(encoding="utf-8", errors="replace")))

    if rc != 0:
        rep.add("E3", WARN, "图-题配对", f"probe pair 退出码 {rc}：{out.strip()[-80:]}")
    elif "只列 PDF 侧" in out:
        rep.add("E3", SKIP, "图-题配对", f"{args.fig_dir}/ 里没有可候选的图文件")
    elif m_bad:
        rep.add("E3", FAIL, "图-题配对",
                f"未配对 {m_bad.group(1)} 张 —— 跑 probe.py pair 看明细，别让图静默错配")
    elif m_zone:
        n_pdf = int(m_zone.group(1))
        detail = f"PDF 题区图 {n_pdf} 张全配对；tex 侧 \\includegraphics {n_tex} 处"
        if n_pdf != n_tex:
            detail += (f"（⚠️ 两侧不等，差 {n_pdf - n_tex:+d}"
                       f" —— 核对是否有图未渲染或被重复引用）")
        rep.add("E3", PASS, "图-题配对", detail)
    else:
        rep.add("E3", WARN, "图-题配对", f"无法解析 probe 输出：{out.strip()[-80:]}")


# --------------------------------------------------------------------------
def clean_junk(work, stem):
    removed = []
    for ext in JUNK_EXTS:
        p = work / f"{stem}{ext}"
        if p.is_file():
            try:
                p.unlink()
                removed.append(p.name)
            except OSError:
                pass
    return removed


def main():
    ap = argparse.ArgumentParser(
        description="gua 交付前门禁：一条命令跑完 checklist 的 A–G 组。",
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("tex", help="成品 .tex（相对路径按当前目录解析）")
    ap.add_argument("--expect-problems", type=int, default=None,
                    help="源卷实有题数（checklist §0 那格；不给则 B1/E1 跳过）")
    ap.add_argument("--expect-figures", type=int, default=None,
                    help="预期 includegraphics 处数（不给则 B3 跳过）")
    ap.add_argument("--mode", choices=("student", "answer"), default="student",
                    help="学生版（默认，不带答案）/ 教师版（printanswer）")
    ap.add_argument("--fig-dir", default="fig", help="fig/ 目录名（默认 fig）")
    ap.add_argument("--source", default=None,
                    help="源 .docx：给上才做 E1.3 图显示比例检查（比 wp:extent 的 ar）")
    ap.add_argument("--stem", default=None,
                    help="probe pair 只配对该前缀的图（默认取 .tex 主名）")
    ap.add_argument("--skip-compile", action="store_true", help="跳过 D 组")
    ap.add_argument("--no-probe", action="store_true", help="跳过 E3 图-题配对")
    ap.add_argument("--no-style", action="store_true", help="跳过 G1 风格合规（stylelint）")
    ap.add_argument("--clean", action="store_true",
                    help="全过后删编译中间件（只留 .tex/.pdf）")
    ap.add_argument("--strict", action="store_true", help="SKIP 也视为失败（CI 用）")
    ap.add_argument("--json", action="store_true", help="输出 JSON（机器可读）")
    args = ap.parse_args()

    tex_path = Path(args.tex).expanduser().resolve()
    if not tex_path.is_file():
        print(f"[FAIL] 找不到 .tex：{tex_path}", file=sys.stderr)
        return 2

    tex = tex_path.read_text(encoding="utf-8", errors="replace")

    rep = Report(tex_path.name, args.mode, str(tex_path.parent), strict=args.strict)
    xelatex = group_a(rep, args, tex_path)
    group_a3_fonts(rep)
    group_b(rep, args, tex)
    group_e1_source(rep, args, tex_path)
    group_c(rep, args, tex_path)
    group_g(rep, args, tex_path)
    pdf = group_d(rep, args, tex_path, xelatex)
    group_e(rep, args, tex_path, pdf)

    if args.json:
        print(json.dumps({
            "tex": str(tex_path), "mode": args.mode,
            "items": [{"group": g, "code": c, "status": s, "label": l, "detail": d}
                      for g, c, s, l, d in rep.items],
            "counts": rep.counts(), "exit_code": rep.exit_code(),
        }, ensure_ascii=False, indent=2))
    else:
        rep.render()
        print()
        print("-" * 78)
        code = rep.exit_code()
        verdict = "可以交付" if code == 0 else "不许交付 —— 先修上面的 FAIL"
        print(f"结论：{verdict}    （{rep.summary()}）")
        print("-" * 78)

    if args.clean and rep.exit_code() == 0 and not args.skip_compile:
        removed = clean_junk(tex_path.parent, tex_path.stem)
        if removed and not args.json:
            print(f"[*] 已清理中间件 {len(removed)} 个：{' '.join(removed)}")

    return rep.exit_code()


if __name__ == "__main__":
    sys.exit(main())
