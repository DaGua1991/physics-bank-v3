#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
extract_docx_images.py — 从 .docx 的**正文**中提取图片，还原 Word 中的显示宽度（cm），
统一输出到一个以文档名命名的文件夹里，并生成一个自带 LaTeX 片段（可一键复制）的预览页。

核心原理
--------
.docx 本质是一个 ZIP（OOXML）包，图片存放在 `word/media/` 目录；
图片的**显示尺寸**并不保存在图片里，而是保存在排版 XML 的 `wp:extent` 节点上，
单位是 EMU（English Metric Unit），换算关系：

    1 英寸 = 914400 EMU
    1 英寸 = 2.54 厘米
    => 1 厘米 = 360000 EMU
    => 厘米宽度 = cx / 360000

图片文件名要通过关系表 `word/_rels/document.xml.rels` 反查：
    <a:blip r:embed="rId5"/>  +  <Relationship Id="rId5" Target="media/image1.png"/>

输出结构（唯一产物文件夹）
--------------------------
    <输出父目录>/
    └── <文档名>/
        ├── fig/                     图片散文件，已按 _01.._NN 连续重命名
        │   ├── <文档名>_01.png
        │   └── ...
        └── <文档名>_图片预览.html    网格预览 + 每张图的 LaTeX 片段（可一键复制）

不再输出 ZIP / CSV / TEX：ZIP 与散文件重复，清单信息（序号/原文件名/宽度/像素尺寸）
全部并入预览页，LaTeX 片段也直接放进预览页并支持逐张复制或整批复制。

范围约定（重要）
----------------
**只处理正文**（`word/document.xml`）。页眉、页脚、脚注、尾注、批注里的图片
（学校 logo、页码装饰之类）一律不提取——它们在正文里查不到引用关系，
会被统一过滤掉并给出明确原因。如确需连同页眉页脚一起导出，加
`--include-header-footer` 显式开启。

仅依赖 Python 标准库（zipfile + xml.etree），可离线运行、无需安装任何第三方包。

用法示例
--------
    # 最基本：提取正文图片
    python3 extract_docx_images.py 学案.docx

    # 解答题配图（片段用 flushright 右对齐）
    python3 extract_docx_images.py 学案.docx --align right

    # 正文引用了但宽度解析失败的图也保留（用 \linewidth 兜底）
    python3 extract_docx_images.py 学案.docx --keep-unknown-width

    # 机器可读输出（供 gua-docx-pipeline 等下游消费；带文档序与题号启发式）
    python3 extract_docx_images.py 学案.docx --json | jq '.images[] | {seq, stem_no, doc_order}'

--json 输出结构
---------------
单行 JSON 对象，成功与失败都写 stdout（失败时另有 `ok: false` 与 `error`，退出码 1/2）：

    {
      "ok": true, "tool": "extract_docx_images", "version": "2.2.0",
      "source": "...", "source_name": "...",
      "out_dir": "...", "figs_dir": "...", "preview_html": "...",
      "align": "center", "scope": "仅正文，页眉/页脚/脚注/批注已排除",
      "counts": {"candidates": 19, "kept": 19, "skipped": 0},
      "doc_image_total": 19,               # 正文里被引用的图片总数（含被过滤的）
      "stats": {"drawing": 19, "vml": 0, "no_extent": 0, "no_blip": 0},
      "images": [{
        "seq": 1, "file": "<文档名>_01.png", "media": "image1.png",
        "width_cm": 5.56, "width_px": 481, "height_px": 174, "bytes": 12345,
        "doc_order": 4, "para": 23, "i_in_para": 1, "n_in_para": 1,
        "occurrences": 1,
        "stem_no": 4, "stem_text": "4．如图所示…",      # 启发式，需目视复核
        "text": "A．…", "prev_text": "4．如图所示…",
        "snippet": "\\includegraphics[width=5.56cm]{<文档名>_01.png}"
      }],
      "skipped": [{"media": "tiny.png", "reason": "宽度 0.100cm < 0.2cm"}],
      "note": null
    }

`doc_order` / `i_in_para` 数的是**正文中所有被引用的图**，与 `_01.._NN` 序号不是一回事
（被宽度/格式过滤掉的图会占号）；`i_in_para=1..4 且 n_in_para=4` 通常就是 A/B/C/D 四个选项图。

退出码：0 成功（含 0 张图片）；1 输入/参数错误；2 未预期的内部错误。
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import struct
import sys
import zipfile
import xml.etree.ElementTree as ET

# ---------------------------------------------------------------- 常量

__version__ = "2.2.0"
TOOL_NAME = "extract_docx_images"

# --json 模式下每段文字最多输出多少字符（题号在段首，截尾不影响判归属）
JSON_TEXT_LIMIT = 300

_JSON_MODES = {"--json", "-j"}

NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "v": "urn:schemas-microsoft-com:vml",
    "rel": "http://schemas.openxmlformats.org/package/2006/relationships",
}

EMU_PER_CM = 914400.0 / 2.54   # == 360000.0，1 英寸 = 914400 EMU，1 英寸 = 2.54 cm
PT_PER_CM = 72.0 / 2.54        # == 28.3465，1 英寸 = 72 pt

BODY_PART = "word/document.xml"
MEDIA_PREFIX = "word/media/"
REL_IMAGE_SUFFIX = "/image"

