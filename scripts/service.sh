#!/usr/bin/env bash
# 物理题库 v3 · 本地网站服务管理脚本
# 用法: ./scripts/service.sh {start|stop|restart|status|logs|url|health}
#
# 设计要点:
#   - 不依赖 Electron，纯 Node HTTP 宿主（runtime/server.cjs）
#   - runtime/ 是 v2 standalone 的逐字副本；本脚本只读它，不改它
#   - 状态目录独立：~/.physics-bank-v3（v2 用 ~/.physics-bank-v2，互不干扰）
#   - 题库根由网页设置（<状态目录>/settings.json）决定；PHYSICS_BANK_ROOT 可临时覆盖

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# CR-18（M6）：存在 v4 生产配置（~/.physics-bank-v4/config.local.json）时，自动以 v4 模式启动，
# 并让端口/状态目录跟随该配置；回滚切回 pre-v4 tag 的旧脚本无此段，自动回到 v3。
_v4_conf="${PB4_CONFIG_FILE:-$HOME/.physics-bank-v4/config.local.json}"
if [ -f "$_v4_conf" ] && [ -d "$ROOT/runtime/v4" ]; then
  export PB_V4=1
  export PB_CONFIG="${PB_CONFIG:-$_v4_conf}"
  if command -v node >/dev/null 2>&1; then
    _v4_port="$(node -e 'try{const c=require(process.argv[1]);if(c.port)process.stdout.write(String(c.port))}catch(e){}' "$_v4_conf" 2>/dev/null || true)"
    if [ -z "${PB3_PORT:-}" ] && [ -n "$_v4_port" ]; then export PB3_PORT="$_v4_port"; fi
    _v4_state="$(node -e 'try{const c=require(process.argv[1]);if(c.stateDir)process.stdout.write(String(c.stateDir))}catch(e){}' "$_v4_conf" 2>/dev/null || true)"
    if [ -z "${PB3_STATE_DIR:-}" ] && [ -n "$_v4_state" ]; then export PB3_STATE_DIR="$_v4_state"; fi
  fi
fi
RUNTIME="$ROOT/runtime/server.cjs"
STATE_DIR="${PB3_STATE_DIR:-$HOME/.physics-bank-v3}"
PID_FILE="$STATE_DIR/service.pid"
LOG_FILE="$STATE_DIR/service.log"
PORT="${PB3_PORT:-8799}"
HOST="${PB3_HOST:-127.0.0.1}"
URL="http://$HOST:$PORT/physics-bank-v2/"
HEALTH_URL="http://$HOST:$PORT/healthz"

mkdir -p "$STATE_DIR"

node_bin="$(command -v node || true)"
if [ -z "$node_bin" ]; then
  echo "找不到 node，请先安装 Node.js 18+" >&2
  exit 1
fi
if [ ! -f "$RUNTIME" ]; then
  echo "找不到运行底座: $RUNTIME" >&2
  exit 1
fi

running_pid() {
  # PID 真源：端口 LISTEN 的进程优先；PID 文件只作辅助。
  # ⚠️ 沙箱下 `ps -p` 会报 operation not permitted，不能用来判存活，
  #    否则会把活着的进程误判为死 → start 重复起、stop 找不到进程。
  #    改用 `kill -0`（信号探测）+ 端口占用双判定。
  local pid=""
  local port_pid; port_pid="$(lsof -nP -iTCP:$PORT -sTCP:LISTEN -t 2>/dev/null | head -1 || true)"
  case "$port_pid" in ''|*[!0-9]*) port_pid="" ;; esac
  if [ -f "$PID_FILE" ]; then
    pid="$(cat "$PID_FILE" 2>/dev/null || true)"
    case "$pid" in ''|*[!0-9]*) pid="" ;; esac
    if [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; then
      pid=""
    fi
  fi
  # 端口有监听者时以它为准（即便 PID 文件失效也能自愈）
  if [ -n "$port_pid" ]; then
    pid="$port_pid"
  fi
  case "$pid" in ''|*[!0-9]*) return 1 ;; esac
  # 无条件同步 PID 文件：launchd 托管下 stop 会删除它，旧逻辑带 -f 前置条件
  # 导致文件一旦缺失就永远不写回，依赖 PID 文件的外部工具拿不到真源。
  if [ "$(cat "$PID_FILE" 2>/dev/null || true)" != "$pid" ]; then
    printf '%s\n' "$pid" > "$PID_FILE" 2>/dev/null || true
  fi
  echo "$pid"
}

