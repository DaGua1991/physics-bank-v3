#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把一道题库题组装成完整提示词。

用法
----
    python3 build_prompt.py <题目目录>                 # 打印完整提示词
    python3 build_prompt.py <题目目录> --out p.md      # 存文件
    python3 build_prompt.py <题目目录> --json          # 输出结构化（给 API 调用）
    python3 build_prompt.py <题目目录> --json --with-images   # 附图的 base64

设计
----
- **不依赖 PyYAML**：meta.yml 只取 id / type 两个字段，用正则足够。
- 题图按 `fig/` 实际文件列出；调用方负责把图片作为多模态输入附上。
- q.tex 原样嵌入（含 minipage、includegraphics），保留位置信息，不做改写。
"""

import argparse
import base64
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROMPT = HERE.parent / "prompts" / "solve.md"

IMG_EXT = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp")
# 题库系统插入的分隔注释，对模型无意义，去掉可省 token
SYS_COMMENT = re.compile(r"^\s*%\s*(?:>>>|<<<)\s*physics-bank.*$", re.M)


def read_meta(meta_path):
    """只取需要的两个字段，避免引入 yaml 依赖。"""
    out = {"id": "", "type": ""}
    if not meta_path.exists():
        return out
    text = meta_path.read_text(encoding="utf-8", errors="ignore")
    for key in ("id", "type"):
        m = re.search(r"^%s:\s*(.+?)\s*$" % key, text, re.M)
        if m:
            out[key] = m.group(1).strip().strip("'\"")
    return out


def clean_tex(tex):
    """去掉题库系统标记行；其余原样保留。"""
    return SYS_COMMENT.sub("", tex).strip()


def collect_images(qdir):
    figdir = Path(qdir) / "fig"
    if not figdir.is_dir():
        return []
    return sorted(p for p in figdir.iterdir()
                  if p.is_file() and p.suffix.lower() in IMG_EXT)


def build(qdir):
    qdir = Path(qdir).expanduser().resolve()
    if not qdir.is_dir():
        raise SystemExit("✗ 不是目录：%s" % qdir)

    meta = read_meta(qdir / "meta.yml")
    qfile = qdir / "q.tex"
    qtex = clean_tex(qfile.read_text(encoding="utf-8")) if qfile.exists() else ""
    if not qtex:
        raise SystemExit("✗ 没找到 q.tex 或内容为空：%s" % qdir)

    ident = meta.get("id") or qdir.name
    qtype = meta.get("type") or "计算题"

    template = PROMPT.read_text(encoding="utf-8")
    prompt = (template
              .replace("{{ID}}", ident)
              .replace("{{TYPE}}", qtype)
              .replace("{{Q_TEX}}", qtex))

    return {"id": ident, "type": qtype, "prompt": prompt,
            "q_tex": qtex, "images": [str(p) for p in collect_images(qdir)],
            "dir": str(qdir)}


def main(argv=None):
    ap = argparse.ArgumentParser(description="为一道题库题生成固定提示词")
    ap.add_argument("qdir", help="题目目录（含 q.tex / meta.yml / fig/）")
    ap.add_argument("--out", help="写入文件（默认打印到标准输出）")
    ap.add_argument("--json", action="store_true",
                    help="输出结构化 JSON：system / user / images")
    ap.add_argument("--with-images", action="store_true",
                    help="配合 --json，把图片转成 base64 一并给出")
    ap.add_argument("--stats", action="store_true", help="只报规模，不输出全文")
    args = ap.parse_args(argv)

    r = build(args.qdir)

    if args.stats:
        n_img = len(r["images"])
        print("id=%s  type=%s  题干 %d 字  提示词 %d 字  图 %d 张"
              % (r["id"], r["type"], len(r["q_tex"]),
                 len(r["prompt"]), n_img))
        for p in r["images"]:
            print("  图：%s" % p)
        return 0

    if args.json:
        payload = {"id": r["id"], "type": r["type"],
                   "system": "", "user": r["prompt"],
                   "images": r["images"]}
        if args.with_images:
            payload["image_data"] = []
            for p in r["images"]:
                b = Path(p).read_bytes()
                payload["image_data"].append({
                    "path": p,
                    "mime": "image/png" if p.lower().endswith(".png") else "image/jpeg",
                    "b64": base64.b64encode(b).decode("ascii")})
        text = json.dumps(payload, ensure_ascii=False, indent=2)
    else:
        text = r["prompt"]

    if args.out:
        Path(args.out).write_text(text, encoding="utf-8")
        print("已写入 %s（%d 字）" % (args.out, len(text)))
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