FIGS_DIRNAME = "fig"           # 图片子目录名
HTML_SUFFIX = "_图片预览.html"

# 非正文部件：页眉/页脚/脚注/尾注/批注
NON_BODY_PART_RE = re.compile(
    r"^word/(header\d*|footer\d*|footnotes|endnotes|comments\d*)\.xml$"
)

DEFAULT_EXTS = (".png", ".jpg", ".jpeg")
# Word 里公式、旧式剪贴画常为矢量格式，默认过滤；--include-vector 可放行
VECTOR_EXTS = (".emf", ".wmf", ".svg", ".gif", ".bmp", ".tif", ".tiff")

ZIP_MAGIC = b"PK\x03\x04"
OLE2_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"

_ILLEGAL_NAME_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_STALE_FILE_RE = re.compile(r"_\d{2,}\.[A-Za-z0-9]+$")

# 题干段落的题号前缀：`1．` / `12.` / `7、` —— 供 --json 的归属启发式使用
_STEM_NO_RE = re.compile(r"^\s*(\d{1,3})\s*[．.、]")


class UserError(Exception):
    """输入/参数层面的错误，对应退出码 1。"""


# ---------------------------------------------------------------- 基础工具

def _rels_part_name(part: str) -> str:
    """word/document.xml -> word/_rels/document.xml.rels"""
    head, _, tail = part.rpartition("/")
    return f"{head}/_rels/{tail}.rels"


def _basename(target: str) -> str:
    """media/image1.png / ../media/image1.png -> image1.png"""
    return target.replace("\\", "/").split("/")[-1]


def _parse_pt(style: str) -> float | None:
    """从 VML 的 style="width:123.4pt;height:..." 中取出宽度（pt）。"""
    if not style:
        return None
    m = re.search(r"(?:^|;)\s*width\s*:\s*([0-9.]+)\s*pt", style, re.I)
    return float(m.group(1)) if m else None


def sanitize_basename(name: str) -> str:
    """清洗输出主名：去掉路径分隔符与 Windows 非法字符，避免写文件失败。"""
    name = _ILLEGAL_NAME_CHARS.sub("_", name).strip()
    name = name.rstrip(". ")          # Windows 不允许结尾是点或空格
    return name or "docx"


def image_px(blob: bytes) -> tuple[int, int] | None:
    """
    从图片字节里读出像素尺寸 (宽, 高)，读不出返回 None。
    支持 PNG / JPEG / GIF / BMP —— 仅用于预览页展示，不影响提取逻辑。
    """
    if len(blob) < 26:
        return None

    # PNG：IHDR 紧跟在 8 字节签名 + 4 字节长度 + 4 字节类型之后
    if blob[:8] == b"\x89PNG\r\n\x1a\n" and blob[12:16] == b"IHDR":
        w, h = struct.unpack(">II", blob[16:24])
        return (w, h)

    # GIF：逻辑屏幕宽高，小端
    if blob[:6] in (b"GIF87a", b"GIF89a"):
        w, h = struct.unpack("<HH", blob[6:10])
        return (w, h)

    # BMP
    if blob[:2] == b"BM":
        w, h = struct.unpack("<ii", blob[18:26])
        return (abs(w), abs(h))

    # JPEG：遍历段，找 SOFn（排除 DHT/DAC 等）
    if blob[:2] == b"\xff\xd8":
        i = 2
        n = len(blob)
        while i + 9 < n:
            if blob[i] != 0xFF:
                i += 1
                continue
            marker = blob[i + 1]
            if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                i += 2
                continue
            if marker == 0xD9:
                break
            seg_len = struct.unpack(">H", blob[i + 2:i + 4])[0]
            if marker in (0xC0, 0xC1, 0xC2, 0xC3,
                          0xC5, 0xC6, 0xC7,
                          0xC9, 0xCA, 0xCB,
                          0xCD, 0xCE, 0xCF):
                h, w = struct.unpack(">HH", blob[i + 5:i + 9])
                return (w, h)
            i += 2 + seg_len
        return None

    return None


# ---------------------------------------------------------------- 输入校验

