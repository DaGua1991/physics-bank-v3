#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 gua-docx-pipeline 依赖的三个原子 skill 镜像进 vendor/。

目的：让 gua-docx-pipeline **单装可用**（不必先装另外三个 skill），
同时保证原子 skill 仍可独立使用、且仍是规范的权威源。

设计要点
--------
* 只镜像**文本与脚本资源**（SKILL.md / references / scripts / assets/template /
  assets/images）。`assets/fonts` 默认**不镜像**——它占 ~112 MB，是三个 skill 的
  体积大头，而目标机器通常已装同款系统字体（思源宋体、思源黑体、霞鹜文楷）；
  需要「零依赖分发给别人」时用 `--with-fonts` 生成全量镜像。
* 原子 skill 的 `SKILL.md` 在 vendor 内重命名为 **`GUIDE.md`**，避免被 skill
  加载器递归扫到、变成重复可触发的 skill。
* 每次同步写 `vendor/MANIFEST.json`（逐文件 sha256 + 源 skill 版本号），
  供 `--check` 做漂移体检：原子 skill 更新后，能立刻看出 vendor 副本已过期。
* 原子 skill 之间共享的**文件**（脚本 `check_risky_glyphs.py` / `extract_pdf.py` /
  `probe.py` / `preflight.py` / `verify_diff.py` / `stylelint.py` / `selftest.py`，
  以及排版侧验收清单 `references/checklist.md`）由 `SHARED_FILES`
  指定 canonical，sync 时从 canonical 复制到各 consumer 再镜像进 vendor，
  避免多份手工拷贝互相漂移（`--check` 也会校验这些副本的一致性）。
  清单也走这条路，是因为学案 / 试卷两档只有骨架命令不同，**共用一页、
  差异写成对照表**比各维护一份更不容易分叉。
* ⚠️ `scripts/selftest.py` 在 pipeline 与 learningplan 里**同名不同物**：
  pipeline 那份测打包/同步排除规则与导入冒烟，learningplan 那份（共享给 exam）
  测 `check_risky_glyphs` / `extract_pdf` / `stylelint` 的纯函数。
  故 learningplan 那份**绝不能**把 pipeline 列为 consumer。

用法
----
    # 全量重建 vendor/（默认不含字体）
    python3 sync_vendor.py

    # 只体检、不写盘：看 vendor 是否与已装的原子 skill 一致
    python3 sync_vendor.py --check

    # 连字体一起镜像（真·零依赖，体积 ~113 MB）
    python3 sync_vendor.py --with-fonts

    # 自定义 skills 根目录 / 目标目录
    python3 sync_vendor.py --skills-root ~/.workbuddy/skills --dest ./vendor
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path

# 被镜像的原子 skill —— 与 SKILL.md 里「内置镜像」一节保持一致
MIRRORED = (
    ("docx-image-extractor", "提图引擎"),
    ("gua-learningplan-organizer", "学案排版"),
    ("gua-exam-organizer", "试卷排版"),
)

