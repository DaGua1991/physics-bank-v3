#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""docx 公式兜底提取 —— 无 PDF 时把内嵌公式渲染成 PNG，供视觉转写。

覆盖 Word 里公式的三种编码：
  1. MathType OLE   (w:object + o:OLEObject ProgID="Equation.DSMT4")
                    -> 回退位图 word/media/*.wmf -> wmf2gd 渲染为 PNG
  2. Word 原生      (m:oMath / m:oMathPara)
                    -> 无法可靠渲染，登记位置 + 导出 m:t 纯文本提示
  3. 图片式公式     (w:drawing 里尺寸很小的 wp:inline / wp:anchor)
                    -> 直接导出原图（png/jpg；emf 本机无渲染器，仅落到磁盘）

产出（默认写到 <docx同名目录>/formula_fallback/）：
  formula_001_p003_mathtype.png    每个公式一张，按文档顺序编号
  formula_manifest.md              清单：段落上下文里用 ⟦#N⟧ 标出公式原位
  formula_contact_sheet.png        拼版总览，一次 Read 即可看全（需 Pillow）

需要 wmf2gd（libwmf）。缺失时：
  - 装一次：  brew install libwmf
  - 或加 --fetch：自动 brew fetch --deps 后解到 ~/.cache 使用（不装进系统）
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
M = "{http://schemas.openxmlformats.org/officeDocument/2006/math}"
WP = "{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
V = "{urn:schemas-microsoft-com:vml}"

EMU_CM = 360000
SMALL_H_CM, SMALL_W_CM, SMALL_H2_CM = 0.6, 3.0, 1.0

CACHE = Path.home() / ".cache" / "gua-docx-pipeline"
BOTTLE_NAMES = ("libwmf", "libpng", "freetype", "jpeg-turbo", "gd")


# --------------------------------------------------------------------------- #
# wmf2gd 定位
# --------------------------------------------------------------------------- #
def _probe(binary: Path):
    """返回 (wmf2gd, fontdir, [libdirs])；路径不可用返回 None。"""
    if not binary or not binary.exists():
        return None
    fontdir = binary.parent.parent / "share" / "libwmf" / "fonts"
    libdirs: list[str] = []
    # 非系统安装（~/.cache 或临时解包）需要显式给出依赖库目录
    if not str(binary).startswith(("/opt/homebrew", "/usr/local")):
        root = None
        for lvl in binary.parents:                 # 向上找含 libwmf 的 bottle 根
            if (lvl / "libwmf").is_dir():
                root = lvl
                break
        if root:
            libdirs = sorted({str(p) for p in root.glob("*/*/lib") if p.is_dir()})
    return str(binary), (str(fontdir) if fontdir.is_dir() else None), libdirs


def find_wmf2gd(explicit: str | None = None):
    if explicit:
        got = _probe(Path(explicit).expanduser())
        if got:
            return got
        sys.exit(f"[x] --wmf2gd 指向的文件不可用: {explicit}")
    got = _probe(Path(shutil.which("wmf2gd"))) if shutil.which("wmf2gd") else None
    if got:
        return got
    for p in ("/opt/homebrew/bin/wmf2gd", "/usr/local/bin/wmf2gd"):
        got = _probe(Path(p))
        if got:
            return got
    for hit in sorted(CACHE.glob("*/**/bin/wmf2gd")):
        got = _probe(hit)
        if got:
            return got
    return None


