#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""layout_probe + 图框拆分 + 后处理（腐蚀收缩 / 重叠与近邻合并）。

用法与 layout_probe.py 完全一致（相同参数、相同输出字段），只多做三步：
  1) 底层探针 analyze 后把 figures 经 figure_split 拆分（多联图拆为独立面板）；
  2) 腐蚀收缩：拆分出的每个框四边向内剥离空白边，收到墨迹的最小外接矩形；
  3) 合并规则：重叠/相交必并；同一高度带、水平间隙 ≤ merge_gap 的并排图框并为一个。
  --no-split 可关闭以上处理，此时行为与底层 layout_probe 完全一致。

底层脚本默认取同目录的 layout_probe_p0.py（题库测试窗口），没有则取 layout_probe.py；
也可用环境变量 LAYOUT_PROBE_BASE 指定。输出接口（JSON 字段、CLI 选项、退出码）不变。
"""

from __future__ import annotations

import importlib.util
import os
import sys

from figure_split import split_figures


def _load_base():
    here = os.path.dirname(os.path.abspath(__file__))
    cand = []
    env = os.environ.get("LAYOUT_PROBE_BASE", "").strip()
    if env:
        cand.append(env)
    for name in ("layout_probe_p0.py", "layout_probe.py"):
        cand.append(os.path.join(here, name))
    for p in cand:
        if os.path.exists(p):
            spec = importlib.util.spec_from_file_location("_layout_probe_base", p)
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            return mod, p
    raise SystemExit("找不到底层 layout_probe 脚本")


_SPLIT_ON = True


def _in_zones(b, zones):
    cx = (b[0] + b[2]) / 2.0
    cy = (b[1] + b[3]) / 2.0
    return any(z[0] <= cx <= z[2] and z[1] <= cy <= z[3] for z in zones)


def _merge_boxes(boxes, gap, zones=()):
    """重叠/相交必并；同高度带、间隙 ≤ gap 的并排框并为一个。"""
    items = [list(b) for b in boxes]
    changed = True
    while changed:
        changed = False
        out = []
        for b in items:
            if zones and _in_zones(b, zones):
                out.append(b)
                continue
            hit = None
            for g in out:
                if zones and _in_zones(g, zones):
                    continue
                yov = min(b[3], g[3]) - max(b[1], g[1]) + 1
                ymin = max(1, min(b[3] - b[1] + 1, g[3] - g[1] + 1))
                gx = max(b[0] - g[2], g[0] - b[2], 0)
                gy = max(b[1] - g[3], g[1] - b[3], 0)
                if (gx == 0 and gy == 0) or (yov / float(ymin) >= 0.5 and gx <= gap and gy == 0):
                    hit = g
                    break
            if hit is None:
                out.append(b)
            else:
                hit[0] = min(hit[0], b[0]); hit[1] = min(hit[1], b[1])
                hit[2] = max(hit[2], b[2]); hit[3] = max(hit[3], b[3])
                changed = True
        items = out
    return items


def _postprocess(res, extra_boxes, meta, base):
    meta = meta or {}
    th = res.get("text_h") or 27
    gap = meta.get("merge_gap") or th
    zones = meta.get("table_zones") or []
    par = meta.get("par") or {}
    boxes = [[b[0], b[1], b[2], b[3]] for b in extra_boxes]
    # 1) 合并规则：重叠/相交必并；同高度带、水平间隙 ≤ merge_gap 的并排框并为一个
    boxes = _merge_boxes(boxes, gap, zones)
    # 2) 腐蚀收缩：剥掉空白边，收到墨迹的最小外接矩形（表格内图片跳过）
    img = res.get("_image")
    if img is not None and par and par.get("erode_ink_max", 0) > 0 and boxes:
        boxes = base.erode_tight_boxes(boxes, img, par, meta.get("erode_k", 1.0), zones)
    text_w = max(1, int((res.get("text") or {}).get("max_width") or 1))
    W, H = res.get("size") or (1, 1)
    out = []
    for a, b, c, d in boxes:
        a, b, c, d = int(a), int(b), int(c), int(d)
        out.append({
            "x0": a, "y0": b, "x1": c, "y1": d, "w": c - a + 1, "h": d - b + 1,
            "w_ratio_of_image": round((c - a + 1) / max(1, W), 4),
            "w_ratio_of_text": round((c - a + 1) / text_w, 4),
        })
    return out


def _install(base):
    orig_analyze = base.analyze

    def analyze_with_split(path, **over):
        res = orig_analyze(path, **over)
        if _SPLIT_ON:
            img = res.get("_image")
            text_w = int((res.get("text") or {}).get("max_width") or 0)
            W, H = res.get("size") or (img.width, img.height)
            figs = split_figures(
                res.get("figures") or [], img, res.get("text_h") or 27,
                text_w, W, H,
            )
            res["figures"] = _postprocess(
                res, [(f["x0"], f["y0"], f["x1"], f["y1"]) for f in figs],
                getattr(base, "_LAST_META", None), base
            )
        return res

    base.analyze = analyze_with_split


def main(argv=None):
    global _SPLIT_ON
    args = list(sys.argv[1:] if argv is None else argv)
    if "--no-split" in args:
        _SPLIT_ON = False
        args = [a for a in args if a != "--no-split"]
    base, _base_path = _load_base()
    _install(base)
    sys.argv = [sys.argv[0]] + args
    base.main()


if __name__ == "__main__":
    main()
