#!/usr/bin/env bash
# Linux 小主机：安装 systemd --user 开机自启（macOS 用 autostart.sh，Windows 用 start-windows.cmd）
# 用法: ./scripts/install-linux.sh [install|uninstall|status]
set -eu
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMPLATE="$ROOT/scripts/physics-bank-v3.service"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT="$UNIT_DIR/physics-bank-v3.service"
PORT="${PB3_PORT:-8799}"
NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || { echo "找不到 node，请先安装 Node.js 18+" >&2; exit 1; }
mkdir -p "$HOME/.physics-bank-v3"
case "${1:-install}" in
  install)
    mkdir -p "$UNIT_DIR"
    sed -e "s#@@ROOT@@#$ROOT#g" -e "s#@@HOME@@#$HOME#g" \
        -e "s#@@NODE@@#$NODE_BIN#g" -e "s#@@PORT@@#$PORT#g" "$TEMPLATE" > "$UNIT"
    systemctl --user daemon-reload
    systemctl --user enable --now physics-bank-v3.service
    echo "已安装并启动：$UNIT"
    echo "题库根目录请在网页首次启动向导中设置。"
    ;;
  uninstall)
    systemctl --user disable --now physics-bank-v3.service >/dev/null 2>&1 || true
    rm -f "$UNIT"
    systemctl --user daemon-reload
    echo "已卸载开机自启。"
    ;;
  status)
    systemctl --user status physics-bank-v3.service --no-pager || true
    ;;
  *) echo "用法: $0 [install|uninstall|status]" >&2; exit 2 ;;
esac