def fetch_libwmf() -> bool:
    """brew fetch --deps libwmf 后解到 ~/.cache（不动系统安装）。"""
    if not shutil.which("brew"):
        print("[x] 没有 Homebrew，无法自动获取 wmf2gd。请手工安装 libwmf。")
        return False
    print("[*] 正在 brew fetch --deps libwmf（仅下载，不安装）...")
    r = subprocess.run(["brew", "fetch", "--deps", "libwmf"],
                       capture_output=True, text=True)
    if r.returncode != 0:
        print("[x] brew fetch 失败：")
        print((r.stderr or r.stdout or "").strip()[-600:])
        return False
    dl = Path.home() / "Library" / "Caches" / "Homebrew" / "downloads"
    CACHE.mkdir(parents=True, exist_ok=True)
    # 同一 bottle 可能同时命中多种通配写法，按真实路径去重，避免重复解包
    bottles = {p.resolve() for n in BOTTLE_NAMES
               for p in dl.glob(f"*--{n}-*.bottle.tar.gz")}
    bottles |= {p.resolve() for n in BOTTLE_NAMES
                for p in dl.glob(f"*--{n}--*.bottle.tar.gz")}
    n = 0
    for tb in sorted(bottles):
        try:
            with tarfile.open(tb, "r:gz") as t:
                t.extractall(CACHE, filter="fully_trusted")   # Homebrew 官方 bottle
            n += 1
        except Exception as e:                                      # noqa: BLE001
            print(f"    [!] 解包失败 {tb.name}: {e}")
    print(f"[*] 已解出 {n} 个 bottle 到 {CACHE}")
    return n > 0


# --------------------------------------------------------------------------- #
# docx 解析
# --------------------------------------------------------------------------- #
class Formula:
    __slots__ = ("kind", "para", "rid", "before", "hint", "ctx")

    def __init__(self, kind, para, before):
        self.kind = kind                 # mathtype | omml | drawing
        self.para = para
        self.rid = None
        self.before = before
        self.hint = ""
        self.ctx = ""


def read_rels(z: zipfile.ZipFile):
    rels = ET.fromstring(z.read("word/_rels/document.xml.rels"))
    return {r.get("Id"): r.get("Target") for r in rels}


def find_formulas(root):
    """按文档顺序找公式；同时给出「段落上下文 + ⟦#N⟧ 原位标记」。"""
    formulas: list[Formula] = []
    annotated: dict[int, str] = {}
    for pi, p in enumerate(root.iter(W + "p")):
        buf = ""
        for ch in p.iter():
            tag = ch.tag
            if tag == W + "t":
                buf += ch.text or ""
                continue
            if tag == W + "object":
                f = Formula("mathtype", pi, buf)
                img = ch.find(f".//{V}imagedata")
                if img is not None:
                    f.rid = img.get(R + "id")
                formulas.append(f)
                buf += f"⟦#{len(formulas)}⟧"
                continue
            if tag == M + "oMath":
                f = Formula("omml", pi, buf)
                f.hint = "".join(t.text or "" for t in ch.iter(M + "t"))
                formulas.append(f)
                buf += f"⟦#{len(formulas)}⟧"
                continue
            if tag in (WP + "inline", WP + "anchor"):
                ext = ch.find(f".//{WP}extent")
                if ext is None:
                    ext = ch.find(f".//{A}ext")
                wcm = hcm = None
                if ext is not None:
                    wcm = int(ext.get("cx", 0)) / EMU_CM
                    hcm = int(ext.get("cy", 0)) / EMU_CM
                if not (hcm is not None and
                        (hcm < SMALL_H_CM or
                         (wcm is not None and wcm < SMALL_W_CM and hcm < SMALL_H2_CM))):
                    continue                       # 普通题图，交给提图脚本
                f = Formula("drawing", pi, buf)
                blip = ch.find(f".//{A}blip")
                if blip is not None:
                    f.rid = blip.get(R + "embed")
                f.hint = f"{wcm:.2f}x{hcm:.2f}cm" if wcm is not None else ""
                formulas.append(f)
                buf += f"⟦#{len(formulas)}⟧"
                continue
        if buf.strip():
            annotated[pi] = buf
    for f in formulas:
        f.ctx = annotated.get(f.para, "")
    return formulas


# --------------------------------------------------------------------------- #
# 渲染
# --------------------------------------------------------------------------- #
def render_wmf(wmf2gd, fontdir, libdirs, src: Path, dst: Path, maxwidth: int) -> bool:
    env = dict(os.environ)
    if libdirs:
        joined = ":".join(libdirs)
        # macOS 用 DYLD_LIBRARY_PATH、Linux 用 LD_LIBRARY_PATH，别把一个硬塞给另一个
        if sys.platform == "darwin":
            env["DYLD_LIBRARY_PATH"] = joined + ":" + env.get("DYLD_LIBRARY_PATH", "")
        else:
            env["LD_LIBRARY_PATH"] = joined + ":" + env.get("LD_LIBRARY_PATH", "")
    cmd = [wmf2gd, "-t", "png"]
    if fontdir:
        cmd.append(f"--wmf-fontdir={fontdir}")
    cmd += [f"--maxwidth={maxwidth}", "--maxpect", "-o", str(dst), str(src)]
    r = subprocess.run(cmd, capture_output=True, text=True, env=env)
    return dst.exists() and dst.stat().st_size > 0


