#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""pipeline 打包/同步脚本的最小回归单测。

校验 sync_vendor 与 pack_skillhub 的排除规则一致（任务 3.3），以及
SHARED_FILES 单一真相源已声明（任务 1.1）。

直接跑：python3 selftest.py   （退出码 0 = 全过，1 = 有失败）
仅用标准库，无第三方依赖。
"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import sync_vendor as sv          # noqa: E402

# 抽出的脚本（Step 3 / 4 / 5a′ / 5a / 交付门禁 / 风格合规 / 落版自检），做导入冒烟检测：可 import 且 main 可调用
for _mod in ("read_docx_text", "map_figures", "pdf_image_info", "probe",
             "preflight", "stylelint", "verify_diff"):
    try:
        _m = __import__(_mod)
        assert callable(getattr(_m, "main", None))
    except Exception as _e:                     # noqa: BLE001
        print(f"  [X] 导入冒烟 {_mod}: {_e}")
        sys.exit(1)

import verify_diff as vd                     # noqa: E402  纯函数单测用
import stylelint as sl                       # noqa: E402  纯函数单测用

# pack_skillhub 在兄弟 skill gua-skillhub-release 里；同家族安装时校验排除规则一致，
# 单独装 pipeline 时优雅跳过（不算失败）。
_SKILLHUB = HERE.parent.parent / "gua-skillhub-release" / "scripts"
if str(_SKILLHUB) not in sys.path:
    sys.path.insert(0, str(_SKILLHUB))
try:
    import pack_skillhub as pk     # noqa: E402
except ModuleNotFoundError:
    pk = None

# sync_vendor 与 pack_skillhub 的排除规则唯一真相源（两处必须一致）
CANON_DIRS = {"__pycache__", ".git", ".ipynb_checkpoints", ".pytest_cache"}
CANON_FILES = {".DS_Store", ".gitignore", ".gitattributes"}


def t(name, cond):
    print(("  [✓] " if cond else "  [X] ") + name)
    return bool(cond)