# 跨原子 skill 共享的文件（单一真相源）
# canonical = 权威源所在 skill；consumers = 需要保留本地副本的其它原子 skill。
# sync 时从 canonical 复制到所有 consumers，再镜像进 vendor——「改一处、跑一次
# sync」所有副本同步，杜绝手工多份拷贝漂移。各副本仍各自保留，保证 skill 自包含。
SHARED_FILES = (
    ("scripts/check_risky_glyphs.py", "gua-learningplan-organizer", ("gua-exam-organizer",)),
    ("scripts/extract_pdf.py", "gua-learningplan-organizer", ("gua-exam-organizer",)),
    # PDF 取证探针：权威源在 pipeline，两个 organizer 各持一份副本 ——
    # 这样**单装 organizer 也能跑 probe.py**（规范文档里多处引用它，
    # 不带上就会出现「引用了却取不到」的死链）。
    ("scripts/probe.py", "gua-docx-pipeline",
     ("gua-learningplan-organizer", "gua-exam-organizer")),
    # 交付前门禁（一条命令跑完 checklist 的 A–E 组）：权威源在 pipeline，
    # 两个 organizer 各持一份副本 —— 这样**不经 pipeline 直接交付**时也能跑门禁，
    # 把「验收清单」从靠自觉的软约束变成退出码可判的硬约束。
    # 它会自适应搜索 probe.py / check_risky_glyphs.py 的位置（同目录 → vendor →
    # 同级 skill），所以三个 skill 单装都能用。
    ("scripts/preflight.py", "gua-docx-pipeline",
     ("gua-learningplan-organizer", "gua-exam-organizer")),
    # 风格合规检查（把 dongjy-tex 风格包压成可执行判据：26 条判据 + `--fix` 8 条白名单）：
    # 权威源在 pipeline，两个 organizer 各持一份副本 —— 理由同 preflight：
    # preflight 的 **G1 组**就是委托它跑的，不带上就会出现「引用了却取不到」的死链。
    ("scripts/stylelint.py", "gua-docx-pipeline",
     ("gua-learningplan-organizer", "gua-exam-organizer")),
    # 落版自检五连（汉字序列 diff / 丢字复核 / 改后回读 / 正反串计数 / 字符普查）：
    # 权威源在 pipeline，
    # 两个 organizer 各持一份副本 —— checklist 的 E3.5 与 Step 7.5 都指向它，
    # 不给副本就会「引用了却取不到」（organizer 没有 references/step7-verify-rework.md）。
    ("scripts/verify_diff.py", "gua-docx-pipeline",
     ("gua-learningplan-organizer", "gua-exam-organizer")),
    # 排版侧验收清单：学案 / 试卷**共用一页**（模板差异在同一页的对照表里），
    # 只有骨架命令不同，不值得各维护一份 —— canonical 取 learningplan，
    # exam 持等份副本。这样「任何模型都能交付」的覆盖也落到了不经 pipeline 的场景。
    ("references/checklist.md", "gua-learningplan-organizer",
     ("gua-exam-organizer",)),
    # 排版 skill 的最小回归单测：测的是两个共享脚本（check_risky_glyphs /
    # extract_pdf）的纯函数，学案 / 试卷通用 → 共用一份，canonical 在 learningplan
    # （与上面两个脚本的 canonical 保持一致）。
    # ⚠️ 与 pipeline 自己的 `scripts/selftest.py` **同名不同物**（那个测打包/同步
    # 排除规则与导入冒烟），所以 **pipeline 绝不能加进 consumer**，否则会被覆盖。
    ("scripts/selftest.py", "gua-learningplan-organizer",
     ("gua-exam-organizer",)),
)

# 永不镜像的内容。与 pack_skillhub.py 的排除规则保持一致（改动需两处同步）。
EXCLUDE_DIRS = {"__pycache__", ".git", ".ipynb_checkpoints", ".pytest_cache"}
EXCLUDE_FILES = {".DS_Store", ".gitignore", ".gitattributes"}
# 默认不镜像的大体积目录（--with-fonts 时解除）。按路径分量比对。
FONT_DIR_PARTS = ("assets", "fonts")

SKILL_MD = "SKILL.md"
GUIDE_MD = "GUIDE.md"          # vendor 内的改名，防被当成独立 skill