def validate_docx(path: str) -> None:
    """
    严格校验输入：必须是可读、非空、真正的 .docx（ZIP 且含 word/document.xml）。
    任何不满足的情况抛 UserError，附带可操作的提示。
    """
    if not os.path.exists(path):
        raise UserError(f"找不到文件：{path}")
    if os.path.isdir(path):
        raise UserError(f"这是一个目录，不是文件：{path}")
    if not os.path.isfile(path):
        raise UserError(f"不是常规文件：{path}")
    if not os.access(path, os.R_OK):
        raise UserError(f"文件不可读（权限不足）：{path}")

    size = os.path.getsize(path)
    if size == 0:
        raise UserError(f"文件为空（0 字节）：{os.path.basename(path)}")

    if not path.lower().endswith(".docx"):
        ext = os.path.splitext(path)[1] or "(无扩展名)"
        raise UserError(
            f"只接受 .docx 文件，当前是 {ext}：{os.path.basename(path)}\n"
            "       .doc / .docm / .dotx / .rtf 等格式请先用 Word 或 WPS 另存为 .docx。"
        )

    # 先看文件头，区分三种常见"假 docx"
    with open(path, "rb") as f:
        head = f.read(8)

    if head.startswith(OLE2_MAGIC):
        raise UserError(
            "这不是标准的 .docx：文件是 OLE2 复合文档（扩展名却写成 .docx）。\n"
            "       两种可能：① 其实是 .doc 老格式改了名；② 该文档被密码保护/加密。\n"
            "       请用 Word 或 WPS 打开后「另存为 .docx」（若加密需先解除密码）。"
        )
    if not head.startswith(ZIP_MAGIC):
        raise UserError(
            "这不是标准的 .docx：文件不是 ZIP 包（OOXML 容器）。\n"
            "       请确认文件完整且未被截断，或另存为 .docx 后重试。"
        )

    if not zipfile.is_zipfile(path):
        raise UserError(
            "文件扩展名是 .docx 且像 ZIP，但 ZIP 结构已损坏，无法读取。\n"
            "       请用 Word 或 WPS 重新另存为 .docx 后重试。"
        )

    try:
        with zipfile.ZipFile(path) as zf:
            names = set(zf.namelist())
            if BODY_PART not in names:
                raise UserError(
                    "不是有效的 Word 文档：ZIP 内缺少 word/document.xml。\n"
                    "       该文件可能是改了扩展名的 .xlsx / .pptx，或不是 OOXML 文档。"
                )
            bad = zf.testzip()
            if bad is not None:
                raise UserError(
                    f"文档内部数据损坏（首个损坏条目：{bad}）。\n"
                    "       请用 Word 或 WPS 重新另存为 .docx 后重试。"
                )
    except zipfile.BadZipFile as e:
        raise UserError(f"ZIP 结构损坏，无法读取：{e}") from e


# ---------------------------------------------------------------- 关系表

def read_image_rels(zf: zipfile.ZipFile, part: str) -> dict[str, str]:
    """读取某个部件的 .rels，返回 {rId: 图片文件名}。关系表缺失或损坏时返回空表。"""
    rels_name = _rels_part_name(part)
    if rels_name not in zf.namelist():
        return {}
    try:
        root = ET.fromstring(zf.read(rels_name))
    except ET.ParseError:
        return {}

    mapping: dict[str, str] = {}
    for rel in root:
        rtype = rel.get("Type", "")
        if REL_IMAGE_SUFFIX not in rtype:
            continue
        rid = rel.get("Id")
        target = rel.get("Target")
        # TargetMode="External" 是外链图片，包里没有实体，跳过
        if rid and target and rel.get("TargetMode") != "External":
            mapping[rid] = _basename(target)
    return mapping


# ---------------------------------------------------------------- 宽度提取

def scan_part(zf: zipfile.ZipFile, part: str, width_map: dict, referenced: set,
              unknown: set, stats: dict) -> None:
    """
    扫描单个部件，把结果累积进传入的容器。

    width_map  : {图片文件名: 宽度cm}
    referenced : 该部件引用到的所有图片文件名（不论宽度能否解析）
    unknown    : 被引用但取不到宽度的图片文件名
    """
    id2file = read_image_rels(zf, part)
    try:
        root = ET.fromstring(zf.read(part))
    except ET.ParseError as e:
        # 正文部件解析失败属于致命问题，非正文部件只警告
        if part == BODY_PART:
            raise UserError(
                f"word/document.xml 解析失败（XML 格式错误）：{e}\n"
                "       文档可能已损坏，请用 Word 或 WPS 重新另存为 .docx。"
            ) from e
        return

    # ---- 现代 DrawingML：<w:drawing><wp:extent cx=..><a:blip r:embed=..>
    for drawing in root.iter(f"{{{NS['w']}}}drawing"):
        stats["drawing"] += 1
        blip = drawing.find(f".//{{{NS['a']}}}blip")
        if blip is None:
            stats["no_blip"] += 1
            continue
        embed = blip.get(f"{{{NS['r']}}}embed")
        fname = id2file.get(embed) if embed else None
        if not fname:
            # r:link 外链图片，或关系表缺失
            stats["no_blip"] += 1
            continue
        referenced.add(fname)

        extent = drawing.find(f".//{{{NS['wp']}}}extent")
        if extent is None:
            stats["no_extent"] += 1
            unknown.add(fname)
            continue
        try:
            cx = float(extent.get("cx"))
        except (TypeError, ValueError):
            stats["no_extent"] += 1
            unknown.add(fname)
            continue
        if cx <= 0:
            stats["no_extent"] += 1
            unknown.add(fname)
            continue
        width_cm = cx / EMU_PER_CM
        # 同一张图被多次引用时取最大宽度：更接近原始意图，
        # 也避免被缩小显示的重复引用把尺寸压小
        if width_cm > width_map.get(fname, 0):
            width_map[fname] = width_cm

    # ---- 旧式 VML：<w:pict><v:shape style="width:..pt"><v:imagedata r:id=..>
    for pict in root.iter(f"{{{NS['w']}}}pict"):
        stats["vml"] += 1
        imagedata = pict.find(f".//{{{NS['v']}}}imagedata")
        if imagedata is None:
            continue
        rid = imagedata.get(f"{{{NS['r']}}}id")
        fname = id2file.get(rid) if rid else None
        if not fname:
            continue
        referenced.add(fname)

        shape = pict.find(f".//{{{NS['v']}}}shape")
        pt = _parse_pt(shape.get("style")) if shape is not None else None
        if pt is None or pt <= 0:
            stats["no_extent"] += 1
            unknown.add(fname)
            continue
        width_cm = pt / PT_PER_CM
        if width_cm > width_map.get(fname, 0):
            width_map[fname] = width_cm


