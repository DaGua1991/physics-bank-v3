#!/usr/bin/env bash
# 物理题库 v3 · macOS 开机自启管理（launchd LaunchAgent）
# 用法: ./scripts/autostart.sh {install|status|restart|uninstall}
#
# install   安装 plist 到 ~/Library/LaunchAgents 并立即加载（登录时自动启动 + 崩溃自愈）
# status    查看自启项与服务状态
# restart   重启由 launchd 托管的服务
# uninstall 卸载自启项并停止服务
#
# 注意：plist 由本脚本按当前项目路径与 HOME 动态生成，换机器/换目录后重新 install 即可。

set -u

LABEL="com.dagua.physics-bank-v3"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
SRC="$HERE/$LABEL.plist"
DST="$HOME/Library/LaunchAgents/$LABEL.plist"
UID_NUM="$(id -u)"
PORT="${PB3_PORT:-8799}"
# CR-18（M6）：v4 生产配置存在时端口跟随配置（安装 plist 时由 render_plist 自动注入 PB_V4/PB_CONFIG）
if [ -z "${PB3_PORT:-}" ] && [ -f "$HOME/.physics-bank-v4/config.local.json" ] && command -v node >/dev/null 2>&1; then
  _v4_port="$(node -e 'try{const c=require(process.argv[1]);if(c.port)process.stdout.write(String(c.port))}catch(e){}' "$HOME/.physics-bank-v4/config.local.json" 2>/dev/null || true)"
  [ -n "$_v4_port" ] && PORT="$_v4_port"
fi
HEALTH="http://127.0.0.1:$PORT/healthz"

node_bin="$(command -v node || true)"
[ -z "$node_bin" ] && node_bin="/usr/local/bin/node"

port_pid() {
  lsof -nP -iTCP:$PORT -sTCP:LISTEN -t 2>/dev/null | head -1 || true
}

wait_health() {
  local i=0
  while [ "$i" -lt 40 ]; do
    "$node_bin" -e '
      const http=require("node:http");
      const r=http.get(process.argv[1],x=>{x.resume();process.exit(x.statusCode<400?0:1)});
      r.on("error",()=>process.exit(1)); r.setTimeout(1500,()=>{r.destroy();process.exit(1)});
    ' "$HEALTH" >/dev/null 2>&1 && return 0
    i=$((i+1)); sleep 0.25
  done
  return 1
}

fallback_to_manual() {
  # bootstrap 失败时把刚停掉的手动服务拉回来，绝不留空窗。
  echo "launchctl 加载失败（IDE 沙箱内常见）；plist 已安装，下次登录会自动生效。" >&2
  echo "若要在当前会话立即接管，请在「终端.app」执行：launchctl bootstrap gui/$UID_NUM $DST" >&2
  "$HERE/service.sh" start >/dev/null 2>&1 || true
  if ! wait_health; then
    echo "手动服务也未能恢复，请检查 ~/.physics-bank-v3/service.log" >&2
    return 1
  fi
  echo "已回退到手动服务：$HEALTH → 200（开机自启待下次登录生效）"
  return 0
}

render_plist() {
  [ -f "$SRC" ] || { echo "缺少 plist 模板: $SRC" >&2; return 1; }
  python3 - "$SRC" "$DST" "$ROOT" "$HOME" "$node_bin" "$PORT" <<'PYEOF'
import sys
src, dst, root, home, node_bin, port = sys.argv[1:7]
s = open(src, encoding="utf-8").read()
s = s.replace("@@HOME@@/", home.rstrip("/") + "/")
s = s.replace("@@ROOT@@", root)
# P2-07 修复：node 路径用 command -v 的实际结果，避免写死 /usr/local/bin/node
# （Apple Silicon 常见 /opt/homebrew/bin/node，旧模板会导致自启失败）
s = s.replace("@@NODE@@", node_bin)
# P1 修复：端口跟随 PB3_PORT，避免 health 查 $PORT 而 plist 恒启 8799
s = s.replace("@@PORT@@", port)
# CR-18（M6）：存在 v4 生产配置时，plist 注入 PB_V4 / PB_CONFIG，使 launchd 自启同样以 v4 启动
import os as _os
_v4cfg = _os.path.join(home, ".physics-bank-v4", "config.local.json")
if _os.path.isfile(_v4cfg):
    _anchor = "<key>EnvironmentVariables</key>\n    <dict>"
    if _anchor in s:
        s = s.replace(_anchor, _anchor + "\n        <key>PB_V4</key>\n        <string>1</string>\n        <key>PB_CONFIG</key>\n        <string>" + _v4cfg + "</string>", 1)
open(dst, "w", encoding="utf-8").write(s)
PYEOF
}

cmd_install() {
  mkdir -p "$HOME/Library/LaunchAgents"
  render_plist || return 1
  plutil -lint "$DST" || return 1
  echo "已安装: $DST"

  # 先卸载旧实例，避免 KeepAlive 把手动停掉的进程又拉起来
  launchctl bootout "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || true
  if [ -n "$(port_pid)" ]; then
    echo "端口 $PORT 已有服务，先停止手动实例..."
    "$HERE/service.sh" stop >/dev/null 2>&1 || true
  fi

  if ! launchctl bootstrap "gui/$UID_NUM" "$DST"; then
    fallback_to_manual || return 1
    return 0
  fi
  if wait_health; then
    local pid; pid="$(port_pid)"
    echo "开机自启已生效 (PID ${pid:-?})：$HEALTH → 200"
    echo "下次登录 macOS 会自动启动；服务异常退出会自动拉起。"
  else
    echo "已加载但健康检查未通过，请查看 ~/.physics-bank-v3/launchd.err.log" >&2
    return 1
  fi
}

cmd_status() {
  echo "物理题库 v3 · 开机自启"
  if launchctl print "gui/$UID_NUM/$LABEL" >/dev/null 2>&1; then
    echo "  自启项: 已加载"
    launchctl print "gui/$UID_NUM/$LABEL" 2>/dev/null | grep -E 'state =|pid =' | head -4
  else
    echo "  自启项: 未加载（plist 存在与否见下）"
  fi
  [ -f "$DST" ] && echo "  plist:   $DST" || echo "  plist:   未安装"
  if [ -f "$DST" ] && grep -q PHYSICS_BANK_ROOT "$DST"; then
    echo "  ⚠️ plist 含旧版硬编码题库根，请执行 install 刷新"
  fi
  echo "  服务:    $([ -n "$(port_pid)" ] && echo "运行中 (PID $(port_pid))" || echo '未运行')"
  echo "  健康:    $(wait_health && echo 正常 || echo 不可达)"
}

cmd_restart() {
  launchctl bootout "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || true
  [ -n "$(port_pid)" ] && "$HERE/service.sh" stop >/dev/null 2>&1 || true
  [ -f "$DST" ] || render_plist || return 1
  if ! launchctl bootstrap "gui/$UID_NUM" "$DST"; then
    fallback_to_manual || return 1
    return 0
  fi
  wait_health && echo "服务已重启：$HEALTH → 200" || { echo "重启后健康检查失败" >&2; return 1; }
}

cmd_uninstall() {
  launchctl bootout "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || true
  rm -f "$DST"
  echo "已卸载自启项: $DST"
  echo "服务已停止；如需临时使用，可执行 ./scripts/service.sh start"
}

case "${1:-install}" in
  install)   cmd_install ;;
  status)    cmd_status ;;
  restart)   cmd_restart ;;
  uninstall) cmd_uninstall ;;
  *)
    echo "用法: $0 {install|status|restart|uninstall}" >&2
    exit 2
    ;;
esac
