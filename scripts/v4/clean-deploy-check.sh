#!/usr/bin/env bash
# 物理题库 v4 · 干净机部署验收（M6 · T10）
# 用法: ./scripts/v4/clean-deploy-check.sh [--keep]
# 步骤：临时目录 git clone --branch v4 → 独立 HOME/端口/全新 DataRoot → doctor → 硬编码门禁
#       → 启动 → window-smoke（含管理员初始化）→ 重启 → 读回 → 清理。全程不改代码、不写真实题库。
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || { echo "找不到 node" >&2; exit 1; }
KEEP=0
[ "${1:-}" = "--keep" ] && KEEP=1

T="$(mktemp -d /tmp/v4-clean-XXXXXX)" || exit 1
PORT=18811
PIDFILE="$T/pid"

cleanup() {
  if [ -f "$PIDFILE" ]; then
    kill -TERM "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null || true
    sleep 0.5
    kill -KILL "$(cat "$PIDFILE" 2>/dev/null)" 2>/dev/null || true
  fi
  if [ "$KEEP" = "1" ]; then echo "[clean] 保留现场：$T"; else rm -rf "$T"; fi
}
trap cleanup EXIT

say() { echo "[clean] $*"; }
fail() { echo "[clean] 失败：$*" >&2; exit 2; }

say "1/7 克隆 v4 分支到临时目录（git clone --branch v4）…"
git clone -q --branch v4 --depth 1 "$ROOT" "$T/src" || fail "git clone 失败"
cd "$T/src" || fail "cd 克隆目录失败"
[ -f runtime/v4/index.mjs ] || fail "克隆目录缺少 runtime/v4（分支不对？）"

say "2/7 独立 HOME + 独立端口 + 全新 DataRoot…"
export HOME="$T/home"
mkdir -p "$HOME"
DATA="$T/data"
mkdir -p "$DATA/bank"
"$NODE_BIN" --input-type=module -e '
import { writeQuestion } from "./tests/v4/helpers/bank-fixture.mjs";
writeQuestion(process.argv[1], { id: "CLN-2027-0001", type: "计算题", track: "高考", stage: "一轮", difficulty: 2, tags: ["力学"], knowledge: [], catalog: [], source: "干净机验收", answer: "2 m/s²", review: "已复核", fingerprint: "fp-clean-0001", stem: "干净机部署验收用样题" });
' "$DATA" || fail "写样例题失败"
printf '{"dataRoot":"%s","stateDir":"%s","host":"127.0.0.1","port":%s,"exportConcurrency":2,"logLevel":"info"}\n' "$DATA" "$DATA/.v4" "$PORT" > "$T/config.local.json"
chmod 600 "$T/config.local.json"
export PB_CONFIG="$T/config.local.json"

say "3/7 doctor（PB_CONFIG=干净配置）…"
"$NODE_BIN" scripts/v4-doctor.mjs --json > "$T/doctor.json" 2>&1 || true
"$NODE_BIN" -e 'const fs=require("fs");const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));console.log(`doctor fail=${j.failed} warn=${j.warned} total=${j.checks.length}`);(j.checks||[]).filter(c=>c.status!=="ok").forEach(c=>console.log(`  [${c.status}] ${c.id}: ${c.detail}`));if(j.failed>0)process.exit(1);' "$T/doctor.json" || fail "doctor 有 fail 项"

say "4/7 硬编码门禁（新克隆仓库）…"
"$NODE_BIN" scripts/check-no-hardcode.mjs || fail "硬编码门禁未过"

say "5/7 启动服务（端口 ${PORT}）并做窗口冒烟（首次）…"
( env PB_V4=1 "$NODE_BIN" runtime/server.cjs --port="$PORT" ) >> "$T/server.log" 2>&1 &
echo $! > "$PIDFILE"
"$NODE_BIN" scripts/v4/http-wait.mjs "http://127.0.0.1:$PORT/physics-bank-v4/health" 60 '"indexReady":true' || { tail -20 "$T/server.log" >&2 || true; fail "服务未就绪"; }
"$NODE_BIN" scripts/v4/window-smoke.mjs --base "http://127.0.0.1:$PORT" --state-dir "$DATA/.v4" --new-admin-password "CleanDeploy2027" --expect-count 1 || fail "窗口冒烟（首次）未过"

say "6/7 重启服务，验证数据仍在…"
kill -TERM "$(cat "$PIDFILE")" 2>/dev/null || true
for _i in $(seq 1 40); do
  kill -0 "$(cat "$PIDFILE")" 2>/dev/null || break
  sleep 0.25
done
( env PB_V4=1 "$NODE_BIN" runtime/server.cjs --port="$PORT" ) >> "$T/server.log" 2>&1 &
echo $! > "$PIDFILE"
"$NODE_BIN" scripts/v4/http-wait.mjs "http://127.0.0.1:$PORT/physics-bank-v4/health" 60 '"indexReady":true' || fail "重启后服务未就绪"
"$NODE_BIN" scripts/v4/window-smoke.mjs --base "http://127.0.0.1:$PORT" --admin-password "CleanDeploy2027" --expect-count 1 || fail "重启后冒烟未过"

say "7/7 通过（干净目录 + 新 HOME + 端口 ${PORT}；doctor fail=0；写题/重启读回成功）"