# 安全护栏：绝不把镜像目标放在这些位置的**正上方**
# （--dest 误传时，同步会删掉 `<dest>/<skill名>` 里不属于源盘的文件）
FORBIDDEN_DEST = {
    Path("/"), Path("/Users"), Path("/Applications"), Path("/System"),
    Path("/Library"), Path("/tmp"), Path("/private"),
    Path.home(),
    Path.home() / "Desktop", Path.home() / "Documents",
    Path.home() / "Downloads", Path.home() / "Pictures",
    Path.home() / "Library", Path.home() / ".workbuddy",
    Path.home() / ".workbuddy" / "skills",
}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def read_frontmatter_version(skill_dir: Path) -> str:
    """从 SKILL.md frontmatter 里读 version（读不到就返回 '?'）。"""
    idx = skill_dir / SKILL_MD
    if not idx.is_file():
        return "?"
    try:
        head = idx.read_text(encoding="utf-8", errors="replace")[:2000]
    except OSError:
        return "?"
    m = re.search(r"^version:\s*(\S+)", head, re.M)
    return m.group(1).strip("'\"") if m else "?"


def iter_files(root: Path, with_fonts: bool):
    """产出 root 下所有该镜像的文件（相对路径）。"""
    for p in sorted(root.rglob("*")):
        if not p.is_file():
            continue
        rel = p.relative_to(root)
        if p.name in EXCLUDE_FILES:
            continue
        if any(part in EXCLUDE_DIRS for part in rel.parts):
            continue
        if not with_fonts and rel.parts[:len(FONT_DIR_PARTS)] == FONT_DIR_PARTS:
            continue
        yield rel


def target_rel(rel: Path) -> Path:
    """vendor 内的目标相对路径：SKILL.md → GUIDE.md。"""
    if rel.as_posix() == SKILL_MD:
        return Path(GUIDE_MD)
    return rel


def build_manifest(dest_root: Path, skills_root: Path, with_fonts: bool) -> dict:
    """按「源盘现状」构造期望的 manifest（不写盘）。"""
    manifest: dict = {
        "generated_by": "gua-docx-pipeline/scripts/sync_vendor.py",
        "with_fonts": with_fonts,
        "skills_root": str(skills_root),
        "mirrored": {},
    }
    for name, role in MIRRORED:
        src = skills_root / name
        if not src.is_dir():
            manifest["mirrored"][name] = {"role": role, "missing": True}
            continue
        files = {}
        for rel in iter_files(src, with_fonts):
            files[target_rel(rel).as_posix()] = sha256(src / rel)
        manifest["mirrored"][name] = {
            "role": role,
            "source_version": read_frontmatter_version(src),
            "file_count": len(files),
            "files": files,
        }
    return manifest


def assert_safe_dest(dest_root: Path) -> None:
    """拒绝把镜像目标放在敏感目录。

    脚本会删除 `--dest/<skill名>` 内**不属于源盘的文件**，若 --dest 误传到个人目录
    （桌面、文稿、下载…），就会删掉里面同名文件夹中的文件。这里硬拦。
    """
    r = dest_root.resolve()
    if r in FORBIDDEN_DEST or r.parent == Path("/"):
        raise SystemExit(
            f"[X] 拒绝把 --dest 指向 {r}\n"
            f"    这是个人/系统目录，脚本会删除其中的同名子目录里的文件。\n"
            f"    请改用专门的目录，例如 --dest /tmp/gua-vendor "
            f"或默认的 <本 skill>/vendor")


def prune_extra(dst: Path, wanted: set[Path]) -> int:
    """删掉镜像目录里不再需要的文件，并清掉空目录。返回删除的文件数。

    刻意**不用 `shutil.rmtree`**：整目录删除一旦被拦（沙箱把它转成"移到废纸篓"
    而失败、目录被占用、权限不足），镜像就会半途而废、留下残缺副本——今天实测
    撞上过（`FSPathMakeRefWithOptions failed (status -43)`，5 个文件凭空消失）。
    逐文件增删改可**重复执行、断点自愈**，失败也只影响个别文件。
    """
    if not dst.is_dir():
        return 0
    removed = 0
    # 逆序（子路径在前）保证先删文件、再清空目录
    for p in sorted(dst.rglob("*"), reverse=True):
        if p.is_file():
            if p.relative_to(dst) not in wanted:
                p.unlink()
                removed += 1
        elif p.is_dir() and not any(p.iterdir()):
            p.rmdir()
    return removed


