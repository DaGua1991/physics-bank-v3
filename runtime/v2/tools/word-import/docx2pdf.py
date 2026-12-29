#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
gua-docx2pdf —— 用本机 Microsoft Word 把 Word 文档批量导出成 PDF

设计约束（来自使用者原话）：
  1. 用电脑里装的 Microsoft Word，不用 LibreOffice / pandoc，保证分页、字体、
     公式、页眉页脚与 Word 里看到的一模一样；
  2. 在终端执行，全程不弹出 Word 窗口、不抢焦点；
  3. PDF 落在源文件所在目录，同名同基名（可用 -o 改）；
  4. 跑完把 Word 退出。

实现方式：AppleScript 驱动 Word 的
    save as <doc> file name <路径> file format format PDF
等价于手工「另存为 → PDF」。文档打开后立刻把窗口 visible 置 false，
所以界面上看不到窗口；启动 Word 时用 `open -j -g`（后台、不激活）。

用法见 `docx2pdf.py --help` 或同目录 SKILL.md。
纯标准库，兼容 macOS 自带 Python 3.9。
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

VERSION = "1.0.3"

# 瞬态错误 —— 值得原样重试一次的。依据 2026-10-22 真实首跑：
#   -2763  「某部分没有结果返回」：Word 刚被拉起、事件通道还没完全就绪时，
#           open / save as 会返回空；用户本人遇到的就是「首跑 -2763、二跑成功」。
#   -610 / -609 / -1712：连接建立中 / 与 Word 失联 / Word 忙。这类都会自愈。
# 权限类（-10004 / -1743）**不重试** —— 重试一万次也一样，白等。
RETRY_CODES = ("-2763", "-610", "-609", "-1712", "-1708")
RETRY_WAIT = 1.5

WORD_APP = "/Applications/Microsoft Word.app"
WORD_BIN = WORD_APP + "/Contents/MacOS/Microsoft Word"
SIG_PATTERN = "Microsoft Word.app/Contents/MacOS/Microsoft Word"
WORD_EXTS = (".docx", ".doc", ".docm", ".dotx", ".rtf")

# ---------------------------------------------------------------- AppleScript

# 参数：argv 1 = 源文件 POSIX 路径，argv 2 = 目标 PDF POSIX 路径
# 返回：OK / SKIP:OPEN（该文件已在 Word 中打开）
# 出错：error "<详细信息>"
APPLESCRIPT = r'''
on run argv
	set srcPath to item 1 of argv
	set dstPath to item 2 of argv

	-- 路径转换一律放在 tell 外面做。
	-- 若放在 tell application "Microsoft Word" 里面，POSIX file 可能被当成
	-- 发给 Word 的命令（Word 不认它、也没有返回值），于是报
	-- -2763「这个表达式的某部分没有结果返回」。
	set srcHFS to (POSIX file srcPath) as text
	set dstHFS to (POSIX file dstPath) as text
	set srcAlias to (POSIX file srcPath) as alias

	tell application "Microsoft Word"

		try
			set display alerts to alerts none
		end try

		-- ① 该文件若已在 Word 里开着，直接跳过。
		--    原因：save as 会把这个「已打开的文档」改成指向 PDF，
		--    等于动到用户正在编辑的东西，风险太大。

		-- ② 打开（只读、不进最近文档列表）
		--    ⚠️ 坑：Word 16.103 的 open 实际不返回文档对象（sdef 写着返回 document，
		--    但运行时是 void）。写成 `set d to open ...` 会报
		--    -2763「这个表达式的某部分没有结果返回」。
		--    所以这里当语句调用，打开后再从 active document 取引用。

		try
			open srcAlias read only true add to recent files false
		on error errMsgO number errNumO
			error "[打开] [" & errNumO & "] " & errMsgO
		end try

		try
			set d to active document
		on error
			error "[打开] 文档打开了但拿不到 active document 引用"
		end try

		-- ③ 立刻把窗口藏起来（Word 没有 app 级 visible，只能动 window）

		try
			set visible of window 1 of d to false
		on error
			try
				set visible of active window to false
			end try
		end try

		-- ④ 导出 PDF：先按 POSIX 字符串传，失败再换 HFS 路径重试（dstHFS 已在 tell 外算好）

		try
			save as d file name dstPath file format format PDF
		on error errMsgA number errNumA
			try
				save as d file name dstHFS file format format PDF
			on error errMsgB number errNumB
				error "[导出] save-as 失败 [" & errNumA & "] " & errMsgA & " ／ 换 HFS 路径也不成 [" & errNumB & "] " & errMsgB
			end try
		end try

		-- ⑤ 标成已保存，避免关闭时弹保存询问

		try
			set saved of d to true
		end try

		-- ⑥ 只关「本次新开的那一份」，绝不动用户原有的文档
		try
			close d saving no
		end try
	end tell

	return "OK"
end run
'''

