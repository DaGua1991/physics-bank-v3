#!/usr/bin/env bash
# 物理题库 v4 · 沙箱管理脚本（M0）
# 用法: ./scripts/v4-sandbox.sh {init|start|stop|restart|status|health|logs|reset|url}
#
# 设计要点：
#   - 沙箱 = 独立端口(默认 18799) + 只读克隆的 DataRoot 副本 + 独立状态目录；生产 8799 全程不碰
#   - 沙箱端口只允许 10000–19999（生产端口不在该区间，防止误用生产端口）
#   - 数据副本用 APFS 克隆（cp -cR，瞬时且不占双份空间），非 APFS 卷回退 cp -a
#   - 生产题库根从 v3 的 settings.json 读取，脚本内不写死任何用户目录

set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SBX="${PB4_SANDBOX_DIR:-$HOME/WorkBuddy/pb-v4-sandbox}"
PROD_STATE="${PB3_STATE_DIR:-$HOME/.physics-bank-v3}"
SBX_PORT="${PB4_SANDBOX_PORT:-18799}"
SBX_HOST="127.0.0.1"
PID_FILE="$SBX/sandbox.pid"
LOG_FILE="$SBX/logs/service.log"
CONFIG_FILE="$SBX/config.local.json"
DATA_DIR="$SBX/data"
STATE_DIR_SBX="$SBX/state"

mkdir -p "$SBX" "$SBX/logs" 2>/dev/null || true

die() { echo "错误：$*" >&2; exit 1; }

node_bin="$(command -v node || true)"
[ -n "$node_bin" ] || die "找不到 node（需要 Node.js 18+）"

check_port_range() {
  case "$SBX_PORT" in ''|*[!0-9]*) die "PB4_SANDBOX_PORT 必须是数字：$SBX_PORT" ;; esac
  if [ "$SBX_PORT" -lt 10000 ] || [ "$SBX_PORT" -gt 19999 ]; then
    die "沙箱端口必须在 10000–19999（生产端口不在该区间，避免误用）：$SBX_PORT"
  fi
}

prod_root() {
  if [ -n "${PB4_PROD_DATA_ROOT:-}" ]; then printf '%s' "$PB4_PROD_DATA_ROOT"; return 0; fi
  "$node_bin" -e 'try{const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(s.bankRoot||""))}catch{}' "$PROD_STATE/settings.json" 2>/dev/null || true
}

port_pid() {
  case "$(uname -s 2>/dev/null)" in Darwin|Linux) ;; *) return 0 ;; esac
  command -v lsof >/dev/null 2>&1 || return 0
  lsof -nP -iTCP:"$SBX_PORT" -sTCP:LISTEN -t 2>/dev/null | head -1 || true
}

http_get() {
  "$node_bin" -e '
    const http=require("node:http");
    const req=http.get(process.argv[1],(res)=>{let b="";res.on("data",d=>b+=d);res.on("end",()=>{console.log(res.statusCode, b);process.exit(0)})});
    req.setTimeout(2500,()=>{req.destroy();console.log("timeout");process.exit(1)});
    req.on("error",(e)=>{console.log("error",e.message);process.exit(1)});
  ' "$1"
}

