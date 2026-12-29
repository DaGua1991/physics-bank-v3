#!/usr/bin/env bash
# 物理题库 v3 · 双击运行的服务管理菜单（macOS）
# Finder 双击本文件即可在「终端」中打开菜单；也可在终端执行 ./scripts/physics-bank-v3.command
#
# 设计要点：
#   - 只做菜单调度，启停逻辑全部复用 service.sh / lan.sh，不重复实现
#   - 路径按 BASH_SOURCE 定位，双击时工作目录不在项目根也能正常运行
#   - 顶部摘要用端口反查，只读、不改变任何状态

set -u

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVICE="$HERE/service.sh"
LAN="$HERE/lan.sh"

main_port="${PB3_PORT:-8799}"
lan_cfg="${LAN_CONFIG:-$HOME/.physics-bank-v3/lan.json}"

# 外网入口端口从 lan.json 读（与 lan.sh 同源），读不到回退 5178
lan_port="$(python3 - "$lan_cfg" <<'PYEOF' 2>/dev/null || echo 5178
import json, sys
try:
    print(json.load(open(sys.argv[1], encoding='utf-8')).get('port', 5178))
except Exception:
    print(5178)
PYEOF
)"

# 终端窗口标题，双击后一眼可辨
printf '\033]0;物理题库 v3 · 服务管理\007'

pause() {
  echo
  read -r -p "按回车返回菜单..." _reply || true
}

show_menu() {
  local main_pid lan_pid
  main_pid="$(lsof -nP -iTCP:$main_port -sTCP:LISTEN -t 2>/dev/null | head -1 || true)"
  lan_pid="$(lsof -nP -iTCP:$lan_port -sTCP:LISTEN -t 2>/dev/null | head -1 || true)"
  clear 2>/dev/null || true
  echo "========================================"
  echo "  物理题库 v3 · 服务管理"
  echo "========================================"
  echo
  echo "  主服务  : $([ -n "$main_pid" ] && echo "运行中 (PID $main_pid)" || echo "未运行")  ·  $main_port"
  echo "  外网入口: $([ -n "$lan_pid" ] && echo "运行中 (PID $lan_pid)" || echo "未运行")  ·  $lan_port"
  echo
  echo "  【主服务】"
  echo "    1) 启动      2) 停止      3) 重启"
  echo "    4) 状态      5) 健康检查  6) 访问地址"
  echo "    7) 最近日志"
  echo
  echo "  【外网入口 / 局域网】"
  echo "   11) 启动     12) 停止     13) 重启"
  echo "   14) 状态     15) 访问地址"
  echo
  echo "    0) 退出"
  echo
}

while true; do
  show_menu
  read -r -p "请输入编号：" choice || exit 0
  case "$choice" in
    1)  "$SERVICE" start ;;
    2)  "$SERVICE" stop ;;
    3)  "$SERVICE" restart ;;
    4)  "$SERVICE" status ;;
    5)  "$SERVICE" health ;;
    6)  "$SERVICE" url ;;
    7)  "$SERVICE" logs 50 ;;
    11) "$LAN" start ;;
    12) "$LAN" stop ;;
    13) "$LAN" restart ;;
    14) "$LAN" status ;;
    15) "$LAN" url ;;
    0)  echo "已退出。"; exit 0 ;;
    *)  echo "无效编号：$choice" ;;
  esac
  pause
done