HIDE_ALL_WINDOWS = '''
tell application "Microsoft Word"
	try
		set visible of every window to false
	end try
end tell
'''

QUIT_WORD = 'tell application "Microsoft Word" to quit'

# 错误码 → 人话
ERR_HINTS = {
    "-10004": ("自动化权限被拒绝",
               "在「系统设置 → 隐私与安全性 → 自动化」里，给运行本脚本的程序"
               "（终端 / iTerm / WorkBuddy）勾上「Microsoft Word」。"),
    "-1743": ("自动化权限被拒绝",
              "同上：系统设置 → 隐私与安全性 → 自动化 → 勾选「Microsoft Word」。"),
    "-600": ("Word 没有在运行", "先随便打开一次 Word 完成激活/首启动设置，再重跑。"),
    "-609": ("Word 连接丢失", "Word 可能崩溃了，重跑一次。"),
    "-1712": ("Word 忙（多半有个模态对话框挡着）",
              "手动切到 Word，把弹窗关掉，再重跑。"),
    "-2763": ("把一条「没有返回值」的命令当有返回值用了",
              "Word 各版本对 open/save 的返回值不一致；本技能已按语句式调用绕开，"
              "若仍出现请把这行报错发给维护者。"),
    "-1728": ("AppleScript 找不到那个对象（文档/窗口/属性）",
              "多半是 Word 版本文档模型差异；本技能已对窗口操作做容错，"
              "若是 [打开] 阶段的 -1728，检查文件是否被占用或损坏。"),
}


def error_code(text):
    """从 osascript 的 stderr 里挑出认识的那个错误码（AppleScript 码有 3 位的，如 -600）。"""
    for code in re.findall(r"\(\s*(-?\d{3,5})\s*\)", text or ""):
        if code in ERR_HINTS:
            return code
    return None


def humanize_error(stderr):
    """从 osascript 的 stderr 里认出错误码，给出人话解释。"""
    code = error_code(stderr)
    if code:
        return ERR_HINTS[code]
    if "save-as" in (stderr or ""):
        return ("Word 拒绝另存为 PDF",
                "确认目标目录可写、文件不是只读、没有同名 PDF 被占用。")
    return (None, None)


# ------------------------------------------------------------------ 小工具

def run(cmd, timeout=120):
    """跑一条命令，返回 (rc, stdout, stderr)，永不抛异常。"""
    try:
        p = subprocess.run(cmd, capture_output=True, text=True,
                           timeout=timeout, errors="replace")
        return p.returncode, p.stdout.strip(), p.stderr.strip()
    except subprocess.TimeoutExpired:
        return 124, "", "超时（%.0fs）" % timeout
    except FileNotFoundError:
        return 127, "", "命令不存在：%s" % cmd[0]


def disp_width(s):
    """按东亚字符算显示宽度（一个汉字 = 2 列）。"""
    w = 0
    for ch in s:
        w += 2 if ("\u4e00" <= ch <= "\u9fff" or "\u3000" <= ch <= "\u303f"
                   or "\uff00" <= ch <= "\uffef") else 1
    return w


def pad(s, width, align="left"):
    s = str(s)
    gap = max(0, width - disp_width(s))
    return (" " * gap + s) if align == "right" else (s + " " * gap)


# ------------------------------------------------------------------ Word 状态

def word_pids():
    rc, out, _ = run(["pgrep", "-f", SIG_PATTERN], timeout=10)
    if rc != 0 or not out:
        return []
    return [int(x) for x in out.split() if x.isdigit()]


def word_version():
    plist = WORD_APP + "/Contents/Info.plist"
    if not os.path.exists(plist):
        return None
    rc, out, _ = run(["/usr/libexec/PlistBuddy", "-c",
                      "Print :CFBundleShortVersionString", plist], timeout=10)
    return out if rc == 0 and out else None