def main() -> int:
    ok = True

    ok &= t("sync_vendor EXCLUDE_DIRS == 规范",
            sv.EXCLUDE_DIRS == CANON_DIRS)
    ok &= t("sync_vendor EXCLUDE_FILES == 规范",
            sv.EXCLUDE_FILES == CANON_FILES)
    ok &= t("SHARED_FILES 已声明且非空",
            bool(sv.SHARED_FILES))
    ok &= t("SHARED_FILES 含 check_risky_glyphs 与 extract_pdf",
            any("check_risky_glyphs.py" in rel for rel, _, _ in sv.SHARED_FILES) and
            any("extract_pdf.py" in rel for rel, _, _ in sv.SHARED_FILES))
    ok &= t("SHARED_FILES 含 probe 与 preflight",
            any("probe.py" in rel for rel, _, _ in sv.SHARED_FILES) and
            any("preflight.py" in rel for rel, _, _ in sv.SHARED_FILES))
    ok &= t("SHARED_FILES 含 verify_diff",
            any("verify_diff.py" in rel for rel, _, _ in sv.SHARED_FILES))
    ok &= t("SHARED_FILES 含 stylelint",
            any("stylelint.py" in rel for rel, _, _ in sv.SHARED_FILES))
    ok &= t("SHARED_FILES 含两个 organizer 共用的验收清单",
            any("references/checklist.md" in rel for rel, _, _ in sv.SHARED_FILES))

    # preflight 的 G 组（风格合规）委托 stylelint.py —— 少了它门禁就是"软门"
    import preflight as pf                    # noqa: E402
    ok &= t("preflight 有 G 组（group_g，委托 stylelint）",
            callable(getattr(pf, "group_g", None)))
    ok &= t("stylelint 有 --fix 与 SUMMARY 契约（preflight 靠它解析）",
            callable(getattr(sl, "fix_text", None)) and
            str(getattr(sl, "SUMMARY_PREFIX", "")) == "# SUMMARY")

    # verify_diff 的纯函数（汉字骨架 / tex 剥离 / 空白归一化 / 差异块判定）
    ok &= t("verify_diff.han_skeleton 只留汉字",
            vd.han_skeleton("从C到D 位移为x1，速度2 m/s²") == "从到位移为速度")
    _stripped = vd.strip_tex(r"\documentclass{guaLearningPlan} 甲乙 $x_1$ \djykh{答案} % 注释")
    ok &= t("verify_diff.strip_tex 去注释/命令名/结构符",
            "甲乙" in _stripped and "答案" in _stripped
            and "documentclass" not in _stripped and "%" not in _stripped)
    ok &= t("verify_diff.norm_ws 去空白（xeCJK 自插空格也去掉）",
            vd.norm_ws("对第1 张纸\nPO ⊥MN") == "对第1张纸PO⊥MN")
    _r, _blocks = vd.han_diff("甲乙丙丁", "甲乙", )
    ok &= t("verify_diff.han_diff 识别「源有 tex 无」漏字块",
            any((not b) and a for _op, a, b, _n in _blocks))

    # verify_diff 新增的两个普查纯函数
    _rows = vd.char_census("甲1∶2 × ② Ⅰ 乙")
    _codes = {o for o, _c, _n, _name in _rows}
    ok &= t("verify_diff.char_census 命中非 CJK 非 ASCII（比号/乘号/圈码/罗马数字）",
            {ord("∶"), ord("×"), ord("②"), ord("Ⅰ")} <= _codes
            and ord("甲") not in _codes and ord("1") not in _codes)
    # ⚠️ 「全角句点」量的是 U+FF0E（`．`，选项标签那位），不是 U+3002（`。`）
    _tally = dict((k, n) for k, _ch, n in vd.punct_tally("甲，乙,丙．丁. 0.20。"))
    ok &= t("verify_diff.punct_tally 四格标点统计（含小数点的半角句点）",
            _tally["全角逗号"] == 1 and _tally["半角逗号"] == 1
            and _tally["全角句点"] == 1 and _tally["半角句点"] == 2)

    # 排版侧验收清单是「共用一页 + 机械同步」：两个 organizer 都在场时顺手核对
    # 逐字节一致 —— 漂移就意味着同样的交付动作在不同 skill 里有两套说法。
    _root = HERE.parent.parent
    _cl = _root / "gua-learningplan-organizer" / "references" / "checklist.md"
    _ce = _root / "gua-exam-organizer" / "references" / "checklist.md"
    if _cl.is_file() and _ce.is_file():
        ok &= t("organizer 验收清单两份逐字节一致",
                _cl.read_bytes() == _ce.read_bytes())
    else:
        print("  [~] 跳过验收清单一致性校验（两个 organizer 未同时安装）")

    # 共享文件「单一真相源」的通用落地校验：canonical 与各 consumer 副本逐字节一致。
    # 只统计**双方都在场**的副本，缺件不算失败（单装场景）。checklist 已单独查过，跳过。
    _shared_checked = 0
    for _rel, _canon, _consumers in sv.SHARED_FILES:
        if _rel == "references/checklist.md":
            continue
        _src = _root / _canon / _rel
        if not _src.is_file():
            continue
        for _cons in _consumers:
            _dst = _root / _cons / _rel
            if not _dst.is_file():
                continue
            _shared_checked += 1
            ok &= t(f"共享文件副本一致 {_rel}（{_canon} → {_cons}）",
                    _src.read_bytes() == _dst.read_bytes())
    if _shared_checked == 0:
        print("  [~] 跳过共享文件副本一致性校验（相关 skill 未同时安装）")

    if pk is not None:
        ok &= t("pack_skillhub EXCLUDE_DIRS == 规范",
                pk.EXCLUDE_DIRS == CANON_DIRS)
        ok &= t("pack_skillhub EXCLUDE_FILES == 规范",
                pk.EXCLUDE_FILES == CANON_FILES)
        ok &= t("两脚本排除规则完全一致",
                sv.EXCLUDE_DIRS == pk.EXCLUDE_DIRS and
                sv.EXCLUDE_FILES == pk.EXCLUDE_FILES)
    else:
        print("  [~] 跳过 pack_skillhub 一致性校验（未安装 gua-skillhub-release）")

    print()
    if ok:
        print("[✓] pipeline 打包/同步单测全过")
    else:
        print("[X] 有单测失败")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
