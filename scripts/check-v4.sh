#!/usr/bin/env bash
# 物理题库 v4 · 门禁入口（M0）
# 用法: ./scripts/check-v4.sh
# 层级: L1 语法 → L2 硬编码门禁 → L3 单元测试 → L4 doctor → L5 预留（M1 起接契约/越权/迁移演练）
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1
NODE_BIN="$(command -v node || true)"
[ -n "$NODE_BIN" ] || { echo "找不到 node"; exit 1; }

START_TS="$(date +%s)"
FAILED=0
step() { # step <名称> <命令...>
  local name="$1"; shift
  local tmp; tmp="$(mktemp "${TMPDIR:-/tmp}/v4gate.XXXXXX")"
  if "$@" >"$tmp" 2>&1; then
    echo "[PASS] $name"
    rm -f "$tmp"
  else
    echo "[FAIL] $name"; sed -n '1,25p' "$tmp" | sed 's/^/    /'
    FAILED=$((FAILED + 1)); rm -f "$tmp"
  fi
}

# L1 语法检查
l1() {
  local files=() f
  while IFS= read -r f; do files+=("$f"); done < <(find runtime/v4 tests/v4 -name '*.mjs' -type f 2>/dev/null; ls scripts/v4-*.mjs scripts/check-no-hardcode.mjs runtime/server.cjs 2>/dev/null)
  [ "${#files[@]}" -gt 0 ] || { echo "没有找到可检查的文件"; return 1; }
  for f in "${files[@]}"; do "$NODE_BIN" --check "$f" || { echo "语法错误：$f"; return 1; }; done
  echo "已检查 ${#files[@]} 个文件"
}
step "L1 语法检查" l1

# L2 硬编码门禁
step "L2 硬编码门禁" "$NODE_BIN" scripts/check-no-hardcode.mjs

# L3 单元测试（Node ≥22 支持 glob；用引号交给 node 自己展开）
step "L3 单元测试（tests/v4）" "$NODE_BIN" --test "tests/v4/**/*.test.mjs"

# L4 doctor（未给 PB_CONFIG 时优先用沙箱配置，便于在开发机直接跑）
l4() {
  if [ -z "${PB_CONFIG:-}" ] && [ -f "$ROOT/../pb-v4-sandbox/config.local.json" ]; then
    export PB_CONFIG="$ROOT/../pb-v4-sandbox/config.local.json"
  fi
  "$NODE_BIN" scripts/v4-doctor.mjs --json | "$NODE_BIN" -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(`doctor: fail=${j.failed} warn=${j.warned} total=${j.checks.length}`);process.exit(j.ok?0:1)})'
}
step "L4 doctor" l4

# L5 预留
echo "[SKIP] L5 契约/越权/迁移演练（M5 起接入；M4 的发布/看卷/导出集成测试已并入 L3，索引基准另跑 scripts/v4/bench-index.mjs）"

ELAPSED=$(( $(date +%s) - START_TS ))
if [ "$FAILED" -eq 0 ]; then
  echo "check-v4 结果：全部通过（${ELAPSED}s）"
  exit 0
fi
echo "check-v4 结果：${FAILED} 项失败（${ELAPSED}s）"
exit 1