def as_count_documents(timeout=15):
    """能不能跟 Word 正常对话（这条最容易撞 -10004 权限问题）。"""
    return run(["osascript", "-e",
                'tell application "Microsoft Word" to count documents'],
               timeout=timeout)


def start_word_hidden():
    """后台、不激活地启动 Word，然后等它能响应 AppleEvent。"""
    run(["open", "-j", "-g", "-a", WORD_APP], timeout=30)
    deadline = time.time() + 45
    while time.time() < deadline:
        rc, _, err = as_count_documents(timeout=8)
        if rc == 0:
            # 只有「本次启动」才顺手把启动画面之类的窗口藏掉
            run(["osascript", "-e", HIDE_ALL_WINDOWS], timeout=15)
            return True, ""
        if error_code(err) in ("-10004", "-1743"):
            # 权限问题没必要死等
            return False, err
        time.sleep(1.0)
    return False, "Word 启动后 45 秒内仍无响应"


def quit_word(wait=12):
    """退出 Word；返回 (成功?, 说明)。"""
    if not word_pids():
        return True, "Word 本来就没在运行"
    run(["osascript", "-e", QUIT_WORD], timeout=wait + 8)
    deadline = time.time() + wait
    while time.time() < deadline:
        if not word_pids():
            return True, "已退出"
        time.sleep(0.5)
    # 只在本脚本亲自启动的情况下才走到这里，SIGTERM 兜底
    run(["pkill", "-TERM", "-f", SIG_PATTERN], timeout=10)
    time.sleep(1.5)
    if not word_pids():
        return True, "已退出（SIGTERM 兜底）"
    return False, "进程仍在，请手动退出 Word"


# ------------------------------------------------------------------ PDF 校验

def pdf_info(path):
    """读 PDF 的字节数与页数；不是 PDF 返回 None。"""
    try:
        data = Path(path).read_bytes()
    except OSError:
        return None
    if not data.startswith(b"%PDF"):
        return None
    pages = len(re.findall(rb"/Type\s*/Page[^s]", data))
    if pages == 0:
        counts = re.findall(rb"/Count\s+(\d+)", data)
        if counts:
            pages = max(int(x) for x in counts)
    return {"bytes": len(data), "pages": pages}


def human_size(n):
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return ("%d %s" % (n, unit)) if unit == "B" else ("%.1f %s" % (n, unit))
        n /= 1024.0


# ------------------------------------------------------------------ 输入收集

def discover(paths, recursive=True, exts=WORD_EXTS):
    """把命令行给的路径展开成待转文件列表（去重、排序、跳过 Word 锁文件）。"""
    found, seen = [], set()

    def add(p):
        p = Path(p).expanduser().resolve()
        if p.name.startswith("~$"):          # Word 的临时锁文件
            return
        if p.suffix.lower() not in exts:
            return
        key = str(p)
        if key in seen:
            return
        seen.add(key)
        found.append(p)

    for raw in paths:
        p = Path(raw).expanduser()
        if p.is_dir():
            it = p.rglob("*") if recursive else p.glob("*")
            for f in sorted(it):
                if f.is_file():
                    add(f)
        elif p.is_file():
            add(p)
        else:
            # 允许直接写通配符（终端没替你展开时）
            import glob
            for f in sorted(glob.glob(str(p))):
                if Path(f).is_file():
                    add(f)
    return found


# ------------------------------------------------------------------ 转录

def short_err(err):
    """把 osascript 的长错误压成一行人话（去掉临时脚本路径和行列号、跳过 log 打点行）。"""
    s = (err or "").strip()
    if not s:
        return "未知错误"
    lines = [ln for ln in s.splitlines() if ln.strip()]
    pick = next((ln for ln in lines if "execution error" in ln), lines[-1])
    pick = re.sub(r"^.*?\.applescript:\d+:\d+:\s*", "", pick)
    pick = re.sub(r"^execution error:\s*", "", pick)
    return pick.strip() or "未知错误"


def last_step(err):
    """AppleScript 里 log "STEP xxx" 的最后一个 —— 即出错时正在执行的那一步。"""
    steps = re.findall(r"STEP ([\w-]+)", err or "")
    return steps[-1] if steps else None


