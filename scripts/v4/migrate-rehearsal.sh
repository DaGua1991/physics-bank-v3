#!/usr/bin/env bash
# 物理题库 v4 · 迁移演练（M6 · T7）
# 用法: ./scripts/v4/migrate-rehearsal.sh [--rounds 2] [--keep]
#
# 每轮（从同一份最新生产备份克隆出来的排练现场开始）：
#   ① 最新备份（v4-backup.sh create + verify；只读生产）
#   ② 现场 R=/tmp/v4-rehearsal-*：克隆 B/data → R/data；R/state 空目录；写 R/config.local.json（端口 18796）
#   ③ 起 v4 → 等 health(indexReady) → migrate-check 预检 → window-smoke 只读冒烟
#   ④ 一致性：R/data/bank 与备份逐文件一致（diff -rq）；papers.json 与备份一致（cmp）
#   ⑤ 回滚（计时）：停 v4 → 清 R 状态 → 起 v3（无 PB_V4，端口 18795）→ 读 items / papers 200 → 停 v3
#   ⑥ 下一轮从干净现场重来（= 再迁移）
# 产出: ~/pb4-backups/m6-rehearsal-<ts>.json
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ROUNDS=2
KEEP=0
while [ $# -gt 0 ]; do
  case "$1" in
    --rounds) ROUNDS="${2:-2}"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || { echo "找不到 node" >&2; exit 1; }
BACKUP_DIR="${PB4_BACKUP_DIR:-$HOME/pb4-backups}"
mkdir -p "$BACKUP_DIR"

log() { echo "[rehearsal] $*"; }
fail() { echo "[rehearsal] 失败：$*" >&2; exit 1; }

# ---------- ① 最新备份 ----------
log "创建最新生产备份（只读生产）…"
CREATE_OUT="$(cd "$ROOT" && ./scripts/v4-backup.sh create --label m6-rehearsal 2>&1)" || { printf '%s\n' "$CREATE_OUT" >&2; fail "备份创建失败"; }
B="$(printf '%s\n' "$CREATE_OUT" | sed -n 's/^完成：//p' | head -1)"
[ -n "$B" ] && [ -d "$B" ] || fail "未解析到备份目录"
log "备份：$B"
(cd "$ROOT" && ./scripts/v4-backup.sh verify "$B" >/dev/null 2>&1) || fail "备份 verify 未通过"
[ -d "$B/data/bank" ] || fail "备份缺 data/bank"

NQ="$(ls -1 "$B/data/bank" 2>/dev/null | grep -vc '^\.' || true)"
log "备份题数：$NQ"

R="$(mktemp -d /tmp/v4-rehearsal-XXXXXX)" || fail "mktemp 失败"
log "排练现场：$R"
cleanup() {
  if [ "$KEEP" = "1" ]; then log "现场保留：$R"; else rm -rf "$R"; fi
}
trap cleanup EXIT

REPORT="$BACKUP_DIR/m6-rehearsal-$(date +%Y%m%d-%H%M%S).json"
: > "$R/outcomes.txt"

mk_scene() {
  rm -rf "$R/data" "$R/state" "$R/state-v3"
  cp -cR "$B/data" "$R/data" 2>/dev/null || cp -a "$B/data" "$R/data" || fail "复制备份数据失败"
  mkdir -p "$R/state"
  printf '{"dataRoot":"%s","stateDir":"%s","host":"127.0.0.1","port":18796,"exportConcurrency":2,"logLevel":"info"}\n' "$R/data" "$R/state" > "$R/config.local.json"
}

stop_pid() { # stop_pid <pidfile> <name>
  local pf="$1" name="$2" pid i=0
  pid="$(cat "$pf" 2>/dev/null || true)"
  [ -n "$pid" ] || return 0
  kill -TERM "$pid" 2>/dev/null || true
  while [ "$i" -lt 60 ]; do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    i=$((i + 1)); sleep 0.25
  done
  if kill -0 "$pid" 2>/dev/null; then
    kill -KILL "$pid" 2>/dev/null || true
    sleep 0.3
    log "$name 已强制停止"
  fi
  wait "$pid" 2>/dev/null || true
  rm -f "$pf"
}
# 端口是否仍在监听（用 node 探测，避免依赖平台命令）
port_open() {
  "$NODE_BIN" -e 'const n=require("net");const s=n.connect(Number(process.argv[2]),"127.0.0.1");const done=(c)=>{try{s.destroy()}catch(e){};process.exit(c)};s.on("connect",()=>done(0));s.on("error",()=>done(1));setTimeout(()=>done(1),800);' "127.0.0.1" "$1"
}