launchd_loaded() {
  # launchd 已加载本服务时，KeepAlive 会立即拉起被 kill 的进程。
  # 仅用于提示，不改变既有启停行为。
  local uid_num; uid_num="$(id -u 2>/dev/null || echo 501)"
  launchctl print "gui/$uid_num/com.dagua.physics-bank-v3" >/dev/null 2>&1
}

http_ok() {
  "$node_bin" -e '
    const http = require("node:http");
    const u = new URL(process.argv[1]);
    const req = http.get(u, (res) => { res.resume(); process.exit(res.statusCode >= 200 && res.statusCode < 400 ? 0 : 1); });
    req.setTimeout(2000, () => { req.destroy(); process.exit(1); });
    req.on("error", () => process.exit(1));
  ' "$1" >/dev/null 2>&1
}

wait_http() {
  local i=0
  while [ "$i" -lt 40 ]; do
    http_ok "$HEALTH_URL" && return 0
    i=$((i+1))
    sleep 0.25
  done
  return 1
}

cmd_start() {
  local pid; pid="$(running_pid || true)"
  if [ -n "$pid" ]; then
    echo "服务已在运行 (PID $pid): $URL"
    return 0
  fi
  if http_ok "$HEALTH_URL"; then
    echo "端口 $PORT 已有服务响应，但未找到本脚本的 PID 记录。"
    echo "若确认是本服务残留，请执行: $0 stop ; 否则检查端口占用。"
    return 1
  fi
  echo "启动物理题库 v3 本地服务..."
  echo "  题库根: 由网页设置决定（首启向导 / 设置页）${PHYSICS_BANK_ROOT:+；当前环境变量覆盖: $PHYSICS_BANK_ROOT}"
  echo "  地址:   $URL"

  # ⚠️ 不能用 nohup &：本沙箱在工具调用结束时会回收整个进程组，服务随之死掉。
  #    改用 Python start_new_session=True 让服务脱离会话，跨工具调用常驻。
  # 关键隔离：DSH_HOME 指向 v3 自己的状态目录，绝不写 v2 的 ~/.dsh/physics-bank-v2
  local new_pid; new_pid="$(python3 - "$ROOT" "$node_bin" "$RUNTIME" "$PORT" "$LOG_FILE" "$PID_FILE" "$STATE_DIR" <<'PYEOF'
import subprocess, os, sys
root, node_bin, runtime, port, log_file, pid_file, state_dir = sys.argv[1:8]
log = open(log_file, "a")
env = os.environ.copy()
env["DSH_HOME"] = os.path.join(state_dir, "dsh")
env["PB3_STATE_DIR"] = state_dir
# 与 plist / systemd / lan.sh / Windows 入口一致：挡掉 IDE 注入的 node shim。
env["NODE_OPTIONS"] = ""
# 刻意不注入 PHYSICS_BANK_ROOT：题库根由 runtime/config-store.cjs 从 settings.json 读取，
# 避免开机自启把用户在网页里设置的路径覆盖回默认目录。
p = subprocess.Popen(
    [node_bin, runtime, f"--port={port}"],
    stdout=log, stderr=log, env=env,
    cwd=root, start_new_session=True,
)
with open(pid_file, "w") as f:
    f.write(str(p.pid))
print(p.pid)
PYEOF
)"
  case "$new_pid" in ''|*[!0-9]*) echo "启动失败：无法派生进程" >&2; return 1 ;; esac

  if wait_http; then
    # 用端口反查覆盖，确保 PID 文件记录的是真正监听的进程
    local real_pid; real_pid="$(lsof -nP -iTCP:$PORT -sTCP:LISTEN -t 2>/dev/null | head -1 || true)"
    case "$real_pid" in ''|*[!0-9]*) real_pid="$new_pid" ;; esac
    echo "$real_pid" > "$PID_FILE"
    echo "服务已就绪 (PID $real_pid): $URL"
    return 0
  fi
  echo "启动超时，最近日志：" >&2
  tail -n 30 "$LOG_FILE" >&2
  return 1
}

