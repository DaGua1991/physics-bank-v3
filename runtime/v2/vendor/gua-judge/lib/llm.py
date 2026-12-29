#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""llm.py — 判分侧唯一的模型调用层。

零第三方依赖（urllib）。只做三件事：把图 + 提示词发出去、把 JSON 收回来、把用量记账。
判分逻辑不在这里——这里只负责"送达"。

Key 读取顺序：
    1) 环境变量 DEEPSEEK_API_KEY
    2) ~/.config/keyanke/deepseek.key（建议 chmod 600，不进 git）
没有 key 时抛 KeyMissing，不静默降级。

模型：deepseek-flash（V4.1 Flash）。官方限制见 docs/AI判作业/24 号 §5：
    每图 resize 到约 1300×1300 总像素、上限 1024 token；本批裁块中位 1.56MP，只有 5/14 超限。

⚠ 思考模式（2026-11-16 实测踩坑，务必看）：
    deepseek-flash 的 thinking **默认 enabled、effort 默认 high**，且 max_tokens
    **同时约束 reasoning_content 与 content**。max_tokens=4096 时，模型把 4096
    全部花在思考上，正文 0 字，finish_reason=length。文档原话：
    "默认 max_tokens: 8K with thinking off, 64K with thinking on"。
    更要紧的是**思考模式下 temperature 无效**——判分要可复现（--force 连跑比
    一致性），所以判分默认 thinking=disabled + temperature=0；需要更强推理时
    显式开 thinking（此时放弃温度可复现性，改由多次采样投票保证稳定）。

用法（脚本内）：
    from llm import judge_once
    obj, usage = judge_once(prompt, [img_path, ...])              # 判分默认：不思考
    obj, usage = judge_once(prompt, imgs, thinking="enabled")     # 强推理