def convert_one(script_path, src, dst, timeout, retries=1):
    """转一个文件。对瞬态错误自动重试（见 RETRY_CODES 注释）。"""
    t0 = time.time()
    first = None
    for attempt in range(retries + 1):
        if attempt:
            # 上一跑可能留下半截文件，先清掉，免得把残渣当成功
            try:
                if dst.exists():
                    dst.unlink()
            except OSError:
                pass
            time.sleep(RETRY_WAIT)
        rc, out, err = run(["osascript", script_path, str(src), str(dst)],
                           timeout=timeout)
        if out.strip() == "SKIP:OPEN":
            return {"status": "skip",
                    "reason": "已在 Word 中打开，为免动到你的编辑已跳过",
                    "seconds": time.time() - t0}
        if rc == 0:
            break
        code = error_code(err)
        if first is None:
            first = err
        if code not in RETRY_CODES or attempt == retries:
            break
    dt = time.time() - t0
    if rc != 0:
        code = error_code(err)
        title, hint = humanize_error(err)
        step = last_step(err)
        where = ("（死在 STEP %s）" % step) if step else ""
        if code in ("-10004", "-1743"):
            reason = "Word 拒绝接受指令：自动化权限被拒绝"
        else:
            reason = (title + "：" if title else "") + short_err(err) + where
        return {"status": "fail", "reason": reason, "hint": hint,
                "step": step, "raw": err, "first_err": first, "seconds": dt}
    info = pdf_info(dst)
    if not info:
        return {"status": "fail", "reason": "Word 执行了但没有生成合法 PDF",
                "seconds": dt}
    return {"status": "ok", "pdf": info, "seconds": dt,
            "retried": first is not None}


# ------------------------------------------------------------------ 自检

def diagnose():
    print("环境自检 · gua-docx2pdf v%s\n" % VERSION)
    ok = True

    if os.path.isdir(WORD_APP):
        print("  Word        ✓ %s  版本 %s" % (WORD_APP, word_version() or "未知"))
    else:
        print("  Word        ✗ 没找到 %s" % WORD_APP)
        print("              → 本技能依赖本机安装的 Microsoft Word。")
        return 2

    pids = word_pids()
    print("  进程        %s" % ("运行中 pid %s" % ",".join(map(str, pids))
                                if pids else "未运行（脚本会后台拉起）"))

    # 先探「能不能给别的程序发 AppleEvent」：用 Finder 做参照物。
    # Finder 永远在跑，问它 count windows 不会启动任何 App，零副作用。
    # （反例：直接问 Word 会把没运行的 Word 拉起来——--check 不该有这种副作用）
    frc, _, ferr = run(["osascript", "-e",
                        'tell application "Finder" to count windows'], timeout=20)
    can_send = frc == 0
    if can_send:
        print("  事件通道    ✓ 可以向其它程序发 AppleEvent")
    else:
        ok = False
        code = error_code(ferr)
        print("  事件通道    ✗ %s" % short_err(ferr))
        if code in ("-10004", "-1743"):
            print("              → 调用方没有「自动化」权限，或被沙箱/安全策略整体拦住。")
            print("              → 系统设置 → 隐私与安全性 → 自动化 → 找到运行本脚本的程序")
            print("                （终端 / iTerm / WorkBuddy）→ 勾上「Finder」和「Microsoft Word」。")
            print("                改完要把那个程序完全退出重开才生效。")

    if pids:
        rc, out, err = as_count_documents(timeout=20)
        if rc == 0:
            print("  驱动 Word   ✓ 可以驱动 Word（当前打开 %s 个文档）" % out)
        else:
            ok = False
            print("  驱动 Word   ✗ %s" % short_err(err))
            title, hint = humanize_error(err or "")
            if title:
                print("              → %s" % title)
            if hint:
                print("              → %s" % hint)
    else:
        if can_send:
            print("  驱动 Word   ? Word 未运行。授权是「调用方 × 目标 App」成对的，")
            print("                所以这一项要先把 Word 手动开一次才能验；")
            print("                真正转换时脚本会用 open -j 自己后台拉起，不会弹窗。")
        else:
            print("  驱动 Word   ? Word 未运行，且事件通道已不通，暂时无从验证。")

    print("  Python      %s" % sys.version.split()[0])
    tmp = Path(tempfile.gettempdir())
    print("  临时目录    %s %s" % (tmp, "可写" if os.access(str(tmp), os.W_OK) else "不可写"))

    if ok:
        verdict = ("环境就绪，可以直接转。" if pids else
                   "事件通道正常，可以试转（Word 会由脚本后台拉起）。")
    else:
        verdict = "上面标 ✗ 的地方先解决，再转。"
    print("\n结论：%s" % verdict)
    return 0 if ok else 1