def upscale(png: Path, min_h: int):
    """WMF 原生尺寸很小，统一放大到可读高度。"""
    try:
        from PIL import Image
    except ImportError:
        return
    try:
        im = Image.open(png)
        if im.height >= min_h:
            return
        k = min(10, max(2, round(min_h / max(1, im.height))))
        im.resize((im.width * k, im.height * k), Image.LANCZOS).save(png)
    except Exception:                                               # noqa: BLE001
        pass


def contact_sheet(items, dst: Path, band_h: int = 74, per_col: int = 26) -> bool:
    """把每个公式渲染成等高条带；条目多时自动分栏，避免整体被压扁。"""
    try:
        from PIL import Image, ImageDraw, ImageFont
    except ImportError:
        return False
    try:
        font = ImageFont.load_default(size=20)
    except TypeError:                      # 老版本 Pillow
        font = ImageFont.load_default()

    strips = []
    for label, png in items:
        try:
            im = Image.open(png).convert("RGB")
        except Exception:                                           # noqa: BLE001
            continue
        if im.height == 0:
            continue
        strips.append((label, im.resize(
            (max(1, int(im.width * band_h / im.height)), band_h), Image.LANCZOS)))
    if not strips:
        return False

    cols = max(1, (len(strips) + per_col - 1) // per_col)
    col_w = max(s[1].width for s in strips) + 130      # 编号留白
    col_h = per_col * (band_h + 8) + 10
    cv = Image.new("RGB", (col_w * cols, col_h), "white")
    d = ImageDraw.Draw(cv)
    for idx, (label, im) in enumerate(strips):
        c, r = divmod(idx, per_col)
        x = c * col_w
        y = 5 + r * (band_h + 8)
        d.text((x + 6, y + band_h // 2 - 11), label, fill="black", font=font)
        cv.paste(im, (x + 122, y))
    cv.save(dst)
    return True


# --------------------------------------------------------------------------- #
def main():
    ap = argparse.ArgumentParser(description="docx 公式兜底提取（无 PDF 时用）")
    ap.add_argument("docx")
    ap.add_argument("-o", "--out", default=None,
                    help="输出目录；默认 <docx同名目录>/formula_fallback")
    ap.add_argument("--wmf2gd", default=None, help="手工指定 wmf2gd 路径")
    ap.add_argument("--fetch", action="store_true",
                    help="wmf2gd 缺失时自动 brew fetch 到 ~/.cache（不装进系统）")
    ap.add_argument("--maxwidth", type=int, default=900, help="渲染最大宽度 px（默认 900）")
    ap.add_argument("--upmin", type=int, default=180, help="放大后最小高度 px（默认 180）")
    args = ap.parse_args()

    src = Path(args.docx).expanduser()
    if not src.is_file():
        sys.exit(f"[x] 找不到文件: {src}")
    out = (Path(args.out).expanduser() if args.out
           else src.parent / src.stem / "formula_fallback")
    out.mkdir(parents=True, exist_ok=True)

    # ---- 1) 定位 wmf2gd ----
    tool = find_wmf2gd(args.wmf2gd)
    if tool is None and args.fetch:
        if fetch_libwmf():
            tool = find_wmf2gd(None)
    if tool is None:
        print("[!] 未找到 wmf2gd —— MathType 公式无法渲染。", file=sys.stderr)
        print("    方案 A（一次性安装）：brew install libwmf", file=sys.stderr)
        print("    方案 B（不动系统）：  重跑本脚本并加 --fetch", file=sys.stderr)
    wmf2gd, fontdir, libdirs = tool if tool else (None, None, [])

    # ---- 2) 解析 + 渲染 ----
    with zipfile.ZipFile(src) as z:
        rels = read_rels(z)
        root = ET.fromstring(z.read("word/document.xml").decode("utf-8"))
        formulas = find_formulas(root)
        names = set(z.namelist())
        stat = {"mathtype": 0, "omml": 0, "drawing": 0, "rendered": 0, "failed": 0}
        for f in formulas:
            stat[f.kind] += 1

        rows, sheet = [], []
        for i, f in enumerate(formulas, 1):
            label = f"{i:03d}_p{f.para:03d}"
            tag = {"mathtype": "MathType", "omml": "Word原生",
                   "drawing": "图片式"}[f.kind]
            target = rels.get(f.rid, "") if f.rid else ""
            media = f"word/{target}" if target and not target.startswith("/") else ""
            saved = ""
            if media and media in names:
                blob = z.read(media)
                ext = Path(media).suffix.lower()
                if ext == ".wmf" and wmf2gd:
                    dst = out / f"formula_{label}_mathtype.png"
                    tmp = out / f".tmp_{label}.wmf"
                    tmp.write_bytes(blob)
                    if render_wmf(wmf2gd, fontdir, libdirs, tmp, dst, args.maxwidth):
                        upscale(dst, args.upmin)
                        stat["rendered"] += 1
                        saved = dst.name
                        sheet.append((label, dst))
                    else:
                        stat["failed"] += 1
                        saved = "(渲染失败)"
                    tmp.unlink(missing_ok=True)
                elif ext in (".png", ".jpg", ".jpeg"):
                    dst = out / f"formula_{label}_drawing{ext}"
                    dst.write_bytes(blob)
                    saved = dst.name
                    sheet.append((label, dst))
                elif ext == ".emf":
                    dst = out / f"formula_{label}_drawing.emf"
                    dst.write_bytes(blob)
                    saved = dst.name + "（EMF，本机无渲染器）"
                else:
                    saved = f"(未支持的位图 {ext})"
            else:
                saved = "(无回退位图)" if f.kind != "omml" else "见文本提示"

            ctx = (f.ctx or "").strip()
            if len(ctx) > 78:
                ctx = ctx[:78] + "…"
            rows.append((i, f.para, tag, saved, ctx.replace("|", "/")))

    # ---- 3) 清单 + 拼版 ----
    md = [f"# 公式兜底提取清单", "",
          f"- 源文件：`{src.name}`",
          f"- 对象计数：MathType {stat['mathtype']} / Word 原生 {stat['omml']}"
          f" / 图片式 {stat['drawing']}",
          f"- 已渲染 PNG {stat['rendered']} 张，失败 {stat['failed']} 张", "",
          "> 段落上下文里的 `⟦#N⟧` 标出该公式在句子中的**原位**，按此顺序转写回 `.tex`。", "",
          "| # | 段 | 类型 | 产物 | 段落上下文 |", "|---|---|---|---|---|"]
    for i, pi, tag, saved, ctx in rows:
        md.append(f"| {i} | p{pi} | {tag} | {saved} | {ctx} |")
    (out / "formula_manifest.md").write_text("\n".join(md), encoding="utf-8")

    sheet_ok = contact_sheet(sheet, out / "formula_contact_sheet.png") if sheet else False

    # ---- 4) 汇报 ----
    print(f"[✓] 公式对象 {len(formulas)} 个：MathType {stat['mathtype']}、"
          f"Word原生 {stat['omml']}、图片式 {stat['drawing']}")
    print(f"    已渲染 PNG {stat['rendered']} 张，失败 {stat['failed']} 张")
    print(f"    输出目录：{out}")
    print(f"    清单：    {out / 'formula_manifest.md'}")
    if sheet_ok:
        print(f"    拼版：    {out / 'formula_contact_sheet.png'}   ← 先 Read 这一张最快")
    if stat["mathtype"] and not stat["rendered"]:
        print("[!] MathType 一个都没渲染出来：确认 wmf2gd 可用"
              "（--fetch 或 brew install libwmf）")
    if stat["omml"]:
        print("[!] 存在 Word 原生公式，PNG 渲染不适用；"
              "按清单的文本提示 + 页图视觉转写")


if __name__ == "__main__":
    main()
