#!/usr/bin/env bash
# 物理题库 v4 · 备份与校验脚本（M0）
# 用法:
#   ./scripts/v4-backup.sh create [--label NAME] [--source DIR] [--no-state]
#   ./scripts/v4-backup.sh verify <备份目录>
#   ./scripts/v4-backup.sh list
#
# 设计要点：
#   - 默认备份"生产题库根 + 状态目录"，落 ~/pb4-backups/<时间戳>-<label>/（不在仓库、不在 DataRoot 内）
#   - 数据用 APFS 克隆（cp -cR，瞬时、不占双份空间），不可用时回退 cp -a
#   - 生成 manifest.sha256（逐文件 sha256）与 meta.json；verify 重算并比对
#   - create 后按保留策略只留最近 N 份（默认 10，PB4_BACKUP_KEEP 覆盖）；不删除 baseline 等非时间戳目录
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKUP_DIR="${PB4_BACKUP_DIR:-$HOME/pb4-backups}"
KEEP="${PB4_BACKUP_KEEP:-10}"
PROD_STATE="${PB3_STATE_DIR:-$HOME/.physics-bank-v3}"
NODE_BIN="$(command -v node || true)"
REPO_ROOT="$ROOT"

die() { echo "错误：$*" >&2; exit 1; }

if command -v shasum >/dev/null 2>&1; then SHA="shasum -a 256"
elif command -v sha256sum >/dev/null 2>&1; then SHA="sha256sum"
else die "既没有 shasum 也没有 sha256sum，无法计算校验和"
fi

prod_root() {
  if [ -n "${PB4_PROD_DATA_ROOT:-}" ]; then printf '%s' "$PB4_PROD_DATA_ROOT"; return 0; fi
  [ -n "$NODE_BIN" ] || return 0
  "$NODE_BIN" -e 'try{const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.stdout.write(String(s.bankRoot||""))}catch{}' "$PROD_STATE/settings.json" 2>/dev/null || true
}

copy_tree() { # $1 src  $2 dst（克隆优先，失败回退普通复制）
  local src="$1" dst="$2"
  mkdir -p "$dst"
  if ! cp -cR "$src/." "$dst/" 2>/dev/null; then
    rm -rf "$dst"; mkdir -p "$dst"
    cp -a "$src/." "$dst/" || die "复制失败：$src → $dst"
  fi
}

cmd_create() {
  local label="" source="" with_state=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --label) label="${2:-}"; shift 2 ;;
      --source) source="${2:-}"; shift 2 ;;
      --no-state) with_state=0; shift ;;
      *) die "未知参数：$1" ;;
    esac
  done
  local src="${source:-$(prod_root)}"
  [ -n "$src" ] || die "读不到题库根：请用 --source 指定，或配置 PB4_PROD_DATA_ROOT"
  [ -d "$src" ] || die "题库根不存在：$src"
  case "$src" in "$BACKUP_DIR"*) die "题库根不能位于备份目录内：$src" ;; esac

  local stamp; stamp="$(date +%Y%m%d-%H%M%S)"
  local name="$stamp"
  if [ -n "$label" ]; then
    local slug; slug="$(printf '%s' "$label" | tr -c 'A-Za-z0-9._-' '_' | sed 's/_*$//')"
    name="$stamp-$slug"
  fi
  local dest="$BACKUP_DIR/$name"
  mkdir -p "$dest" || die "无法创建备份目录：$dest"

  echo "备份题库数据：$src → $dest/data"
  copy_tree "$src" "$dest/data"
  if [ "$with_state" = "1" ] && [ -d "$PROD_STATE" ]; then
    echo "备份状态目录：$PROD_STATE → $dest/state"
    copy_tree "$PROD_STATE" "$dest/state"
  fi

  echo "计算校验清单（manifest.sha256）…"
  ( cd "$dest" && find data state -type f -print0 2>/dev/null | LC_ALL=C sort -z | xargs -0 $SHA > manifest.sha256 ) || die "生成 manifest 失败"

  "$NODE_BIN" - "$dest" "$src" "$PROD_STATE" "$REPO_ROOT" <<'NODE' || true
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const dest = process.argv[2];
const src = process.argv[3];
const stateSrc = process.argv[4];
const repoRoot = process.argv[5];
const files = fs.readFileSync(path.join(dest, 'manifest.sha256'), 'utf8').split('\n').filter(Boolean).length;
let bytes = 0;
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (e.isFile()) bytes += fs.statSync(p).size;
  }
})(path.join(dest, 'data'));
let gitTag = '';
let gitCommit = '';
try { gitTag = execFileSync('git', ['-C', repoRoot, 'describe', '--tags', '--always'], { encoding: 'utf8' }).trim(); } catch {}
try { gitCommit = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
const meta = {
  createdAt: new Date().toISOString(),
  host: require('os').hostname(),
  platform: process.platform,
  node: process.version,
  source: src,
  stateSource: stateSrc,
  files,
  dataBytes: bytes,
  gitTag,
  gitCommit
};
fs.writeFileSync(path.join(dest, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
NODE

  echo "完成：$dest"
  echo "  文件数（含 state）：$(wc -l < "$dest/manifest.sha256" | tr -d ' ')"

  # 保留策略：只保留最近 N 份（目录名以时间戳开头的才纳入计数）
  local candidates; candidates="$(ls -1 "$BACKUP_DIR" 2>/dev/null | grep -E '^[0-9]{8}-[0-9]{6}' | sort -r || true)"
  local count=0
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    count=$((count + 1))
    if [ "$count" -gt "$KEEP" ]; then
      case "$BACKUP_DIR/$entry" in
        "$BACKUP_DIR"/[0-9]* ) rm -rf "$BACKUP_DIR/$entry"; echo "  清理旧备份：$entry" ;;
      esac
    fi
  done <<EOF
$candidates
EOF
}

cmd_verify() {
  local target="${1:-}"
  [ -n "$target" ] || die "用法：v4-backup.sh verify <备份目录>"
  [ -d "$target" ] || die "目录不存在：$target"
  [ -f "$target/manifest.sha256" ] || die "缺少 manifest.sha256：$target"
  local tmp; tmp="$(mktemp "${TMPDIR:-/tmp}/v4backup-verify.XXXXXX")"
  ( cd "$target" && $SHA -c manifest.sha256 ) >"$tmp" 2>&1
  local code=$?
  local bad; bad="$(grep -cvE ': OK$' "$tmp" || true)"
  local total; total="$(wc -l < "$target/manifest.sha256" | tr -d ' ')"
  if [ "$code" -eq 0 ]; then
    echo "校验通过：${target}（$total 个文件全部一致）"
    rm -f "$tmp"; return 0
  fi
  echo "校验未通过：${target}（$total 个文件，异常 $bad 条）"
  grep -vE ': OK$' "$tmp" | head -20
  echo "明细：$tmp"
  return 1
}

cmd_list() {
  echo "备份目录：$BACKUP_DIR"
  if [ ! -d "$BACKUP_DIR" ]; then echo "（尚未创建）"; return 0; fi
  ls -1 "$BACKUP_DIR" 2>/dev/null | sort -r
}

case "${1:-help}" in
  create) shift; cmd_create "$@" ;;
  verify) shift; cmd_verify "$@" ;;
  list) cmd_list ;;
  *) sed -n '2,10p' "$0" ;;
esac