def sync_shared(skills_root: Path) -> int:
    """把跨原子 skill 共享的文件从 canonical 复制到各 consumer。

    返回实际复制的文件数。仅在 consumer 缺失或与 canonical 不一致时才写盘，
    已一致的跳过（幂等）。designate 的 canonical 在 SHARED_FILES 里写死，
    改了 consumer 副本会被 canonical 覆盖——这是「单一真相源」的刻意行为。
    """
    copied = 0
    for rel, canonical, consumers in SHARED_FILES:
        src = skills_root / canonical / rel
        if not src.is_file():
            print(f"  [!] 共享文件权威源缺失：{src}（跳过）")
            continue
        data = src.read_bytes()
        for cons in consumers:
            dst = skills_root / cons / rel
            if dst.is_file() and dst.read_bytes() == data:
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(data)
            copied += 1
            print(f"  [→] 同步共享文件 {rel}: {canonical} → {cons}")
    return copied


def check_shared(skills_root: Path) -> int:
    """检查跨原子 skill 共享文件副本是否一致。返回漂移条数（0 = 全一致）。"""
    diffs = 0
    for rel, canonical, consumers in SHARED_FILES:
        src = skills_root / canonical / rel
        if not src.is_file():
            print(f"  [!] 共享文件权威源缺失：{src}")
            diffs += 1
            continue
        canon = src.read_bytes()
        for cons in consumers:
            dst = skills_root / cons / rel
            if not dst.is_file():
                print(f"  [!] 共享文件副本缺失：{dst}")
                diffs += 1
            elif dst.read_bytes() != canon:
                print(f"  [**已漂移**] {rel}: {canonical} 与 {cons} 副本不一致")
                diffs += 1
    return diffs


def do_sync(dest_root: Path, skills_root: Path, with_fonts: bool,
            force: bool = False) -> int:
    assert_safe_dest(dest_root)
    print(f"[*] 源：{skills_root}")
    print(f"[*] 目标：{dest_root}     字体：{'镜像' if with_fonts else '跳过（默认）'}")
    managed = (dest_root / "MANIFEST.json").is_file()
    total = 0
    for name, role in MIRRORED:
        src = skills_root / name
        dst = dest_root / name
        if not src.is_dir():
            print(f"  [!] 缺源 {name}（{role}）——跳过")
            continue

        # 先算出目标文件集（含 SKILL.md → GUIDE.md 改名），再据此增删
        files = [(rel, target_rel(rel)) for rel in iter_files(src, with_fonts)]
        wanted = {tgt for _, tgt in files}

        if dst.exists():
            if not managed and not force and any(dst.iterdir()):
                raise SystemExit(
                    f"[X] {dst} 已存在且非空，但它不是本脚本生成的"
                    f"（{dest_root}/MANIFEST.json 不存在）。\n"
                    f"    为免误删已停止。确认可覆盖请加 --force，或换 --dest。")
            removed = prune_extra(dst, wanted)
        else:
            dst.mkdir(parents=True)
            removed = 0

        n = 0
        for rel, tgt in files:
            out = dst / tgt
            out.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src / rel, out)
            n += 1
        total += n
        ver = read_frontmatter_version(src)
        extra = f"  清理 {removed} 个多余文件" if removed else ""
        print(f"  [+] {name:28s} v{ver:8s} {n:4d} 个文件  ({role}){extra}")
    return total


