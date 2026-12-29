#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本地标注服务：列出待标注题目、逐行编辑、勾选得分点、冻结。

启动：
    python3 ~/.workbuddy/skills/gua-scoring-key/scripts/keyserver.py
    python3 .../keyserver.py --keys judge/data/keys --port 8300

只读写 <keys>/<题号>/ 下的 draft.json / answer_key.v*.json，
不碰题库、不碰 q.tex。
"""
import argparse
import json
import os
import re
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
WEB = HERE.parent / "web"
KEYS = Path("judge/data/keys")          # 由 --keys 覆盖
sys.path.insert(0, str(HERE))
import freeze as F  # noqa: E402

# 题号只允许「字母数字 . _ -」，禁掉 / 与 ..，防目录穿越；不再写死 PHY-2026-
BANK_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")


def _content_changed(old, new):
    """比较草稿内容（忽略 state 与下划线临时字段），判断人工是否真的改过。"""
    def core(d):
        if not isinstance(d, dict):
            return None
        out = {k: v for k, v in d.items() if k not in ("state",) and not str(k).startswith("_")}
        return json.dumps(out, ensure_ascii=False, sort_keys=True)
    return core(old) != core(new)


def summary(folder):
    draft_path = folder / "draft.json"
    if not draft_path.exists():
        return None
    d = json.loads(draft_path.read_text(encoding="utf-8"))
    subs = d.get("subs") or []
    lines = sum(len(s.get("lines") or []) for s in subs)
    pts = sum(1 for s in subs for ln in s.get("lines", []) if ln.get("is_point"))
    idx_path = folder / "index.json"
    cur = 0
    if idx_path.exists():
        try:
            cur = json.loads(idx_path.read_text(encoding="utf-8")).get("current", 0)
        except Exception:
            cur = 0
    return {
        "bank_id": d.get("bank_id", folder.name),
        "bank_type": d.get("bank_type", ""),
        "subs": len(subs),
        "lines": lines,
        "points": pts,
        "warn": bool((d.get("warn") or "").strip()),
        "needs_edit": any(s.get("needs_edit") for s in subs),
        "frozen_version": cur,
        "errors": F.validate(d) if not cur else [],
    }


def list_items():
    if not KEYS.is_dir():
        return []
    out = []
    for folder in sorted(KEYS.iterdir()):
        if folder.is_dir():
            s = summary(folder)
            if s:
                out.append(s)
    out.sort(key=lambda x: (x["frozen_version"] > 0, x["bank_id"]))
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "KCKeyEditor/0.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))

    def _send(self, code, body, ctype="application/json; charset=utf-8"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode("utf-8")
        elif isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def _folder(self, bank_id):
        if not BANK_ID.match(bank_id or "") or ".." in (bank_id or ""):
            return None
        folder = KEYS / bank_id
        return folder if folder.is_dir() else None

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path in ("/", "/index.html"):
            html = (WEB / "index.html").read_text(encoding="utf-8")
            return self._send(200, html, "text/html; charset=utf-8")
        if u.path == "/api/items":
            return self._send(200, list_items())
        if u.path == "/api/item":
            bid = urllib.parse.parse_qs(u.query).get("bank", [""])[0]
            folder = self._folder(bid)
            if not folder:
                return self._send(404, {"error": "没这个题号"})
            draft = json.loads((folder / "draft.json").read_text(encoding="utf-8"))
            idx = folder / "index.json"
            draft["_frozen_version"] = 0
            if idx.exists():
                draft["_frozen_version"] = json.loads(
                    idx.read_text(encoding="utf-8")).get("current", 0)
            draft["_errors"] = F.validate(draft)
            draft["_structural"] = F.hard_errors(draft)
            return self._send(200, draft)
        return self._send(404, {"error": "not found"})

    def do_POST(self):
        u = urllib.parse.urlparse(self.path)
        try:
            data = self._body()
        except Exception as e:
            return self._send(400, {"error": "body 不是合法 JSON：%s" % e})
        bid = data.get("bank_id", "")
        folder = self._folder(bid)
        if not folder:
            return self._send(404, {"error": "没这个题号"})

        if u.path == "/api/save":
            draft = data.get("draft") or {}
            for key in ("_errors", "_frozen_version", "_structural"):
                draft.pop(key, None)
            draft_path = folder / "draft.json"
            old = None
            if draft_path.exists():
                try:
                    old = json.loads(draft_path.read_text(encoding="utf-8"))
                except Exception:
                    old = None
            old_state = (old or {}).get("state") or {}
            new_state = dict(draft.get("state") or {})
            # 只有真实改动才标 edited：打开/失败冻结触发的自动保存不污染草稿（否则重拆会被误挡）
            new_state["edited"] = bool(old_state.get("edited")) or _content_changed(old, draft)
            draft["state"] = new_state
            draft_path.write_text(
                json.dumps(draft, ensure_ascii=False, indent=2), encoding="utf-8")
            return self._send(200, {"ok": True, "errors": F.validate(draft),
                                    "structural": F.hard_errors(draft)})

        if u.path == "/api/freeze":
            draft = json.loads((folder / "draft.json").read_text(encoding="utf-8"))
            draft["bank_id"] = bid
            draft["_path"] = str(folder / "draft.json")
            hard = F.hard_errors(draft)
            if hard:
                # 结构性错误（小问数不符/没有小问）任何情况都不可强制冻结
                return self._send(200, {"ok": False, "errors": hard, "structural": True})
            errs = F.validate(draft)
            if errs and not data.get("force"):
                return self._send(200, {"ok": False, "errors": errs})
            key, freeze_errs, unchanged = F.freeze(draft, frozen_by=data.get("by") or "local",
                                                   force=bool(data.get("force")))
            if key is None:
                return self._send(200, {"ok": False, "errors": freeze_errs,
                                        "structural": bool(F.hard_errors(draft))})
            return self._send(200, {"ok": True, "version": key["version"],
                                    "unchanged": unchanged,
                                    "sha256": key["sha256"][:16],
                                    "stats": key["stats"]})
        return self._send(404, {"error": "not found"})


def main():
    global KEYS
    ap = argparse.ArgumentParser()
    ap.add_argument("--keys", default="",
                    help="冻结基准目录（默认 ./judge/data/keys；不存在则报错，不静默新建）")
    ap.add_argument("--port", type=int, default=8212)
    ap.add_argument("--host", default="127.0.0.1")
    args = ap.parse_args()

    raw = args.keys or "judge/data/keys"
    KEYS = Path(raw).expanduser().resolve()
    if not KEYS.is_dir():
        sys.exit("✗ 目录不存在：%s\n  请用 --keys 指定 keys 根目录（其下每题一个文件夹）。"
                 % KEYS)
    if not any(KEYS.glob("*/draft.json")):
        print("提示：%s 下还没有任何 draft.json，先跑 split.py 拆行。" % KEYS)

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print("答案标注台  http://%s:%d  （Ctrl-C 退出）" % (args.host, args.port))
    print("目录：%s" % KEYS)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")


if __name__ == "__main__":
    main()