def collect_widths(zf: zipfile.ZipFile, include_header_footer: bool = False):
    """
    返回 (width_map, body_refs, unknown, stats)。

    默认**只扫描正文** `word/document.xml`；页眉页脚/脚注/尾注/批注里的图片
    既拿不到宽度、也不进 body_refs，因此后续会被当作"非正文图片"过滤掉。
    """
    width_map: dict[str, float] = {}
    body_refs: set[str] = set()
    unknown: set[str] = set()
    stats = {"drawing": 0, "vml": 0, "no_extent": 0, "no_blip": 0}

    scan_part(zf, BODY_PART, width_map, body_refs, unknown, stats)

    if include_header_footer:
        for part in sorted(n for n in zf.namelist() if NON_BODY_PART_RE.match(n)):
            scan_part(zf, part, width_map, body_refs, unknown, stats)

    return width_map, body_refs, unknown, stats


def collect_non_body_media(zf: zipfile.ZipFile) -> set[str]:
    """收集被页眉/页脚/脚注/尾注/批注引用的图片文件名，仅用于生成过滤原因提示。"""
    names: set[str] = set()
    for part in zf.namelist():
        if NON_BODY_PART_RE.match(part):
            names.update(read_image_rels(zf, part).values())
    return names


# ---------------------------------------------------------------- 文档序（--json 用）

def _clip(text: str, limit: int = JSON_TEXT_LIMIT) -> str:
    """压平空白并截断，避免 JSON 里塞进整篇正文。"""
    text = " ".join((text or "").split())
    return text if len(text) <= limit else text[:limit] + "…"


def list_body_paragraphs(zf: zipfile.ZipFile) -> list[tuple[int, str, list[str]]]:
    """
    按**文档顺序**返回正文段落：[(段号, 段文字, [该段引用的图片文件名, ...]), ...]

    段内图片顺序即文档顺序；drawing 与旧式 pict 在同一次遍历里收集，保留交错关系。
    """
    try:
        root = ET.fromstring(zf.read(BODY_PART))
    except ET.ParseError:
        return []

    id2file = read_image_rels(zf, BODY_PART)
    paras: list[tuple[int, str, list[str]]] = []

    for pi, p in enumerate(root.iter(f"{{{NS['w']}}}p"), 1):
        text = "".join(t.text or "" for t in p.iter(f"{{{NS['w']}}}t"))
        files: list[str] = []
        for node in p.iter():
            rid = None
            if node.tag == f"{{{NS['w']}}}drawing":
                blip = node.find(f".//{{{NS['a']}}}blip")
                if blip is not None:
                    rid = blip.get(f"{{{NS['r']}}}embed")
            elif node.tag == f"{{{NS['w']}}}pict":
                imagedata = node.find(f".//{{{NS['v']}}}imagedata")
                if imagedata is not None:
                    rid = imagedata.get(f"{{{NS['r']}}}id")
            else:
                continue
            fname = id2file.get(rid) if rid else None
            if fname:
                files.append(fname)
        paras.append((pi, text, files))

    return paras


def collect_doc_order(zf: zipfile.ZipFile) -> tuple[dict[str, dict], int]:
    """
    返回 (order_map, total)。

    order_map: {图片文件名: 位置信息}，取该图**首次**出现的位置。位置信息含：

        doc_order   在正文里第几张图（1 起；只数正文中被引用的图，含被宽度过滤掉的）
        para        段号（按 document.xml 里 w:p 的出现次序）
        i_in_para   段内第几张（1 起）—— 同段多图时 1..N 即 A/B/C/D
        n_in_para   该段共几张图
        occurrences 被引用次数（>1 表示同一张图在文中重复使用）
        text        本段文字
        prev_text   最近的前一个非空段落文字
        stem_no     最近的"题号段"里的题号（启发式，供图-题映射参考）
        stem_text   那个题号段的文字

    ⚠️ doc_order / i_in_para 统计的是**正文中所有被引用的图**，与最终保留的
    `_01.._NN` 序号不是一回事（可能因宽度过小、矢量格式等被过滤而跳号）。
    """
    paras = list_body_paragraphs(zf)
    order_map: dict[str, dict] = {}
    total = 0

    for idx, (pi, text, files) in enumerate(paras):
        if not files:
            continue

        prev_text = ""
        for j in range(idx - 1, -1, -1):
            if paras[j][1].strip():
                prev_text = paras[j][1]
                break

        stem_no, stem_text = None, ""
        for j in range(idx, -1, -1):
            m = _STEM_NO_RE.match(paras[j][1] or "")
            if m:
                stem_no, stem_text = int(m.group(1)), paras[j][1]
                break

        for i, fname in enumerate(files, 1):
            total += 1
            if fname in order_map:
                order_map[fname]["occurrences"] += 1
                continue
            order_map[fname] = {
                "doc_order": total,
                "para": pi,
                "i_in_para": i,
                "n_in_para": len(files),
                "occurrences": 1,
                "text": _clip(text),
                "prev_text": _clip(prev_text),
                "stem_no": stem_no,
                "stem_text": _clip(stem_text),
            }

    return order_map, total


# ---------------------------------------------------------------- LaTeX 片段