def do_check(dest_root: Path, skills_root: Path, with_fonts: bool) -> int:
    """比对 vendor/ 与源盘。返回差异条数（0 = 完全一致）。"""
    mpath = dest_root / "MANIFEST.json"
    if not mpath.is_file():
        print("[!] 没有 vendor/MANIFEST.json —— 先跑一次不带 --check 的同步")
        return 1
    old = json.loads(mpath.read_text(encoding="utf-8"))
    new = build_manifest(dest_root, skills_root, with_fonts)
    if old.get("with_fonts") != with_fonts:
        print(f"[!] 字体模式不同：manifest={old.get('with_fonts')} 本次={with_fonts}")
    diffs = 0
    for name, role in MIRRORED:
        o = old.get("mirrored", {}).get(name, {})
        n = new["mirrored"].get(name, {})
        if n.get("missing"):
            print(f"  [!] {name}: 源目录不存在")
            diffs += 1
            continue
        of, nf = o.get("files", {}), n.get("files", {})
        added = sorted(set(nf) - set(of))
        removed = sorted(set(of) - set(nf))
        changed = sorted(k for k in set(of) & set(nf) if of[k] != nf[k])
        ov, nv = o.get("source_version", "?"), n.get("source_version", "?")
        tag = "一致" if not (added or removed or changed) else "**已漂移**"
        print(f"  [{tag}] {name:28s} v{ov} -> v{nv}  "
              f"新增{len(added)} 变更{len(changed)} 删除{len(removed)}")
        for k in (added[:5] + changed[:5] + removed[:5]):
            print(f"        · {k}")
        if len(added) + len(changed) + len(removed) > 15:
            print("        · …（更多省略）")
        diffs += len(added) + len(changed) + len(removed)
    if diffs:
        print(f"\n[!] vendor 副本与原子 skill 有 {diffs} 处差异 —— "
              f"跑 `python3 sync_vendor.py` 重新同步")
    else:
        print("\n[✓] vendor 副本与已装原子 skill 完全一致")
    return diffs


def main() -> int:
    ap = argparse.ArgumentParser(
        description="把 gua 原子 skill 镜像进 gua-docx-pipeline/vendor/")
    here = Path(__file__).resolve().parent.parent          # gua-docx-pipeline/
    ap.add_argument("--skills-root", type=Path,
                    default=Path.home() / ".workbuddy" / "skills",
                    help="原子 skill 所在根目录（默认 ~/.workbuddy/skills）")
    ap.add_argument("--dest", type=Path, default=here / "vendor",
                    help="镜像目标目录（默认 <skill>/vendor）")
    ap.add_argument("--with-fonts", action="store_true",
                    help="连 assets/fonts 一起镜像（体积 +112 MB，真·零依赖分发用）")
    ap.add_argument("--check", action="store_true",
                    help="只体检漂移、不写盘")
    ap.add_argument("--force", action="store_true",
                    help="允许覆盖非本脚本生成的 --dest 目录（谨慎）")
    args = ap.parse_args()

    skills_root = args.skills_root.expanduser().resolve()
    dest_root = args.dest.expanduser().resolve()

    if args.check:
        rc_v = do_check(dest_root, skills_root, args.with_fonts)
        rc_s = check_shared(skills_root)
        if rc_v == 0 and rc_s == 0:
            return 0
        print("\n[!] 存在漂移——跑 `python3 sync_vendor.py` 重新同步")
        return 1

    n_shared = sync_shared(skills_root)
    if n_shared:
        print(f"[*] 同步了 {n_shared} 个跨 skill 共享文件副本（canonical → consumers）")
    total = do_sync(dest_root, skills_root, args.with_fonts, args.force)
    if total == 0:
        print("[!] 什么都没有同步 —— 检查 --skills-root 是否正确")
        return 1
    manifest = build_manifest(dest_root, skills_root, args.with_fonts)
    dest_root.mkdir(parents=True, exist_ok=True)
    (dest_root / "MANIFEST.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8")
    print(f"\n[✓] 共镜像 {total} 个文件 → {dest_root}")
    print(f"    清单：{dest_root / 'MANIFEST.json'}")
    if not args.with_fonts:
        print("    提示：字体未镜像（依赖系统字体或工作区 fonts/）；"
              "需要全量自包含请加 --with-fonts")
    return 0


if __name__ == "__main__":
    sys.exit(main())
