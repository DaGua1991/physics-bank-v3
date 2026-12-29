#!/bin/sh
# 公共 Python 依赖安装 / 校验（项目内唯一落点：deps/python/site-packages）。
#
# 用法：
#   scripts/deps-python.sh          幂等安装（已就绪则直接退出 0）
#   scripts/deps-python.sh --check  只校验，不安装
#
# 环境变量：
#   PHYSICS_DEPS_PYTHON  指定基础解释器（默认依次 /opt/homebrew/bin/python3.13、
#                        /opt/homebrew/bin/python3、/usr/local/bin/python3、python3）
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
DEPS="$ROOT/deps/python"
REQ="$DEPS/requirements.txt"
SITE="$DEPS/site-packages"
WRAPPER="$DEPS/bin/python3"
CHECK=0
[ "${1:-}" = "--check" ] && CHECK=1

find_base() {
  for c in "${PHYSICS_DEPS_PYTHON:-}" /opt/homebrew/bin/python3.13 /opt/homebrew/bin/python3 /usr/local/bin/python3 python3; do
    [ -n "$c" ] || continue
    if command -v "$c" >/dev/null 2>&1; then
      command -v "$c"
      return 0
    fi
  done
  return 1
}

ready() {
  [ -x "$WRAPPER" ] || return 1
  "$WRAPPER" -c "import numpy, scipy, PIL, pymupdf, zxingcpp" >/dev/null 2>&1
}

if ready; then
  echo "deps/python ready: $WRAPPER"
  exit 0
fi
if [ "$CHECK" = "1" ]; then
  echo "deps/python not ready (run scripts/deps-python.sh)" >&2
  exit 1
fi

BASE=$(find_base) || { echo "找不到可用的 Python 3 解释器" >&2; exit 1; }
echo "base python: $BASE ($("$BASE" -V 2>&1))"
mkdir -p "$SITE" "$DEPS/bin"
"$BASE" -m pip install --quiet --disable-pip-version-check --no-compile --target "$SITE" -r "$REQ"

# 生成固定转交包装器：注入 PYTHONPATH 后 exec 基础解释器，调用方无需各自处理环境变量。
cat > "$WRAPPER" <<EOF
#!/bin/sh
# 由 scripts/deps-python.sh 生成；基础解释器：$BASE
DIR=\$(CDPATH= cd -- "\$(dirname -- "\$0")/.." && pwd)
export PYTHONPATH="\$DIR/site-packages\${PYTHONPATH:+:\$PYTHONPATH}"
exec "$BASE" "\$@"
EOF
chmod +x "$WRAPPER"

if ! ready; then
  echo "安装后仍无法导入 numpy/scipy/PIL/pymupdf/zxingcpp" >&2
  exit 1
fi
echo "deps/python ready: $WRAPPER"