def latex_snippet(filename: str, width_cm: float | None, align: str,
                  fallback_width: str = r"0.8\linewidth") -> str:
    """生成 \\includegraphics 片段。align: center / right / none"""
    opt = fallback_width if width_cm is None else f"{width_cm:.2f}cm"
    line = f"\\includegraphics[width={opt}]{{{filename}}}"

    if align == "center":
        return "\\begin{center}\n" + line + "\n\\end{center}"
    if align == "right":
        return "\\begin{flushright}\n" + line + "\n\\end{flushright}"
    return line


# ---------------------------------------------------------------- 预览页

_HTML_TEMPLATE = r"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__ — 图片提取</title>
<style>
  :root { --ink:#1E3A5F; --gold:#C9A961; --line:#e3e6ec; --muted:#6b7280; --bg:#f7f8fa; }
  * { box-sizing:border-box; }
  body { margin:0; padding:26px 24px 56px; background:var(--bg); color:#1f2937;
         font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif; }
  .wrap { max-width:1200px; margin:0 auto; }
  header { border-bottom:2px solid var(--gold); padding-bottom:14px; margin-bottom:18px; }
  h1 { margin:0 0 6px; font-size:20px; font-weight:600; color:var(--ink); }
  .sub { margin:0; font-size:13px; color:var(--muted); line-height:1.7; }
  .sub b { color:var(--ink); }
  .sub code { background:#fff; border:1px solid var(--line); border-radius:4px;
              padding:1px 5px; font-size:12px; }
  .toolbar { display:flex; flex-wrap:wrap; align-items:center; gap:10px;
             background:#fff; border:1px solid var(--line); border-radius:10px;
             padding:10px 14px; margin-bottom:18px; }
  .tl { font-size:12.5px; color:var(--muted); }
  .seg { display:inline-flex; border:1px solid var(--line); border-radius:7px; overflow:hidden; }
  .seg button { border:0; background:#fff; padding:5px 12px; font-size:12.5px; cursor:pointer;
                color:#374151; font-family:inherit; }
  .seg button + button { border-left:1px solid var(--line); }
  .seg button.on { background:var(--ink); color:#fff; }
  .btn { border:1px solid var(--line); background:#fff; border-radius:7px; padding:6px 13px;
         font-size:12.5px; cursor:pointer; color:var(--ink); font-family:inherit; }
  .btn:hover { border-color:var(--gold); }
  .btn.done { background:#EAF6EE; border-color:#9BD3AE; color:#1B6B39; }
  .grid { display:grid; gap:16px; grid-template-columns:repeat(auto-fill,minmax(238px,1fr)); }
  .card { margin:0; background:#fff; border:1px solid var(--line); border-radius:12px;
          overflow:hidden; display:flex; flex-direction:column; }
  .thumb { height:142px; display:flex; align-items:center; justify-content:center;
           background:#fbfcfd; border-bottom:1px solid var(--line); padding:10px; }
  .thumb img { max-width:100%; max-height:100%; object-fit:contain; }
  figcaption { padding:10px 12px 12px; display:flex; flex-direction:column; gap:7px; }
  .fname { font-size:12.5px; font-weight:600; color:var(--ink); word-break:break-all; }
  .meta { display:flex; flex-wrap:wrap; gap:6px; }
  .badge { font-size:11.5px; padding:2px 7px; border-radius:999px; white-space:nowrap; }
  .badge.w { background:#FAEEDA; color:#633806; }
  .badge.p { background:#E6F1FB; color:#0C447C; }
  .badge.u { background:#FDE8E8; color:#9B1C1C; }
  .orig { font-size:11px; color:var(--muted); word-break:break-all; }
  pre.code { margin:0; background:#F5F6F8; border:1px solid var(--line); border-radius:7px;
             padding:8px 9px; font-size:11.5px; line-height:1.55; overflow-x:auto;
             font-family:ui-monospace,Menlo,Consolas,monospace; color:#243B53;
             white-space:pre; }
  .row { display:flex; align-items:center; gap:8px; }
  .seg.mini button { padding:3px 9px; font-size:11.5px; }
  .btn.mini { padding:4px 11px; font-size:11.5px; margin-left:auto; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>__TITLE__ — 图片提取</h1>
    <p class="sub">
      共 <b>__COUNT__</b> 张（__SCOPE__）　·　宽度为 Word 中的实际显示宽度
      （1cm = 360000 EMU）　·　图片位于 <code>fig/</code>，
      若工程已设 <code>\graphicspath{{fig/}}</code>，片段可直接粘贴使用
    </p>
  </header>

  <div class="toolbar">
    <span class="tl">全部片段对齐方式</span>
    <div class="seg" id="globalSeg">
      <button type="button" data-a="center">居中</button>
      <button type="button" data-a="right">右对齐</button>
      <button type="button" data-a="none">纯命令</button>
    </div>
    <button type="button" class="btn" id="copyAll">复制全部片段</button>
    <span class="tl" id="copyHint"></span>
  </div>

  <div class="grid">__CARDS__
  </div>
</div>

<script>
(function () {
  var ALIGN_LABEL = { center: "居中", right: "右对齐", none: "纯命令" };

  function snippetFor(file, width, align) {
    var opt = width || "0.8\\linewidth";
    var line = "\\includegraphics[width=" + opt + "]{" + file + "}";
    if (align === "center") return "\\begin{center}\n" + line + "\n\\end{center}";
    if (align === "right") return "\\begin{flushright}\n" + line + "\n\\end{flushright}";
    return line;
  }

  function cards() {
    return Array.prototype.slice.call(document.querySelectorAll(".card"));
  }

  function render(card) {
    var file = card.dataset.file;
    var width = card.dataset.width || "";
    var align = card.dataset.align;
    var pre = card.querySelector("pre.code");
    pre.textContent = snippetFor(file, width, align);
    Array.prototype.forEach.call(card.querySelectorAll(".seg.mini button"), function (b) {
      b.classList.toggle("on", b.dataset.a === align);
    });
  }

  function setAlign(card, align) {
    card.dataset.align = align;
    render(card);
  }

  function flash(btn, text) {
    var old = btn.textContent;
    btn.textContent = text || "已复制";
    btn.classList.add("done");
    setTimeout(function () {
      btn.textContent = old;
      btn.classList.remove("done");
    }, 1100);
  }

  function copyText(text, btn) {
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      var ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      if (ok) { if (btn) flash(btn); }
      else if (btn) { flash(btn, "请手动复制"); }
    }
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(
        function () { if (btn) flash(btn); },
        fallback
      );
    } else {
      fallback();
    }
  }

  // 每张图的对齐切换
  cards().forEach(function (card) {
    render(card);
    Array.prototype.forEach.call(card.querySelectorAll(".seg.mini button"), function (b) {
      b.addEventListener("click", function () { setAlign(card, b.dataset.a); });
    });
    card.querySelector(".btn.mini").addEventListener("click", function () {
      copyText(card.querySelector("pre.code").textContent, this);
    });
  });

  // 全局对齐
  Array.prototype.forEach.call(
    document.querySelectorAll("#globalSeg button"),
    function (b) {
      b.addEventListener("click", function () {
        cards().forEach(function (c) { setAlign(c, b.dataset.a); });
        Array.prototype.forEach.call(
          document.querySelectorAll("#globalSeg button"),
          function (x) { x.classList.toggle("on", x === b); }
        );
      });
    }
  );

  // 复制全部
  document.getElementById("copyAll").addEventListener("click", function () {
    var all = cards().map(function (c) {
      return "% " + c.dataset.file + "\n" + c.querySelector("pre.code").textContent;
    }).join("\n\n");
    copyText(all, this);
    document.getElementById("copyHint").textContent = "已复制 " + cards().length + " 段（含文件名注释）";
  });
})();
</script>
</body>
</html>
"""

_CARD_TEMPLATE = r"""
    <figure class="card" data-file="__FILE__" data-width="__WIDTH__" data-align="__ALIGN__">
      <div class="thumb"><img src="fig/__FILE__" alt="__FILE__" loading="lazy"></div>
      <figcaption>
        <div class="fname">__FILE__</div>
        <div class="meta">__BADGES__</div>
        <div class="orig">原文件：__ORIG__</div>
        <div class="row">
          <div class="seg mini">
            <button type="button" data-a="center">居中</button>
            <button type="button" data-a="right">右对齐</button>
            <button type="button" data-a="none">纯命令</button>
          </div>
          <button type="button" class="btn mini">复制</button>
        </div>
        <pre class="code">__SNIPPET__</pre>
      </figcaption>
    </figure>"""


def build_preview_html(base: str, src_name: str, scope: str, align: str,
                       records: list) -> str:
    """生成预览页 HTML。records: [(新文件名, 原文件名, 宽度cm or None, blob)]"""
    cards = []
    for new_name, orig, width, blob in records:
        badges = []
        if width is None:
            badges.append('<span class="badge u">宽度未知（用 0.8\\linewidth）</span>')
            width_attr = ""
        else:
            badges.append(f'<span class="badge w">宽 {width:.2f} cm</span>')
            width_attr = f"{width:.2f}cm"
        px = image_px(blob)
        if px:
            badges.append(f'<span class="badge p">{px[0]}×{px[1]} px</span>')
        badges.append(f'<span class="badge p">{len(blob) / 1024:.0f} KB</span>')

        snippet = latex_snippet(new_name, width, align)
        cards.append(
            _CARD_TEMPLATE
            .replace("__FILE__", html.escape(new_name, quote=True))
            .replace("__WIDTH__", html.escape(width_attr, quote=True))
            .replace("__ALIGN__", html.escape(align, quote=True))
            .replace("__BADGES__", "".join(badges))
            .replace("__ORIG__", html.escape(orig))
            .replace("__SNIPPET__", html.escape(snippet))
        )

    return (
        _HTML_TEMPLATE
        .replace("__TITLE__", html.escape(base))
        .replace("__COUNT__", str(len(records)))
        .replace("__SCOPE__", html.escape(scope))
        .replace("__CARDS__", "".join(cards))
    )


# ---------------------------------------------------------------- 主流程

def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(
        description="从 .docx 的正文中提取图片，还原显示宽度，输出到同名文件夹并生成带 LaTeX 片段的预览页。",
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    ap.add_argument("docx", help="输入 .docx 文件路径（仅接受 .docx）")
    ap.add_argument("-o", "--out-dir", default=None,
                    help="输出父目录（默认与 docx 同目录）；产物为 <父目录>/<文档名>/")
    ap.add_argument("-n", "--name", default=None,
                    help="产物文件夹名（默认取 docx 文件名去扩展名）")
    ap.add_argument("--align", choices=["center", "right", "none"], default="center",
                    help="预览页里 LaTeX 片段的默认对齐：center(选择题配图)/right(解答题配图)/none")
    ap.add_argument("--min-width", type=float, default=0.2,
                    help="最小有效宽度 cm，低于此值视为噪声图并丢弃（默认 0.2）")
    ap.add_argument("--keep-unknown-width", action="store_true",
                    help="正文引用了但宽度解析失败的图片也保留，用 \\linewidth 兜底")
    ap.add_argument("--include-header-footer", action="store_true",
                    help="连同页眉/页脚/脚注/批注里的图片一起提取（默认不提取）")
    ap.add_argument("--include-vector", action="store_true",
                    help="同时提取 EMF/WMF/SVG/GIF/BMP 等格式（默认只取 png/jpg/jpeg）")
    ap.add_argument("-j", "--json", action="store_true",
                    help="以 JSON 输出到 stdout（含文档序、段号、题号启发式、本段/上文文字），"
                         "压缩后接 jq 或直接给 gua-docx-pipeline 消费；此时不打印人类可读报告")
    ap.add_argument("--quiet", action="store_true", help="静默模式，只输出产物文件夹路径")
    return ap


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)

    src = os.path.abspath(args.docx)

    # ---------- 1) 严格校验输入 ----------
    validate_docx(src)

    # ---------- 2) 产物文件夹：<父目录>/<文档名>/ ----------
    base = sanitize_basename(
        args.name or os.path.splitext(os.path.basename(src))[0]
    )
    parent = os.path.abspath(args.out_dir) if args.out_dir else os.path.dirname(src)
    if os.path.exists(parent) and not os.path.isdir(parent):
        raise UserError(f"输出路径已存在且不是目录：{parent}")
    os.makedirs(parent, exist_ok=True)
    if not os.access(parent, os.W_OK):
        raise UserError(f"输出目录不可写（权限不足）：{parent}")

    out_dir = os.path.join(parent, base)
    if os.path.exists(out_dir) and not os.path.isdir(out_dir):
        raise UserError(f"产物路径已存在且不是文件夹（请改名或删除）：{out_dir}")

    exts = DEFAULT_EXTS + (VECTOR_EXTS if args.include_vector else ())

    scope = ("正文 + 页眉页脚" if args.include_header_footer
             else "仅正文，页眉/页脚/脚注/批注已排除")

    def json_payload(**over) -> dict:
        """--json 模式的统一载荷；未覆盖的字段取安全默认值。"""
        payload = {
            "ok": True,
            "tool": TOOL_NAME,
            "version": __version__,
            "source": src,
            "source_name": os.path.basename(src),
            "out_dir": None,
            "figs_dir": None,
            "preview_html": None,
            "align": args.align,
            "scope": scope,
            "counts": {"candidates": 0, "kept": 0, "skipped": 0},
            "doc_image_total": 0,
            "stats": {},
            "images": [],
            "skipped": [],
            "note": None,
        }
        payload.update(over)
        return payload

    def emit_json(payload: dict) -> None:
        print(json.dumps(payload, ensure_ascii=False, indent=2))

    # ---------- 3) 解析与筛选 ----------
    with zipfile.ZipFile(src) as zf:
        width_map, body_refs, unknown, stats = collect_widths(
            zf, args.include_header_footer
        )
        non_body_media = collect_non_body_media(zf)
        doc_map, doc_total = collect_doc_order(zf)

        candidates = sorted(
            n for n in zf.namelist()
            if n.startswith(MEDIA_PREFIX)
            and not n.endswith("/")
            and n.lower().endswith(exts)
        )

        if not candidates:
            note = (f"未找到图片：{os.path.basename(src)}"
                    f"（word/media/ 下没有 {'/'.join(e.lstrip('.') for e in exts)}）")
            if args.json:
                emit_json(json_payload(scope=scope, stats=stats, note=note))
                return 0
            print(f"[结果] {note}")
            return 0

        records = []      # (新文件名, 原文件名, 宽度cm or None, blob)
        skipped = []      # (原文件名, 原因)
        seq = 0
        for name in candidates:
            simple = _basename(name)

            # 正文里没引用 → 一律跳过。页眉/页脚/脚注/批注的图片走这条，
            # 遗留的孤立图片也走这条。--keep-unknown-width 不能把它们捞回来。
            if simple not in body_refs:
                if simple in non_body_media:
                    why = "仅出现在页眉/页脚等非正文区域"
                else:
                    why = "正文未引用（孤立图片）"
                skipped.append((simple, why))
                continue

            w = width_map.get(simple)
            if w is None:
                # 正文引用了，但宽度解析不出来（缺 wp:extent / VML 无 style 宽度）
                if not args.keep_unknown_width:
                    skipped.append((simple, "正文已引用，但宽度无法解析"))
                    continue
            elif w < args.min_width:
                skipped.append((simple, f"宽度 {w:.3f}cm < {args.min_width}cm"))
                continue

            try:
                blob = zf.read(name)
            except (zipfile.BadZipFile, RuntimeError) as e:
                skipped.append((simple, f"读取失败：{e}"))
                continue
            if not blob:
                skipped.append((simple, "文件内容为空（0 字节）"))
                continue

            # 序号按「实际保留的图片」连续编号，不留空档
            seq += 1
            ext = os.path.splitext(simple)[1].lower() or ".png"
            records.append((f"{base}_{seq:02d}{ext}", simple, w, blob))

    if not records:
        note = f"未找到有效图片（候选 {len(candidates)} 张全部被过滤）。"
        if args.json:
            emit_json(json_payload(
                stats=stats, doc_image_total=doc_total, note=note,
                counts={"candidates": len(candidates), "kept": 0,
                        "skipped": len(skipped)},
                skipped=[{"media": n, "reason": r} for n, r in skipped],
            ))
            return 0
        print(f"[结果] {note}")
        _print_skipped(skipped)
        return 0

    # ---------- 4) 落盘：<out_dir>/fig/ ----------
    figs_dir = os.path.join(out_dir, FIGS_DIRNAME)
    os.makedirs(figs_dir, exist_ok=True)
    # 清掉上一次运行留下的编号文件，避免新旧混在一起。
    # 本次要写的文件名不算"遗留"；用户自己放进去的非编号文件也不动。
    keep = {new_name for new_name, _, _, _ in records}
    stale = 0
    for old in os.listdir(figs_dir):
        if old in keep or not old.startswith(f"{base}_") or not _STALE_FILE_RE.search(old):
            continue
        try:
            os.remove(os.path.join(figs_dir, old))
            stale += 1
        except OSError:
            pass
    for new_name, _, _, blob in records:
        with open(os.path.join(figs_dir, new_name), "wb") as f:
            f.write(blob)

    # ---------- 5) 预览页（含可复制的 LaTeX 片段）----------
    html_doc = build_preview_html(base, os.path.basename(src), scope, args.align, records)
    html_path = os.path.join(out_dir, f"{base}{HTML_SUFFIX}")
    with open(html_path, "w", encoding="utf-8") as f:
        f.write(html_doc)

    # ---------- 6) 报告 ----------
    if args.json:
        images = []
        for seq, (new_name, simple, w, blob) in enumerate(records, 1):
            px = image_px(blob)
            d = doc_map.get(simple, {})
            images.append({
                "seq": seq,
                "file": new_name,
                "media": simple,
                "width_cm": round(w, 2) if w is not None else None,
                "width_px": px[0] if px else None,
                "height_px": px[1] if px else None,
                "bytes": len(blob),
                "doc_order": d.get("doc_order"),
                "para": d.get("para"),
                "i_in_para": d.get("i_in_para"),
                "n_in_para": d.get("n_in_para"),
                "occurrences": d.get("occurrences", 0),
                "stem_no": d.get("stem_no"),
                "stem_text": d.get("stem_text", ""),
                "text": d.get("text", ""),
                "prev_text": d.get("prev_text", ""),
                "snippet": latex_snippet(new_name, w, args.align),
            })
        emit_json(json_payload(
            out_dir=out_dir, figs_dir=figs_dir, preview_html=html_path,
            counts={"candidates": len(candidates), "kept": len(records),
                    "skipped": len(skipped)},
            doc_image_total=doc_total, stats=stats, images=images,
            skipped=[{"media": n, "reason": r} for n, r in skipped],
        ))
        return 0

    if args.quiet:
        print(out_dir)
        return 0

    print(f"[输入] {os.path.basename(src)}")
    print(f"[范围] {scope}")
    print(f"[扫描] 候选图片 {len(candidates)} 张 | 有效 {len(records)} 张 "
          f"| 过滤 {len(skipped)} 张")
    print(f"[尺寸] drawing 节点 {stats['drawing']} 个，VML 图形 {stats['vml']} 个，"
          f"缺 extent {stats['no_extent']} 个")
    _print_skipped(skipped)
    print("[产物]")
    print(f"  文件夹   : {out_dir}/")
    print(f"  图片     : {figs_dir}/  （{len(records)} 张）")
    print(f"  预览页   : {os.path.basename(html_path)}  （含可复制 LaTeX 片段，默认 {args.align}）")
    if stale:
        print(f"  （已清理上次遗留的 {stale} 个编号图片）")
    return 0


def _print_skipped(skipped) -> None:
    if not skipped:
        return
    print("[过滤明细]")
    for name, why in skipped:
        print(f"  - {name}: {why}")


def cli(argv=None) -> int:
    """入口包装：把可预期的错误转成干净的中文提示，不用抛栈。"""
    raw = sys.argv[1:] if argv is None else list(argv)
    json_mode = any(a in _JSON_MODES for a in raw)

    def json_error(message: str) -> None:
        """--json 场景下错误也写一份到 stdout，调用方解析一次即可判定成败。"""
        if json_mode:
            print(json.dumps(
                {"ok": False, "tool": TOOL_NAME, "version": __version__,
                 "error": message},
                ensure_ascii=False, indent=2,
            ))

    try:
        return main(argv)
    except UserError as e:
        msg = str(e)
        json_error(msg)
        print(f"[错误] {msg}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\n[中断] 用户取消。", file=sys.stderr)
        return 1
    except Exception as e:                       # noqa: BLE001 - 兜底，避免抛栈
        msg = f"{type(e).__name__}: {e}"
        json_error(msg)
        print(f"[内部错误] {msg}", file=sys.stderr)
        print("       这属于未预期的问题，请把上面的信息反馈给维护者。", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(cli())