cmd_init() {
  local refresh="${1:-}"
  check_port_range
  local prod; prod="$(prod_root)"
  [ -n "$prod" ] || die "读不到生产题库根：请设置 PB4_PROD_DATA_ROOT 或在 $PROD_STATE/settings.json 里配置 bankRoot"
  [ -d "$prod" ] || die "生产题库根不存在：$prod"
  case "$SBX" in "$prod"|"$prod"/*) die "沙箱目录不能放在生产题库根内：$SBX" ;; esac
  case "$prod" in "$SBX"/*) die "生产题库根不能位于沙箱内：$prod" ;; esac

  mkdir -p "$SBX/logs" "$STATE_DIR_SBX"

  if [ -f "$CONFIG_FILE" ] && [ "$refresh" != "--refresh-data" ] && [ -d "$DATA_DIR" ] && [ "$(ls -A "$DATA_DIR" 2>/dev/null | head -1)" != "" ]; then
    echo "沙箱已初始化（如需用最新生产数据重灌副本：先停沙箱，再执行 $0 init --refresh-data）"
  else
    echo "克隆数据副本：$prod → $DATA_DIR"
    mkdir -p "$DATA_DIR"
    if ! cp -cR "$prod/." "$DATA_DIR/" 2>/dev/null; then
      rm -rf "$DATA_DIR"; mkdir -p "$DATA_DIR"
      cp -a "$prod/." "$DATA_DIR/" || die "复制数据副本失败"
    fi
  fi

  "$node_bin" -e '
    const fs=require("fs");
    const [file,dataRoot,stateDir,prod,port]=process.argv.slice(1);
    const cfg={dataRoot,stateDir,prodDataRoot:prod,devGuard:true,host:"127.0.0.1",port:Number(port),exportConcurrency:2,logLevel:"info"};
    fs.writeFileSync(file,JSON.stringify(cfg,null,2)+"\n",{mode:0o600});
  ' "$CONFIG_FILE" "$DATA_DIR" "$STATE_DIR_SBX" "$prod" "$SBX_PORT"

  echo "沙箱配置：${CONFIG_FILE}（dataRoot=$DATA_DIR stateDir=$STATE_DIR_SBX port=$SBX_PORT devGuard=on）"
}

cmd_start() {
  check_port_range
  [ -f "$CONFIG_FILE" ] || die "沙箱未初始化，先执行 $0 init"
  if [ -n "$(port_pid)" ]; then echo "沙箱端口 $SBX_PORT 已被占用（pid $(port_pid)），如需重启用 $0 restart"; return 0; fi
  local prod; prod="$(prod_root)"
  PB_CONFIG="$CONFIG_FILE" PB_V4=1 \
  PB_DATA_ROOT="$DATA_DIR" PB_STATE_DIR="$STATE_DIR_SBX" \
  PB3_STATE_DIR="$STATE_DIR_SBX" DSH_HOME="$STATE_DIR_SBX/dsh" PHYSICS_BANK_ROOT="$DATA_DIR" \
  PB_HOST="$SBX_HOST" PB_PORT="$SBX_PORT" PB_V4_DEV_GUARD=on PB_PROD_DATA_ROOT="$prod" \
  nohup "$node_bin" "$ROOT/runtime/server.cjs" --port="$SBX_PORT" >>"$LOG_FILE" 2>&1 &
  echo $! >"$PID_FILE"
  for _ in $(seq 1 25); do
    sleep 0.3
    if http_get "http://$SBX_HOST:$SBX_PORT/physics-bank-v4/health" 2>/dev/null | grep -q '^200'; then
      echo "沙箱已启动：http://$SBX_HOST:$SBX_PORT/physics-bank-v2/（pid $(cat "$PID_FILE" 2>/dev/null)）"
      return 0
    fi
  done
  echo "沙箱启动失败，最近日志："; tail -20 "$LOG_FILE" 2>/dev/null
  return 1
}

cmd_stop() {
  local pid="" 
  [ -f "$PID_FILE" ] && pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  case "$pid" in ''|*[!0-9]*) pid="" ;; esac
  local listen_pid; listen_pid="$(port_pid)"
  [ -n "$listen_pid" ] && pid="$listen_pid"
  if [ -z "$pid" ]; then echo "沙箱未在运行（端口 $SBX_PORT 空闲）"; rm -f "$PID_FILE"; return 0; fi
  kill "$pid" 2>/dev/null || true
  for _ in $(seq 1 20); do
    sleep 0.25
    if ! kill -0 "$pid" 2>/dev/null; then echo "沙箱已停止（pid ${pid}）"; rm -f "$PID_FILE"; return 0; fi
  done
  kill -9 "$pid" 2>/dev/null || true
  rm -f "$PID_FILE"; echo "沙箱已强制停止（pid ${pid}）"
}

cmd_status() {
  local listen_pid; listen_pid="$(port_pid)"
  if [ -n "$listen_pid" ]; then
    echo "运行中：端口 ${SBX_PORT}，pid $listen_pid"
    http_get "http://$SBX_HOST:$SBX_PORT/physics-bank-v4/health" || true
  else
    echo "未运行（端口 $SBX_PORT 空闲）"
  fi
}

cmd_reset() {
  [ "${1:-}" = "--yes" ] || die "reset 会删除沙箱副本（${SBX}）。确认请加 --yes"
  case "$SBX" in
    "$HOME"/WorkBuddy/pb-v4-sandbox*) : ;;
    *) die "重置只允许作用于 $HOME/WorkBuddy/pb-v4-sandbox（当前：${SBX}）" ;;
  esac
  cmd_stop >/dev/null 2>&1 || true
  rm -rf "$SBX"
  echo "沙箱目录已删除：$SBX"
}

case "${1:-help}" in
  init) cmd_init "${2:-}" ;;
  start) cmd_start ;;
  stop) cmd_stop ;;
  restart) cmd_stop; cmd_start ;;
  status) cmd_status ;;
  health) http_get "http://$SBX_HOST:$SBX_PORT/physics-bank-v4/health" ;;
  logs) tail -n 40 "$LOG_FILE" 2>/dev/null || echo "（无日志）" ;;
  reset) cmd_reset "${2:-}" ;;
  url) echo "http://$SBX_HOST:$SBX_PORT/physics-bank-v2/" ;;
  *) sed -n '2,10p' "$0" ;;
esac