"""
import base64
import json
import os
import random
import re
import time
import urllib.error
import urllib.request

API_URL = "https://api.deepseek.com/chat/completions"
DEFAULT_MODEL = "deepseek-flash"
KEY_FILE = os.path.expanduser("~/.config/keyanke/deepseek.key")

# 判分默认不思考。理由见模块 docstring：思考会吃掉 max_tokens、让 temperature 失效。
DEFAULT_THINKING = "disabled"
# 留足余量：单题输出（逐问 verdict + refs + 错因）实测 < 1.5K，8K 足够且不易截断。
DEFAULT_MAX_TOKENS = 8192

# 可重试：限流、服务端错、网络抖动
RETRY_STATUS = {408, 409, 429, 500, 502, 503, 504}
MAX_RETRY = 4


class LLMError(Exception):
    """调用失败。retryable=False 时调用方不该再试（key 错、请求体非法等）。"""
    def __init__(self, msg, status=None, retryable=False):
        super().__init__(msg)
        self.status = status
        self.retryable = retryable


class KeyMissing(LLMError):
    pass


def load_key():
    k = os.environ.get("DEEPSEEK_API_KEY", "").strip()
    if k:
        return k
    if os.path.exists(KEY_FILE):
        k = open(KEY_FILE, encoding="utf-8").read().strip()
        if k:
            return k
    raise KeyMissing(
        "没有 DeepSeek key。设置环境变量 DEEPSEEK_API_KEY，"
        "或写入 %s（内容只有 key 一行）" % KEY_FILE
    )


def _b64(path):
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode("ascii")


def _mime(path):
    ext = os.path.splitext(path)[1].lower()
    return {".png": "image/png", ".webp": "image/webp",
            ".gif": "image/gif"}.get(ext, "image/jpeg")


def build_payload(prompt, images, model=DEFAULT_MODEL, temperature=0.0,
                  max_tokens=DEFAULT_MAX_TOKENS, thinking=DEFAULT_THINKING,
                  reasoning_effort=None):
    """纯函数，便于单测：不碰网络、不读 key。

    thinking: "disabled"（判分默认）/"enabled"/None（不传，服务端默认 enabled）
    reasoning_effort: 仅 thinking="enabled" 时有意义，none/low/high/max
    """
    content = [{"type": "text", "text": prompt}]
    for p in images:
        content.append({
            "type": "image_url",
            "image_url": {"url": "data:%s;base64,%s" % (_mime(p), _b64(p))},
        })
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": content}],
        # 判分契约要求纯 JSON；json_object 由服务端保证可解析
        "response_format": {"type": "json_object"},
        "temperature": temperature,
        "max_tokens": max_tokens,
        "stream": False,
    }
    if thinking in ("enabled", "disabled"):
        payload["thinking"] = {"type": thinking}
        if thinking == "enabled" and reasoning_effort:
            payload["reasoning_effort"] = reasoning_effort
    return payload


_FENCE = re.compile(r"^\s*```(?:json)?\s*|\s*```\s*$", re.M)


def parse_json(text):
    """模型偶尔仍会裹 ```json 围栏或加前后缀，这里做最小清洗。"""
    if not isinstance(text, str):
        raise LLMError("返回内容不是字符串：%r" % type(text), retryable=True)
    t = _FENCE.sub("", text).strip()
    try:
        return json.loads(t)
    except json.JSONDecodeError:
        # 兜底：从第一个 { 到最后一个 } 之间截取
        i, j = t.find("{"), t.rfind("}")
        if i != -1 and j > i:
            try:
                return json.loads(t[i:j + 1])
            except json.JSONDecodeError:
                pass
        raise LLMError("返回的不是合法 JSON：%s" % t[:200], retryable=True)


def _post(payload, key, timeout):
    req = urllib.request.Request(
        API_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json",
                 "Authorization": "Bearer " + key},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = ""
        try:
            body = e.read().decode("utf-8", "replace")[:400]
        except Exception:
            pass
        raise LLMError("HTTP %s: %s" % (e.code, body),
                       status=e.code, retryable=e.code in RETRY_STATUS)
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise LLMError("网络错误：%s" % e, retryable=True)


def judge_once(prompt, images, model=DEFAULT_MODEL, timeout=180, tries=MAX_RETRY,
               thinking=DEFAULT_THINKING, reasoning_effort=None,
               max_tokens=DEFAULT_MAX_TOKENS):
    """发一次判分请求。返回 (judgment_dict, usage_dict)。

    重试只针对可重试错误；401 立刻抛出（key 无效，重试无意义）。
    tokens 打满（finish_reason=length）也立刻抛出——重试必然同样被截断，白烧钱。
    """
    key = load_key()
    payload = build_payload(prompt, images, model=model, max_tokens=max_tokens,
                            thinking=thinking, reasoning_effort=reasoning_effort)
    last = None
    for i in range(tries):
        try:
            raw = _post(payload, key, timeout)
            choice = (raw.get("choices") or [{}])[0]
            msg = choice.get("message") or {}
            usage = raw.get("usage") or {}
            text = msg.get("content") or ""
            fin = choice.get("finish_reason")

            # 空正文 + 打满 = 预算全花在思考上（或输出过长）。重试无意义。
            if fin == "length" or not text.strip():
                rt = (usage.get("completion_tokens_details") or {}).get("reasoning_tokens")
                raise LLMError(
                    "返回正文为空（finish_reason=%s，max_tokens=%s，"
                    "reasoning_tokens=%s，thinking=%s）。多半是思考预算吃光了输出："
                    "提高 max_tokens 或改 thinking='disabled'。"
                    % (fin, max_tokens, rt, thinking),
                    retryable=False)

            obj = parse_json(text)
            return obj, usage
        except LLMError as e:
            last = e
            if not e.retryable or i == tries - 1:
                raise
            # 0.8 / 1.6 / 3.2s + 抖动
            time.sleep((0.8 * (2 ** i)) + random.uniform(0, 0.3))
    raise last


def cost(usage):
    """按官方价（美元，cache-miss、峰时）粗估，只用于记账排序，不做财务口径。

    输入 $0.30/M、输出 $1.20/M。cache hit $0.006/M 时实际更低。
    """
    if not usage:
        return 0.0
    pin = usage.get("prompt_tokens") or 0
    pout = usage.get("completion_tokens") or 0
    return pin / 1e6 * 0.30 + pout / 1e6 * 1.20