cmd_stop() {
  local pid; pid="$(running_pid || true)"
  if [ -z "$pid" ]; then
    echo "服务未运行。"
    rm -f "$PID_FILE"
    return 0
  fi
  echo "停止服务 (PID $pid)..."
  if launchd_loaded; then
    echo "  提示：该服务由 launchd 托管，KeepAlive 可能立即拉起新进程；" >&2
    echo "        如需彻底停止请执行: ./scripts/autostart.sh uninstall" >&2
  fi
  kill -TERM "$pid" 2>/dev/null || true
  local i=0
  while [ "$i" -lt 40 ]; do
    if ! kill -0 "$pid" 2>/dev/null; then
      rm -f "$PID_FILE"
      echo "服务已停止。"
      return 0
    fi
    i=$((i+1)); sleep 0.25
  done
  echo "优雅退出超时，强制停止 (PID $pid)..." >&2
  kill -KILL "$pid" 2>/dev/null || true
  rm -f "$PID_FILE"
  echo "服务已强制停止。"
}

cmd_status() {
  local pid; pid="$(running_pid || true)"
  echo "物理题库 v3 · 本地网站服务"
  echo "  状态:   $([ -n "$pid" ] && echo "运行中 (PID $pid)" || echo "未运行")"
  echo "  健康:   $(http_ok "$HEALTH_URL" && echo "正常" || echo "不可达")"
  echo "  地址:   $URL"
  echo "  题库根: 由网页设置决定（首启向导 / 设置页）${PHYSICS_BANK_ROOT:+；当前环境变量覆盖: $PHYSICS_BANK_ROOT}"
  echo "  状态目录: $STATE_DIR"
  echo "  日志:   $LOG_FILE"
  if [ -n "$pid" ]; then
    "$node_bin" -e '
      const http=require("node:http");
      http.get(process.argv[1],r=>{let b="";r.on("data",c=>b+=c);r.on("end",()=>console.log("  路由:   "+b))}).on("error",()=>{});
    ' "$HEALTH_URL" 2>/dev/null || true
  fi
}

cmd_logs() {
  local n="${1:-50}"
  if [ ! -f "$LOG_FILE" ]; then
    echo "尚无日志文件: $LOG_FILE"
    return 0
  fi
  tail -n "$n" "$LOG_FILE"
}

cmd_health() {
  "$node_bin" -e '
    const http = require("node:http");
    http.get(process.argv[1], (res) => {
      let body = "";
      res.on("data", (c) => body += c);
      res.on("end", () => { console.log(body.trim()); process.exit(0); });
    }).on("error", (e) => { console.error("健康检查失败: " + e.message); process.exit(1); });
  ' "$HEALTH_URL"
}

case "${1:-status}" in
  start)   cmd_start ;;
  stop)    cmd_stop ;;
  restart) cmd_stop; cmd_start ;;
  status)  cmd_status ;;
  logs)    shift; cmd_logs "${1:-50}" ;;
  url)     echo "$URL" ;;
  health)  cmd_health ;;
  *)
    echo "用法: $0 {start|stop|restart|status|logs [行数]|url|health}" >&2
    exit 2
    ;;
esac