ROUND=1
ALL_OK=1
while [ "$ROUND" -le "$ROUNDS" ]; do
  log "========== 第 $ROUND 轮 =========="
  mk_scene

  # ③ 迁移（起 v4）：先确认两个端口都空闲（防止上一轮残留）
  if port_open 18796 || port_open 18795; then fail "第 $ROUND 轮：端口 18796/18795 仍被占用（上一轮进程未退出？）"; fi
  T0="$(date +%s)"
  ( cd "$ROOT" && exec env -u PB_CONFIG PB_V4=1 PB_CONFIG="$R/config.local.json" "$NODE_BIN" runtime/server.cjs --port=18796 ) >> "$R/v4.log" 2>&1 &
  echo $! > "$R/v4.pid"
  if ! "$NODE_BIN" "$ROOT/scripts/v4/http-wait.mjs" "http://127.0.0.1:18796/physics-bank-v4/health" 90 '"indexReady":true' >/dev/null 2>&1; then
    tail -n 20 "$R/v4.log" >&2 || true
    fail "第 $ROUND 轮：v4 未就绪"
  fi
  T1="$(date +%s)"
  MIGRATE_MS=$(( (T1 - T0) * 1000 ))
  log "v4 就绪，索引就绪耗时 ≈ ${MIGRATE_MS}ms（含首次建 .v4 与索引）"

  # 预检
  PREFLIGHT_OK=no
  if "$NODE_BIN" "$ROOT/scripts/v4/migrate-check.mjs" --data "$R/data" --json > "$R/preflight.json" 2> "$R/preflight.err"; then
    PREFLIGHT_OK=yes
  else
    cat "$R/preflight.json" 2>/dev/null | head -20 || true
  fi
  log "预检：$PREFLIGHT_OK"

  # 只读冒烟
  SMOKE_OK=no
  if "$NODE_BIN" "$ROOT/scripts/v4/window-smoke.mjs" --base "http://127.0.0.1:18796" --state-dir "$R/state" --new-admin-password "RehearsalPass2027" --expect-count "$NQ" > "$R/smoke.log" 2>&1; then
    SMOKE_OK=yes
  fi
  grep -E '^(PASS|FAIL|SUMMARY)' "$R/smoke.log" | tail -3
  log "冒烟：$SMOKE_OK"

  # ④ 一致性
  BANK_SAME=yes
  diff -rq "$B/data/bank" "$R/data/bank" >/dev/null 2>&1 || BANK_SAME=no
  PAPERS_SAME=yes
  if [ -f "$B/data/工具箱/试卷/papers.json" ] || [ -f "$R/data/工具箱/试卷/papers.json" ]; then
    cmp -s "$B/data/工具箱/试卷/papers.json" "$R/data/工具箱/试卷/papers.json" || PAPERS_SAME=no
  fi
  log "数据一致：bank=$BANK_SAME papers=$PAPERS_SAME"

  # ⑤ 回滚（计时）：停 v4 → 清状态 → 起 v3 验证 → 停 v3
  T2="$(date +%s)"
  stop_pid "$R/v4.pid" "v4"
  rm -rf "$R/state" "$R/data/.v4"
  ( cd "$ROOT" && exec env -u PB_V4 -u PB_CONFIG PB3_STATE_DIR="$R/state-v3" DSH_HOME="$R/state-v3/dsh" PHYSICS_BANK_ROOT="$R/data" "$NODE_BIN" runtime/server.cjs --port=18795 ) >> "$R/v3.log" 2>&1 &
  echo $! > "$R/v3.pid"
  ROLLBACK_ITEMS=no
  if "$NODE_BIN" "$ROOT/scripts/v4/http-wait.mjs" "http://127.0.0.1:18795/healthz" 45 >/dev/null 2>&1; then
    if "$NODE_BIN" -e 'const n=Number(process.argv[1]);Promise.all([fetch("http://127.0.0.1:18795/physics-bank/items?page=1&pageSize=1").then(r=>r.json()),fetch("http://127.0.0.1:18795/physics-bank-v2/papers").then(r=>r.status)]).then(([j,s])=>{process.exit((Number(j.total)===n && s===200)?0:1)}).catch(()=>process.exit(1))' "$NQ"; then
      ROLLBACK_ITEMS=yes
    fi
  fi
  stop_pid "$R/v3.pid" "v3"
  rm -rf "$R/state-v3"
  T3="$(date +%s)"
  ROLLBACK_MS=$(( (T3 - T2) * 1000 ))
  log "回滚到 v3 可用：${ROLLBACK_ITEMS}（耗时 ≈ ${ROLLBACK_MS}ms）"

  echo "round=$ROUND preflight=$PREFLIGHT_OK smoke=$SMOKE_OK bankSame=$BANK_SAME papersSame=$PAPERS_SAME rollbackItems=$ROLLBACK_ITEMS migrateMs=$MIGRATE_MS rollbackMs=$ROLLBACK_MS" >> "$R/outcomes.txt"

  if [ "$PREFLIGHT_OK" != "yes" ] || [ "$SMOKE_OK" != "yes" ] || [ "$BANK_SAME" != "yes" ] || [ "$PAPERS_SAME" != "yes" ] || [ "$ROLLBACK_ITEMS" != "yes" ]; then
    ALL_OK=0
  fi
  if [ "$ROLLBACK_MS" -gt 900000 ]; then ALL_OK=0; log "回滚耗时超过 15 分钟上限！"; fi

  ROUND=$((ROUND + 1))
done

# 报告（JSON）
"$NODE_BIN" -e '
const fs = require("fs");
const [outFile, backupDir, questions, reportFile] = process.argv.slice(1);
const lines = fs.readFileSync(outFile, "utf8").trim().split("\n").filter(Boolean);
const rounds = lines.map((line) => Object.fromEntries(line.split(" ").map((kv) => {
  const i = kv.indexOf("=");
  return [kv.slice(0, i), kv.slice(i + 1)];
})));
const report = { generatedAt: new Date().toISOString(), rounds: rounds.length, backupDir, questions: Number(questions), items: rounds };
fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ rounds: report.rounds, items: rounds }));
' "$R/outcomes.txt" "$B" "$NQ" "$REPORT"

log "报告：$REPORT"
if [ "$ALL_OK" != "1" ]; then
  log "结果：未通过（见上）"; exit 2
fi
log "结果：通过（$ROUNDS 轮）"
