#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
selftest.py — extract_docx_images.py 的自带回归测试。

在临时目录里现造各种 docx（含页眉图片、矢量图、孤立图片、噪声小图、旧式 VML，
以及 .doc / 加密 / 表格改名 / 截断 / 空文件 / 坏 XML 等非法输入），逐项断言。

重点覆盖新的输出契约：
    产物 = 单个文件夹 <文档名>/，内含 fig/ 图片目录 + 一个预览页 HTML；
    不再输出 ZIP / CSV / TEX，LaTeX 片段并入预览页。

用法：
    python3 selftest.py            # 运行全部用例
退出码：0 全部通过；1 存在失败。
"""

from __future__ import annotations

import base64
import contextlib
import io
import os
import re
import shutil
import struct
import sys
import tempfile
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extract_docx_images as m  # noqa: E402

PNG_1PX = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)

_W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
_WP = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
_A = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'
_R = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
_V = 'xmlns:v="urn:schemas-microsoft-com:vml"'

CONTENT_TYPES = (
    '<?xml version="1.0"?>'
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="xml" ContentType="application/xml"/>'
    '<Default Extension="png" ContentType="image/png"/>'
    '<Default Extension="jpeg" ContentType="image/jpeg"/>'
    '<Default Extension="emf" ContentType="image/x-emf"/>'
    "</Types>"
)

DOC_NAME = "测试文档"


# ---------------------------------------------------------------- 样例构造

def drawing(rid: str, cx: int, cy: int) -> str:
    """现代 DrawingML 图片节点。"""
    return (
        "<w:p><w:r><w:drawing><wp:inline>"
        f'<wp:extent cx="{cx}" cy="{cy}"/>'
        '<a:graphic><a:graphicData>'
        '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
        f'<pic:blipFill><a:blip r:embed="{rid}"/></pic:blipFill>'
        "</pic:pic></a:graphicData></a:graphic>"
        "</wp:inline></w:drawing></w:r></w:p>"
    )


def vml(rid: str, pt: float) -> str:
    """旧式 VML 图片节点。"""
    return (
        "<w:p><w:r><w:pict>"
        f'<v:shape style="width:{pt}pt;height:100pt"><v:imagedata r:id="{rid}"/></v:shape>'
        "</w:pict></w:r></w:p>"
    )


RELS = (
    '<?xml version="1.0"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>'
    '<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.jpeg"/>'
    '<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/tiny.png"/>'
    '<Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>'
    '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/vmlpic.png"/>'
    '<Relationship Id="rIdX" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/vector.emf"/>'
    '<Relationship Id="rIdE" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="https://example.com/x.png" TargetMode="External"/>'
    '<Relationship Id="rIdN" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com"/>'
    "</Relationships>"
)

HEADER = (
    f'<?xml version="1.0"?><w:hdr {_W} {_WP} {_A} {_R}>'
    + drawing("rIdH1", 1440000, 720000)
    + "</w:hdr>"
)
HEADER_RELS = (
    '<?xml version="1.0"?>'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/header_logo.png"/>'
    "</Relationships>"
)


def build_main_docx(path: str) -> None:
    """
    构造主样例，正文引用 4 个实体（其中 vector.emf 需 --include-vector 才收）：
        image1.png  11.43cm（两次引用，另一次 10.00cm，应取最大）
        image2.jpeg 25.00cm
        vmlpic.png  10.00cm（VML 283.465pt）
        vector.emf   5.56cm（矢量图）
    另有 3 个应被过滤：
        tiny.png     0.10cm 噪声小图
        header_logo.png  仅页眉引用
        orphan.png   正文未引用（孤立）
    """
    body = "".join([
        drawing("rId5", 4114800, 2057400),     # 11.43 cm
        drawing("rId6", 9000000, 3000000),     # 25.00 cm
        drawing("rId7", 36000, 36000),         # 0.10 cm → 过滤
        drawing("rId8", 3600000, 1000000),     # image1.png 再次引用 10.00cm
        vml("rId9", 283.465),                  # 10.00 cm
        drawing("rIdX", 2000000, 1000000),     # 5.56 cm，矢量图
    ])
    doc = (
        f'<?xml version="1.0"?><w:document {_W} {_WP} {_A} {_R} {_V}>'
        f"<w:body>{body}</w:body></w:document>"
    )
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", CONTENT_TYPES)
        z.writestr("word/document.xml", doc)
        z.writestr("word/_rels/document.xml.rels", RELS)
        z.writestr("word/header1.xml", HEADER)
        z.writestr("word/_rels/header1.xml.rels", HEADER_RELS)
        for n in ("image1.png", "image2.jpeg", "tiny.png", "vmlpic.png",
                  "header_logo.png", "orphan.png"):
            z.writestr(f"word/media/{n}", PNG_1PX)
        z.writestr("word/media/vector.emf", b"EMF-FAKE")


def build_invalid_inputs(d: str) -> None:
    """构造各类非法输入。"""
    ole = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"

    with open(os.path.join(d, "老格式.doc"), "wb") as f:
        f.write(ole)
    with open(os.path.join(d, "宏文档.docm"), "wb") as f:
        f.write(b"PK\x03\x04")
    with open(os.path.join(d, "假doc改扩展名.docx"), "wb") as f:
        f.write(ole + b"\x00" * 512)
    with open(os.path.join(d, "加密文档.docx"), "wb") as f:
        f.write(ole + b"encrypted")
    with open(os.path.join(d, "空文件.docx"), "wb") as f:
        pass
    with open(os.path.join(d, "纯文本.docx"), "wb") as f:
        f.write(b"just some plain text, not a zip at all")

    with zipfile.ZipFile(os.path.join(d, "其实是表格.docx"), "w") as z:
        z.writestr("[Content_Types].xml", CONTENT_TYPES)
        z.writestr("xl/workbook.xml", "<workbook/>")

    src = os.path.join(d, f"{DOC_NAME}.docx")
    with open(src, "rb") as f:
        data = f.read()
    with open(os.path.join(d, "截断文档.docx"), "wb") as f:
        f.write(data[: len(data) // 2])

    with zipfile.ZipFile(os.path.join(d, "坏xml.docx"), "w") as z:
        z.writestr("word/document.xml", "<w:document><<<坏掉了")

    with zipfile.ZipFile(os.path.join(d, "无图.docx"), "w") as z:
        z.writestr(
            "word/document.xml",
            f'<?xml version="1.0"?><w:document {_W}><w:body/></w:document>',
        )

    with zipfile.ZipFile(os.path.join(d, "只有矢量图.docx"), "w") as z:
        z.writestr(
            "word/document.xml",
            f'<?xml version="1.0"?><w:document {_W} {_WP} {_A} {_R}>'
            f"<w:body>{drawing('rIdX', 2000000, 1000000)}</w:body></w:document>",
        )
        z.writestr("word/_rels/document.xml.rels", RELS)
        z.writestr("word/media/vector.emf", b"EMF-FAKE")


# ---------------------------------------------------------------- 测试驱动

_ok = 0
_fail = 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global _ok, _fail
    if cond:
        _ok += 1
        print(f"  PASS  {name}")
    else:
        _fail += 1
        print(f"  FAIL  {name}  {detail}")


def run(args):
    """在内存里跑一次 cli，返回 (退出码, stdout, stderr)。"""
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = m.cli(args)
    return code, out.getvalue(), err.getvalue()


def read(path: str) -> str:
    with open(path, encoding="utf-8") as f:
        return f.read()


# ---------------------------------------------------------------- 用例

def test_input_validation(d: str) -> None:
    print("== 1. 输入校验：只接受真正的 .docx ==")
    cases = [
        ("老格式 .doc", "老格式.doc", "只接受 .docx"),
        ("宏文档 .docm", "宏文档.docm", "只接受 .docx"),
        ("假 doc 改扩展名", "假doc改扩展名.docx", "OLE2"),
        ("加密文档", "加密文档.docx", "密码保护"),
        ("纯文本改名", "纯文本.docx", "不是 ZIP 包"),
        ("其实是表格 xlsx", "其实是表格.docx", "缺少 word/document.xml"),
        ("截断的 zip", "截断文档.docx", "损坏"),
        ("空文件", "空文件.docx", "0 字节"),
        ("不存在的文件", "根本没有.docx", "找不到文件"),
        ("目录当输入", "", "目录"),
    ]
    for label, fname, expect in cases:
        target = os.path.join(d, fname) if fname else d
        code, out, err = run([target, "-o", os.path.join(d, "_tmp")])
        check(f"{label} → 退出码 1", code == 1, f"实际 {code}")
        check(f"{label} → 提示含「{expect}」", expect in err, f"实际: {err.strip()[:90]}")

    # 非 .docx 输入不得留下任何产物
    check("非法输入未产生 _tmp 目录", not os.path.exists(os.path.join(d, "_tmp")))


def test_body_mode(d: str) -> None:
    print("\n== 2. 正文模式：产物结构 ==")
    src = os.path.join(d, f"{DOC_NAME}.docx")
    root = os.path.join(d, "T1")
    code, out, err = run([src, "-o", root])
    check("退出码 0", code == 0, f"实际 {code} / {err.strip()[:120]}")

    out_dir = os.path.join(root, DOC_NAME)
    check("产物为单个同名文件夹", os.path.isdir(out_dir), out_dir)
    check("文件夹内为 fig/ + 预览页", sorted(os.listdir(out_dir)) == [
        "fig", f"{DOC_NAME}{m.HTML_SUFFIX}"
    ], str(sorted(os.listdir(out_dir))))
    check("不再输出 ZIP", not any(f.endswith(".zip") for f in os.listdir(out_dir)))
    check("不再输出 CSV", not any(f.endswith(".csv") for f in os.listdir(out_dir)))
    check("不再输出 TEX", not any(f.endswith(".tex") for f in os.listdir(out_dir)))

    figs = os.path.join(out_dir, "fig")
    names = sorted(os.listdir(figs))
    check("fig/ 内 4 张（含矢量图前）", len(names) == 3, str(names))
    check("序号连续 01/02/03", names == [
        f"{DOC_NAME}_01.png", f"{DOC_NAME}_02.jpeg", f"{DOC_NAME}_03.png"
    ], str(names))
    check("文件名前缀为文档名", all(n.startswith(DOC_NAME + "_") for n in names))

    print("\n== 3. 过滤规则：页眉图 / 孤立图 / 噪声图 ==")
    check("页眉图被排除", "header_logo.png: 仅出现在页眉/页脚等非正文区域" in out)
    check("孤立图被排除", "orphan.png: 正文未引用（孤立图片）" in out)
    check("噪声小图被排除", "tiny.png: 宽度 0.100cm < 0.2cm" in out)
    check("有效 3 张 | 过滤 3 张", "有效 3 张 | 过滤 3 张" in out, out[:220])
    check("矢量图默认被排除（不在候选）", "vector.emf" not in out)

    print("\n== 4. 宽度换算精度 ==")
    check("11.43cm（同图取最大）", "宽 11.43 cm" in read(
        os.path.join(out_dir, f"{DOC_NAME}{m.HTML_SUFFIX}")))
    check("25.00cm", "宽 25.00 cm" in read(
        os.path.join(out_dir, f"{DOC_NAME}{m.HTML_SUFFIX}")))
    check("10.00cm（VML 283.465pt）", "宽 10.00 cm" in read(
        os.path.join(out_dir, f"{DOC_NAME}{m.HTML_SUFFIX}")))
    check("EMU_PER_CM == 360000", m.EMU_PER_CM == 360000.0, str(m.EMU_PER_CM))


def test_preview_html(d: str) -> None:
    print("\n== 5. 预览页：LaTeX 片段与可复制性 ==")
    root = os.path.join(d, "T1")
    html_path = os.path.join(root, DOC_NAME, f"{DOC_NAME}{m.HTML_SUFFIX}")
    doc = read(html_path)

    check("是完整 HTML 文档", doc.lstrip().startswith("<!DOCTYPE html>") and "</html>" in doc)
    check("标题含文档名", f"{DOC_NAME} — 图片提取" in doc)
    check("标注图片张数", "共 <b>3</b> 张" in doc)
    check("标注范围=仅正文", "仅正文，页眉/页脚/脚注/批注已排除" in doc)
    check("提示 fig/ 目录", "图片位于 <code>fig/</code>" in doc)
    check("图片用相对路径引用", 'src="fig/' in doc and 'src="fig//' not in doc)
    check("每张图一个卡片", doc.count('class="card"') == 3, str(doc.count('class="card"')))
    check("每张图一个复制按钮", doc.count("btn mini") == 3, str(doc.count("btn mini")))

    check("片段用 width=11.43cm", "\\includegraphics[width=11.43cm]" in doc)
    check("片段默认 center 包裹", "\\begin{center}" in doc and "\\end{center}" in doc)
    check("片段文件名正确", f"{{{DOC_NAME}_01.png}}" in doc)
    check("JS 里片段模板已正确转义", '"\\\\includegraphics[width="' in doc)
    check("JS 换行符未被吞掉", '"\\\\begin{center}\\n"' in doc)
    check("提供 clipboard 复制", "navigator.clipboard.writeText" in doc)
    check("提供 file:// 兜底复制", "document.execCommand(\"copy\")" in doc)
    check("提供全局对齐切换", 'id="globalSeg"' in doc and 'id="copyAll"' in doc)
    check("提供逐张对齐切换", 'class="seg mini"' in doc)
    check("显示像素尺寸", "1×1 px" in doc, "PNG 1x1")
    check("显示原文件名", "原文件：image1.png" in doc)
    check("HTML 中无未替换占位符", "__" not in re.sub(r"__[A-Za-z]+__", "", doc) or
          not re.search(r"__(TITLE|CARDS|COUNT|SCOPE|FILE|WIDTH|ALIGN|BADGES|ORIG|SNIPPET)__", doc))


def test_align(d: str) -> None:
    print("\n== 6. --align 参数写入预览页 ==")
    src = os.path.join(d, f"{DOC_NAME}.docx")
    for align, expect in (("right", "\\begin{flushright}"), ("none", None)):
        root = os.path.join(d, f"T_align_{align}")
        code, out, err = run([src, "-o", root, "--align", align])
        doc = read(os.path.join(root, DOC_NAME, f"{DOC_NAME}{m.HTML_SUFFIX}"))
        # 只看 <pre> 里的片段正文；<script> 里必然含各种 \begin 字面量
        pres = re.findall(r'<pre class="code">(.*?)</pre>', doc, re.S)
        check(f"--align {align} 退出码 0", code == 0, f"实际 {code}")
        check(f"--align {align} 每张图一个片段", len(pres) == 3, str(len(pres)))
        check(f"--align {align} 写入 data-align", f'data-align="{align}"' in doc)
        if expect:
            check(f"--align {align} 片段包裹正确",
                  all(expect in p for p in pres), str(pres[:1]))
        else:
            check("--align none 无环境包裹",
                  all("\\begin{" not in p for p in pres), str(pres[:1]))
        check(f"--align {align} 报告标注", f"默认 {align}" in out, out[-160:])


def test_keep_unknown(d: str) -> None:
    print("\n== 7. --keep-unknown-width 不得捞回非正文图 ==")
    src = os.path.join(d, f"{DOC_NAME}.docx")
    root = os.path.join(d, "T2")
    code, out, err = run([src, "-o", root, "--keep-unknown-width"])
    check("仍然 3 张", "有效 3 张" in out, out[:200])
    check("页眉图仍在过滤列表", "header_logo.png" in out)
    check("孤立图仍在过滤列表", "orphan.png" in out)


def test_include_header_footer(d: str) -> None:
    print("\n== 8. --include-header-footer 显式开启 ==")
    src = os.path.join(d, f"{DOC_NAME}.docx")
    root = os.path.join(d, "T3")
    code, out, err = run([src, "-o", root, "--include-header-footer"])
    check("有效 4 张", "有效 4 张" in out, out[:200])
    check("报告标注范围", "正文 + 页眉页脚" in out)
    doc = read(os.path.join(root, DOC_NAME, f"{DOC_NAME}{m.HTML_SUFFIX}"))
    check("页眉图宽度 4.00cm", "宽 4.00 cm" in doc)
    check("预览页范围标注", "正文 + 页眉页脚" in doc)
    check("fig/ 内 4 张", len(os.listdir(os.path.join(root, DOC_NAME, "fig"))) == 4)


def test_include_vector(d: str) -> None:
    print("\n== 9. --include-vector ==")
    src = os.path.join(d, f"{DOC_NAME}.docx")
    root = os.path.join(d, "T4")
    code, out, err = run([src, "-o", root, "--include-vector"])
    check("有效 4 张", "有效 4 张" in out, out[:200])
    figs = os.listdir(os.path.join(root, DOC_NAME, "fig"))
    check("emf 落入 fig/", any(n.endswith(".emf") for n in figs), str(figs))

    # 只有矢量图时，默认应报"未找到图片"
    root2 = os.path.join(d, "T4b")
    code, out, err = run([os.path.join(d, "只有矢量图.docx"), "-o", root2])
    check("纯矢量文档默认未找到图片", "未找到图片" in out and code == 0, out[:200])
    check("未找到时不建产物文件夹", not os.path.exists(os.path.join(root2, "只有矢量图")))


def test_stale_cleanup(d: str) -> None:
    print("\n== 10. 重复运行：清理上次遗留的编号图片 ==")
    src = os.path.join(d, f"{DOC_NAME}.docx")
    root = os.path.join(d, "T5")
    run([src, "-o", root])
    figs = os.path.join(root, DOC_NAME, "fig")
    ghost = os.path.join(figs, f"{DOC_NAME}_99.png")
    with open(ghost, "wb") as f:
        f.write(PNG_1PX)
    keep = os.path.join(figs, "手工留的图.png")     # 不匹配命名规则，应保留
    with open(keep, "wb") as f:
        f.write(PNG_1PX)

    code, out, err = run([src, "-o", root])
    check("遗留编号文件被清理", not os.path.exists(ghost))
    check("报告清理数量", "已清理上次遗留的 1 个编号图片" in out, out[-200:])
    check("非编号文件不动", os.path.exists(keep))
    check("本次 3 张仍在", len([n for n in os.listdir(figs)
                              if n.startswith(DOC_NAME + "_")]) == 3)


def test_other_options(d: str) -> None:
    print("\n== 11. 其它参数与输出路径健壮性 ==")
    src = os.path.join(d, f"{DOC_NAME}.docx")

    root = os.path.join(d, "T6")
    code, out, err = run([src, "-o", root, "--quiet"])
    check("--quiet 只输出一行", len(out.strip().splitlines()) == 1, repr(out[:120]))
    check("--quiet 输出产物文件夹", out.strip() == os.path.join(root, DOC_NAME),
          repr(out.strip()))

    root = os.path.join(d, "T7")
    code, out, err = run([src, "-o", root, "-n", "a/b:c*d?e"])
    check("非法字符主名被清洗", code == 0, err[:200])
    made = os.listdir(root)
    check("清洗后无路径分隔符", all("/" not in n and ":" not in n for n in made), str(made))

    notdir = os.path.join(d, "这是文件不是目录")
    with open(notdir, "w") as f:
        f.write("x")
    code, out, err = run([src, "-o", notdir])
    check("out-dir 是文件 → 退出码 1", code == 1, f"实际 {code}")
    check("提示明确", "不是目录" in err, err[:100])

    # 产物路径被同名文件占用
    root = os.path.join(d, "T8")
    os.makedirs(root, exist_ok=True)
    with open(os.path.join(root, DOC_NAME), "w") as f:
        f.write("x")
    code, out, err = run([src, "-o", root])
    check("产物路径被文件占用 → 退出码 1", code == 1, f"实际 {code}")
    check("提示为文件夹冲突", "不是文件夹" in err, err[:120])


def test_edge_cases(d: str) -> None:
    print("\n== 12. 边界：无图 / 坏 XML ==")
    root = os.path.join(d, "T9")
    code, out, err = run([os.path.join(d, "无图.docx"), "-o", root])
    check("无图 → 退出码 0", code == 0, f"实际 {code}")
    check("提示未找到图片", "未找到图片" in out, out[:160])

    root = os.path.join(d, "T10")
    code, out, err = run([os.path.join(d, "坏xml.docx"), "-o", root])
    check("坏 xml → 退出码 1", code == 1, f"实际 {code}")
    check("提示含解析失败", "解析失败" in err, err[:160])


def test_pixel_size() -> None:
    print("\n== 13. 图片像素尺寸识别 ==")
    check("PNG 1×1", m.image_px(PNG_1PX) == (1, 1), str(m.image_px(PNG_1PX)))
    # 手工构造一个最小 GIF 头
    gif = b"GIF89a" + struct.pack("<HH", 320, 240) + b"\x00" * 20
    check("GIF 320×240", m.image_px(gif) == (320, 240), str(m.image_px(gif)))
    bmp = b"BM" + b"\x00" * 16 + struct.pack("<ii", 640, 480) + b"\x00" * 8
    check("BMP 640×480", m.image_px(bmp) == (640, 480), str(m.image_px(bmp)))
    # JPEG：SOI + APP0 + SOF0
    jpeg = (b"\xff\xd8" + b"\xff\xe0" + struct.pack(">H", 16) + b"\x00" * 14
            + b"\xff\xc0" + struct.pack(">H", 17) + b"\x08"
            + struct.pack(">HH", 200, 137) + b"\x00" * 8)
    check("JPEG 137×200", m.image_px(jpeg) == (137, 200), str(m.image_px(jpeg)))
    check("乱码返回 None", m.image_px(b"not an image at all") is None)


def test_snippet_unit() -> None:
    print("\n== 14. LaTeX 片段生成单元测试 ==")
    f = "a_01.png"
    check("center", m.latex_snippet(f, 12.345, "center") ==
          "\\begin{center}\n\\includegraphics[width=12.35cm]{a_01.png}\n\\end{center}")
    check("right", m.latex_snippet(f, 5.0, "right") ==
          "\\begin{flushright}\n\\includegraphics[width=5.00cm]{a_01.png}\n\\end{flushright}")
    check("none", m.latex_snippet(f, 5.0, "none") ==
          "\\includegraphics[width=5.00cm]{a_01.png}")
    check("宽度未知用兜底", m.latex_snippet(f, None, "none") ==
          "\\includegraphics[width=0.8\\linewidth]{a_01.png}")


def test_html_escaping(d: str) -> None:
    print("\n== 15. 文件名含特殊字符时的转义 ==")
    import html as _html

    doc = m.build_preview_html(
        "x", "x.docx", "仅正文", "center",
        [("a<b>_01.png", 'orig&"quote".png', 3.0, PNG_1PX)],
    )
    check("文件名已转义", "a&lt;b&gt;_01.png" in doc and "a<b>_01.png" not in doc)
    check("原文件名已转义", "orig&amp;" in doc)
    # HTML 里的片段文本必然带实体，浏览器渲染 / 复制时会解码回原文，
    # 所以这里要验证的是"解码后等于原始片段"
    check("片段解码后文件名完整", "\\includegraphics[width=3.00cm]{a<b>_01.png}"
          in _html.unescape(doc))
    check("data-file 解码后为原名", 'data-file="a<b>_01.png"' in _html.unescape(doc))


def test_json_mode(d: str) -> None:
    print("\n== 16. --json 机器可读输出 ==")
    import json as _json

    src = os.path.join(d, f"{DOC_NAME}.docx")
    root = os.path.join(d, "T_json")
    code, out, err = run([src, "-o", root, "--json"])
    check("退出码 0", code == 0, err[:200])

    try:
        data = _json.loads(out)
        parsed = True
    except ValueError as e:
        data, parsed = {}, False
        check("stdout 是合法 JSON", False, f"{e} / {out[:120]}")
    if parsed:
        check("stdout 是合法 JSON", True)
        check("顶层 ok=true", data.get("ok") is True)
        check("带工具名与版本", data.get("tool") == m.TOOL_NAME
              and data.get("version") == m.__version__)
        check("不再打印人类可读报告", "[输入]" not in out and "[产物]" not in out)
        check("路径字段齐全", all(data.get(k) for k in
                              ("out_dir", "figs_dir", "preview_html")))
        check("产物路径指向 T_json", data["out_dir"] == os.path.join(root, DOC_NAME))

        check("images 3 条", len(data.get("images", [])) == 3, str(len(data.get("images", []))))
        check("kept=3 / skipped=3（candidates 含页眉图与孤立图，共 6）",
              data["counts"] == {"candidates": 6, "kept": 3, "skipped": 3},
              str(data.get("counts")))

        by_media = {im["media"]: im for im in data["images"]}
        check("image1.png 在列", "image1.png" in by_media)
        check("宽度写入 JSON（11.43）", by_media["image1.png"]["width_cm"] == 11.43,
              str(by_media.get("image1.png", {}).get("width_cm")))
        check("像素尺寸写入 JSON", by_media["image1.png"]["width_px"] == 1)
        check("snippet 与宽度一致",
              ("\\includegraphics[width=11.43cm]{" + f"{DOC_NAME}_01.png" + "}")
              in by_media["image1.png"]["snippet"],
              by_media["image1.png"]["snippet"])
        check("重复引用记 occurrences=2", by_media["image1.png"]["occurrences"] == 2,
              str(by_media["image1.png"]["occurrences"]))
        check("doc_order 为文档序（image1 第一）", by_media["image1.png"]["doc_order"] == 1,
              str(by_media["image1.png"]["doc_order"]))
        check("doc_order 跳过被过滤图（vmlpic=5）",
              by_media["vmlpic.png"]["doc_order"] == 5,
              str(by_media["vmlpic.png"]["doc_order"]))
        check("doc_image_total 含被过滤图（6）", data["doc_image_total"] == 6,
              str(data.get("doc_image_total")))
        check("每张图一段（1/1）",
              all(im["i_in_para"] == 1 and im["n_in_para"] == 1 for im in data["images"]))
        check("skipped 带原因", any(s["media"] == "tiny.png" for s in data["skipped"]))
        check("stats 透出", data["stats"]["drawing"] == 5, str(data.get("stats")))

    # --json 优先于 --quiet
    root2 = os.path.join(d, "T_json_q")
    code, out, err = run([src, "-o", root2, "--json", "--quiet"])
    check("--json 优先于 --quiet", code == 0 and out.lstrip().startswith("{"), out[:80])

    # 无图文档：也要给出可解析的 JSON
    root3 = os.path.join(d, "T_json_empty")
    code, out, err = run([os.path.join(d, "无图.docx"), "-o", root3, "--json"])
    try:
        empty = _json.loads(out)
    except ValueError:
        empty = None
    check("无图文档 JSON 可解析", isinstance(empty, dict), out[:120])
    check("无图文档 images 为空且带 note",
          bool(empty) and empty["images"] == [] and empty["note"], str(empty)[:160])

    # 出错时（--json）stdout 也写一份 ok=false，方便调用方一次解析
    code, out, err = run([os.path.join(d, "老格式.doc"), "-o", root, "--json"])
    try:
        bad = _json.loads(out)
    except ValueError:
        bad = None
    check("出错时退出码 1", code == 1, f"实际 {code}")
    check("出错时 stdout 给 ok=false", isinstance(bad, dict) and bad["ok"] is False,
          out[:140])
    check("出错时 error 可读", bool(bad) and "只接受 .docx" in bad.get("error", ""),
          str(bad)[:160])


def test_doc_order_unit() -> None:
    print("\n== 17. 文档序 / 题号启发式（单元） ==")
    import zipfile as _zip

    def same_para(*nodes: str) -> str:
        """把若干 drawing 塞进同一个段落（drawing() 每个自带 <w:p>，这里剥掉再合并）。"""
        inner = [n[len("<w:p>"):-len("</w:p>")] for n in nodes]
        return "<w:p>" + "".join(inner) + "</w:p>"

    doc = (
        f'<?xml version="1.0"?><w:document {_W} {_WP} {_A} {_R}>'
        "<w:body>"
        "<w:p><w:r><w:t>3．如图所示，题干在此。</w:t></w:r></w:p>"   # 题干段（无图）
        + drawing("rId5", 3600000, 1000000)                          # image1 文档序 1
        + "<w:p><w:r><w:t>A．甲</w:t></w:r><w:r><w:t>B．乙</w:t></w:r></w:p>"
        + same_para(drawing("rId6", 3600000, 1000000),               # image2 文档序 2
                    drawing("rId8", 3600000, 1000000))               # image1 再次引用 → 文档序 3
        + "<w:p><w:r><w:t>普通段落</w:t></w:r></w:p>"
        + drawing("rId5", 3600000, 1000000)                          # image1 文档序 4
        + "</w:body></w:document>"
    )
    tmp = tempfile.mkdtemp(prefix="docx_order_")
    try:
        docx = os.path.join(tmp, "t.docx")
        with _zip.ZipFile(docx, "w") as z:
            z.writestr("word/document.xml", doc)
            z.writestr("word/_rels/document.xml.rels", RELS)
            for n in ("image1.png", "image2.jpeg"):
                z.writestr(f"word/media/{n}", PNG_1PX)

        with _zip.ZipFile(docx) as zf:
            omap, total = m.collect_doc_order(zf)

        check("正文图片总数 4", total == 4, str(total))
        i1 = omap["image1.png"]
        i2 = omap["image2.jpeg"]
        check("image1 首现在文档第 1 张", i1["doc_order"] == 1, str(i1["doc_order"]))
        check("image1 共被引用 3 次", i1["occurrences"] == 3, str(i1["occurrences"]))
        check("image1 题号启发式 = 3", i1["stem_no"] == 3, str(i1["stem_no"]))
        check("image1 上文是题干段", "题干在此" in i1["prev_text"], i1["prev_text"])
        check("image1 独占一段（1/1）",
              (i1["i_in_para"], i1["n_in_para"]) == (1, 1),
              f"{i1['i_in_para']}/{i1['n_in_para']}")
        check("image2 首现在文档第 2 张", i2["doc_order"] == 2, str(i2["doc_order"]))
        check("image2 与另一图同段 → 1/2",
              (i2["i_in_para"], i2["n_in_para"]) == (1, 2),
              f"{i2['i_in_para']}/{i2['n_in_para']}")
        check("image2 题号沿用上文 3（跨选项段回溯）", i2["stem_no"] == 3, str(i2["stem_no"]))
        check("image2 上文取最近的非空段", "甲" in i2["prev_text"], i2["prev_text"])
        check("段落文字过长时截断",
              len(m._clip("甲" * 500)) == m.JSON_TEXT_LIMIT + 1)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# ---------------------------------------------------------------- 入口

def main() -> int:
    tmp = tempfile.mkdtemp(prefix="docx_extract_selftest_")
    try:
        build_main_docx(os.path.join(tmp, f"{DOC_NAME}.docx"))
        build_invalid_inputs(tmp)

        test_input_validation(tmp)
        test_body_mode(tmp)
        test_preview_html(tmp)
        test_align(tmp)
        test_keep_unknown(tmp)
        test_include_header_footer(tmp)
        test_include_vector(tmp)
        test_stale_cleanup(tmp)
        test_other_options(tmp)
        test_edge_cases(tmp)
        test_pixel_size()
        test_snippet_unit()
        test_html_escaping(tmp)
        test_json_mode(tmp)
        test_doc_order_unit()
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    print("\n" + "=" * 48)
    print(f"结果：{_ok} 通过 / {_fail} 失败")
    print("=" * 48)
    return 1 if _fail else 0


if __name__ == "__main__":
    sys.exit(main())
