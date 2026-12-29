#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""转发层：真正实现在 skill `gua-scoring-key` 里。

本文件只保留原命令路径（`python3 judge/lib/freeze.py …`），方便旧文档与旧脚本
直接运行；逻辑一律在 skill 中维护，此处不含任何业务代码，避免两份实现分叉。

    python3 judge/lib/freeze.py <draft.json> --check
    python3 judge/lib/freeze.py <draft.json>
"""
import runpy
import sys
from pathlib import Path

NAME = "freeze.py"
TARGET = Path.home() / ".workbuddy" / "skills" / "gua-scoring-key" / "scripts" / NAME

if not TARGET.exists():
    sys.exit("✗ 找不到 skill 实现：%s\n  请先安装 gua-scoring-key，或改用 skill 内脚本。" % TARGET)

sys.argv[0] = str(TARGET)
runpy.run_path(str(TARGET), run_name="__main__")
