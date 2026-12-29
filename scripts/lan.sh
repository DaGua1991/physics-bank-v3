#!/usr/bin/env bash
# 物理题库 v3 · 局域网/外网入口服务管理
# 用法: ./scripts/lan.sh {install|start|inline-start|stop|restart|status|url|password|uninstall}
#
# 该服务与主服务（8799）相互独立，绑 0.0.0.0:5178，带登录鉴权。
# 花生壳场景：在此服务上开启 publicMode，然后把花生壳映射到 127.0.0.1:5178。
set -u

LABEL="com.dagua.physics-bank-v3-lan"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG_DIR="$HOME/.physics-bank-v3/logs"
CONFIG="${LAN_CONFIG:-$HOME/.physics-bank-v3/lan.json}"
UID_NUM="$(id -u)"
NODE_BIN="$(command -v node || /usr/local/bin/node)"

die() { echo "错误：$*" >&2; exit 1; }
port_of() {
  "$NODE_BIN" -e 'const fs=require("fs");try{const c=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(c.port||5178))}catch{process.stdout.write("5178")}' "$CONFIG"
}
is_loaded() { launchctl print "gui/$UID_NUM/$LABEL" >/dev/null 2>&1; }
port_pid() { lsof -nP -iTCP:"$(port_of)" -sTCP:LISTEN -t 2>/dev/null | head -1 || true; }
health() {
  "$NODE_BIN" -e '
    const http=require("node:http");const port=process.argv[1];
    const r=http.get({host:"127.0.0.1",port,path:"/healthz",timeout:2000},x=>{x.resume();process.exit(x.statusCode<400?0:1)});
    r.on("error",()=>process.exit(1));r.setTimeout(2000,()=>{r.destroy();process.exit(1)});
  ' "$(port_of)" >/dev/null 2>&1
}
wait_health() {
  local i=0
  while [ "$i" -lt 30 ]; do health && return 0; i=$((i+1)); sleep 0.2; done
  return 1
}
write_plist() {
  [ -f "$CONFIG" ] || die "缺少登录配置 $CONFIG，先运行：node scripts/lan-init.mjs --user DaGua --password '<密码>'"
  mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"
  # P2-08 修复：PATH 从当前环境注入，不再写死 macOS 目录串；用 Python 做 XML 转义。
  local SAFE_PATH; SAFE_PATH="$(python3 -c 'import sys,xml.sax.saxutils as x; print(x.escape(sys.argv[1]))' "$PATH")"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>$NODE_BIN</string>
    <string>$ROOT/runtime/lan-server.cjs</string>
  </array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>EnvironmentVariables</key><dict>
    <key>NODE_OPTIONS</key><string></string>
    <key>HOME</key><string>$HOME</string>
    <key>PATH</key><string>$SAFE_PATH</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG_DIR/lan.out.log</string>
  <key>StandardErrorPath</key><string>$LOG_DIR/lan.err.log</string>
</dict></plist>
PLIST
  plutil -lint "$PLIST" >/dev/null || die "plist 生成失败"
}
load_service() {
  if ! launchctl bootstrap "gui/$UID_NUM" "$PLIST" 2>/dev/null; then
    launchctl load -w "$PLIST" 2>/dev/null || return 1
  fi
}
cmd_install() {
  write_plist
  is_loaded && launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
  # P1 修复：端口若被 inline-start 旧进程占用，launchd 新进程会反复 EADDRINUSE，
  # 而 health 命中旧进程会返回 200，形成"自启已生效"的假阳性。先明确拦截。
  local old_pid; old_pid="$(port_pid)"
  if [ -n "$old_pid" ]; then
    echo "端口 $(port_of) 已被旧进程 (PID $old_pid) 占用，请先执行：$0 stop" >&2
    return 1
  fi
  load_service || { echo "launchctl 加载失败（IDE 沙箱常见）；plist 已安装，下次登录自动生效。" >&2; return 0; }
  wait_health && status_service || echo "已加载但健康检查未通过，请查看 $LOG_DIR/lan.err.log" >&2
}
cmd_start() {
  [ -f "$PLIST" ] || die "还没安装，先执行：$0 install"
  if is_loaded; then launchctl kickstart -k "gui/$UID_NUM/$LABEL"; else load_service || die "加载失败"; fi
  wait_health && status_service || { echo "启动失败，请查看 $LOG_DIR/lan.err.log" >&2; return 1; }
}
cmd_inline_start() {
  # ⚠️ 已在 IDE 沙箱实测：Python start_new_session 虽能常驻，但脱离会话后 fs broker
  #    失效，读静态页会报「execution attempt 不存在或已关闭」。因此沙箱内**不要**用
  #    本子命令，应由 IDE 的后台托管任务直接跑：
  #      LAN_CONFIG=~/.physics-bank-v3/lan.json node runtime/lan-server.cjs
  #    本子命令仅保留给用户真实终端（无 broker 问题）作应急落点。PID 真源仍是端口反查。
  if [ -n "$(port_pid)" ]; then echo "端口 $(port_of) 已有服务：$(port_pid)"; return 0; fi
  mkdir -p "$LOG_DIR"
  local new_pid
  new_pid="$(python3 - "$ROOT" "$NODE_BIN" "$CONFIG" "$LOG_DIR/lan.out.log" "$LOG_DIR/lan.pid" <<'PYEOF'
import subprocess, os, sys
root, node_bin, config, log_file, pid_file = sys.argv[1:6]
log = open(log_file, "a")
env = os.environ.copy()
env["NODE_OPTIONS"] = ""
env["LAN_CONFIG"] = config
p = subprocess.Popen([node_bin, os.path.join(root, "runtime", "lan-server.cjs")],
                     stdout=log, stderr=log, env=env, cwd=root, start_new_session=True)
open(pid_file, "w").write(str(p.pid))
print(p.pid)
PYEOF
)"
  case "$new_pid" in ''|*[!0-9]*) echo "启动失败" >&2; return 1 ;; esac
  wait_health && echo "外网入口已就绪 (PID $new_pid)：http://127.0.0.1:$(port_of)/" || { echo "启动后健康检查失败，查看 $LOG_DIR/lan.out.log" >&2; return 1; }
}
cmd_stop() {
  if is_loaded; then
    launchctl bootout "gui/$UID_NUM/$LABEL"
    echo "已停止 launchd 自启项"
  fi
  local pid; pid="$(port_pid)"
  if [ -n "$pid" ]; then
    kill -TERM "$pid" 2>/dev/null && echo "已停止进程 $pid"
    local i=0
    while [ "$i" -lt 40 ] && kill -0 "$pid" 2>/dev/null; do
      i=$((i+1)); sleep 0.25
    done
    if kill -0 "$pid" 2>/dev/null; then
      echo "优雅退出超时，强制停止 (PID $pid)..." >&2
      kill -KILL "$pid" 2>/dev/null || true
    fi
  fi
  # inline-start 写下的 PID 文件在停服后必须清理，避免残留陈旧状态。
  rm -f "$LOG_DIR/lan.pid"
  [ -z "$pid" ] && [ ! -f "$PLIST" ] && echo "服务本来就没在运行"
}
cmd_restart() {
  if is_loaded; then launchctl kickstart -k "gui/$UID_NUM/$LABEL"; wait_health && status_service; else cmd_start; fi
}
status_service() {
  echo "物理题库 v3 · 局域网/外网入口"
  echo "  自启项:   $(is_loaded && echo 已加载 || echo 未加载)"
  echo "  端口:     $(port_of)"
  echo "  服务:     $([ -n "$(port_pid)" ] && echo "运行中 (PID $(port_pid))" || echo 未运行)"
  echo "  健康:     $(health && echo 正常 || echo 不可达)"
  echo "  配置:     $CONFIG"
  "$NODE_BIN" "$HERE/lan-init.mjs" --status 2>/dev/null | sed 's/^/  /'
}
cmd_url() {
  "$NODE_BIN" - <<NODE
const os=require('os');const port=$(port_of);
const host=os.hostname().replace(/\.local\$/i,'');
console.log('本机      http://127.0.0.1:'+port+'/');
console.log('主机名    http://'+host+'.local:'+port+'/');
for(const [name,list] of Object.entries(os.networkInterfaces())) for(const e of list||[])
  if(e.family==='IPv4'&&!e.internal&&!e.address.startsWith('169.254.')) console.log('局域网    http://'+e.address+':'+port+'/  ('+name+')');
NODE
}
cmd_uninstall() {
  is_loaded && launchctl bootout "gui/$UID_NUM/$LABEL" 2>/dev/null || true
  # 卸载时也要停掉 inline-start 遗留的进程，否则端口仍被占用。
  local pid; pid="$(port_pid)"
  if [ -n "$pid" ]; then
    kill -TERM "$pid" 2>/dev/null || true
    local i=0
    while [ "$i" -lt 40 ] && kill -0 "$pid" 2>/dev/null; do
      i=$((i+1)); sleep 0.25
    done
    if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid" 2>/dev/null || true; fi
  fi
  rm -f "$LOG_DIR/lan.pid"
  rm -f "$PLIST"
  echo "已卸载自启项；配置文件 $CONFIG 保留。"
}

case "${1:-status}" in
  install) cmd_install ;;
  start) cmd_start ;;
  inline-start) cmd_inline_start ;;
  stop) cmd_stop ;;
  restart) cmd_restart ;;
  status) status_service ;;
  url) cmd_url ;;
  password) shift; "$NODE_BIN" "$HERE/lan-init.mjs" --password "$@" ;;
  uninstall) cmd_uninstall ;;
  *) echo "用法: $0 {install|start|inline-start|stop|restart|status|url|password|uninstall}" >&2; exit 2 ;;
esac