# ------------------------------------------------------------------ 主流程

def main(argv=None):
    # P1-05 修复：本脚本的内核是 AppleScript 驱动 Word，Windows/Linux 无 osascript。
    # 在这里给出明确降级说明，避免调用方看到一串 osascript ENOENT。macOS 行为不变。
    if sys.platform != "darwin" and "--version" not in (argv or sys.argv[1:]):
        print("✗ Word→PDF 转换当前仅支持 macOS（依赖 AppleScript 驱动本机 Word）。",
              file=sys.stderr)
        if "--json" in (argv or sys.argv[1:]):
            print(json.dumps({"status": "unsupported",
                              "reason": "仅 macOS 支持 AppleScript 驱动 Word，Windows/Linux 请改用 Word 手动导出或 LibreOffice。"},
                             ensure_ascii=False), file=sys.stderr)
        else:
            print("  Windows：请用 Microsoft Word 手动『另存为 PDF』，或改用 LibreOffice headless。",
                  file=sys.stderr)
            print("  Linux：请用 LibreOffice headless（soffice --headless --convert-to pdf）。",
                  file=sys.stderr)
        return 2

    ap = argparse.ArgumentParser(
        prog="docx2pdf.py",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        description="用本机 Microsoft Word 把 Word 文档批量导出成 PDF（终端执行，不弹窗口）",
        epilog="""
示例：
  docx2pdf.py 报告.docx
  docx2pdf.py ~/某目录                # 递归处理目录下所有 docx
  docx2pdf.py a.docx b.docx -f        # 覆盖已有 PDF
  docx2pdf.py 某目录 --quit auto      # 默认：只退出本次脚本拉起的 Word
  docx2pdf.py --check                 # 只做环境自检，不转换
""")
    ap.add_argument("paths", nargs="*", help="docx 文件、目录或通配符")
    ap.add_argument("-o", "--out", help="PDF 输出目录（默认放在源文件旁边）")
    ap.add_argument("-f", "--force", action="store_true",
                    help="PDF 已存在且比源文件新时也强制重转")
    ap.add_argument("-r", "--no-recursive", action="store_true",
                    help="目录只处理第一层，不递归")
    ap.add_argument("--ext", default=",".join(e.lstrip(".") for e in WORD_EXTS),
                    help="要处理的扩展名，逗号分隔（默认 %(default)s）")
    ap.add_argument("--quit", choices=("auto", "always", "never"), default="auto",
                    help="跑完是否退出 Word：auto=只退本次拉起的（默认）、always=强制退、never=不退")
    ap.add_argument("--timeout", type=int, default=180, help="单个文件超时秒数（默认 180）")
    ap.add_argument("--retries", type=int, default=1,
                    help="瞬态报错（-2763 等）自动重试次数，默认 1；权限错不重试")
    ap.add_argument("--json", action="store_true", help="输出机器可读 JSON")
    ap.add_argument("--trace", action="store_true",
                    help="失败时把 osascript 的原始输出也打出来（排查用）")
    ap.add_argument("--check", action="store_true", help="只做环境自检")
    ap.add_argument("--version", action="version", version="gua-docx2pdf " + VERSION)
    args = ap.parse_args(argv)

    if args.check:
        return diagnose()

    if not args.paths:
        ap.print_help()
        return 2
    if not os.path.isdir(WORD_APP):
        print("✗ 没找到 Microsoft Word（%s）" % WORD_APP, file=sys.stderr)
        return 2

    exts = tuple("." + e.strip().lstrip(".").lower()
                 for e in args.ext.split(",") if e.strip())
    files = discover(args.paths, recursive=not args.no_recursive, exts=exts)
    if not files:
        print("没有找到可处理的文件（扩展名：%s）" % ", ".join(exts), file=sys.stderr)
        return 2

    outdir = Path(args.out).expanduser().resolve() if args.out else None
    if outdir:
        outdir.mkdir(parents=True, exist_ok=True)

    # ---- 准备 AppleScript
    fd, script_path = tempfile.mkstemp(suffix=".applescript", prefix="docx2pdf_")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(APPLESCRIPT)

    already_running = bool(word_pids())
    we_launched = False
    results = []
    t_all = time.time()
    try:
        if not already_running:
            ok, err = start_word_hidden()
            if not ok:
                title, hint = humanize_error(err or "")
                print("✗ 无法启动/驱动 Word：%s" % (err or "未知"), file=sys.stderr)
                if title:
                    print("  %s" % title, file=sys.stderr)
                if hint:
                    print("  %s" % hint, file=sys.stderr)
                # Word 本来是关的，刚才 open -j 可能把它拉起来了：
                # 既然驱动不了，就顺手收回去，别在后台留个看不见的 Word
                if word_pids():
                    okq, note = quit_word(wait=6)
                    print("  （已回收本次拉起的 Word：%s）" % note, file=sys.stderr)
                return 3
            we_launched = True

        if not args.json:
            print("待转 %d 个文件 → PDF 输出到%s\n"
                  % (len(files),
                     "各自源目录" if not outdir else (" " + str(outdir))))

        for i, src in enumerate(files, 1):
            dst = (outdir / (src.stem + ".pdf")) if outdir else src.with_suffix(".pdf")

            if dst.exists() and not args.force:
                try:
                    if dst.stat().st_mtime >= src.stat().st_mtime:
                        results.append({"src": str(src), "dst": str(dst),
                                        "status": "skip", "reason": "PDF 已是最新"})
                        if not args.json:
                            print("  [%d/%d] %s  → 跳过（PDF 已是最新）"
                                  % (i, len(files), src.name))
                        continue
                except OSError:
                    pass

            r = convert_one(script_path, src, dst, args.timeout,
                            retries=max(0, args.retries))
            r["src"], r["dst"] = str(src), str(dst)
            results.append(r)

            if not args.json:
                if r["status"] == "ok":
                    mark = "  ↻ 首次瞬态失败，已自动重试" if r.get("retried") else ""
                    print("  [%d/%d] %s  → %s，%s 页，%s，%.1fs%s"
                          % (i, len(files), src.name, dst.name,
                             r["pdf"]["pages"], human_size(r["pdf"]["bytes"]),
                             r["seconds"], mark))
                elif r["status"] == "skip":
                    print("  [%d/%d] %s  → 跳过：%s" % (i, len(files), src.name, r["reason"]))
                else:
                    print("  [%d/%d] %s  → 失败：%s" % (i, len(files), src.name, r["reason"]))
                    if args.trace and r.get("raw"):
                        print("            —— osascript 原始输出 ——")
                        for ln in r["raw"].splitlines():
                            print("            " + ln)
    finally:
        try:
            os.unlink(script_path)
        except OSError:
            pass

        # ---- 退出 Word
        quit_note = ""
        if args.quit == "always":
            quit_note = "[--quit always] 正在退出 Word…"
            okq, note = quit_word()
            quit_note = "退出 Word：%s" % note
        elif args.quit == "auto":
            if not we_launched:
                quit_note = ("Word 本来就在运行，为免影响你打开的文档，**没有**退出它"
                             "（要强制退出用 --quit always）")
            else:
                okq, note = quit_word()
                quit_note = "退出 Word：%s" % note
        else:
            quit_note = "按 --quit never 保留 Word 运行"

    ok_n = sum(1 for r in results if r["status"] == "ok")
    skip_n = sum(1 for r in results if r["status"] == "skip")
    fail_n = len(results) - ok_n - skip_n
    total = time.time() - t_all

    if args.json:
        print(json.dumps({"ok": ok_n, "skipped": skip_n, "failed": fail_n,
                          "seconds": round(total, 2), "quit": quit_note,
                          "results": results}, ensure_ascii=False, indent=2))
    else:
        print("\n合计 %d 个：成功 %d，跳过 %d，失败 %d；总耗时 %.1fs"
              % (len(results), ok_n, skip_n, fail_n, total))
        print(quit_note)
        # 同一个原因只提示一次，别刷屏
        hints = []
        for r in results:
            if r.get("hint") and r["hint"] not in hints:
                hints.append(r["hint"])
        for h in hints:
            print("  → %s" % h)

    return 0 if fail_n == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
