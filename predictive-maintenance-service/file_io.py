# -*- coding: utf-8 -*-
"""Excel URL 回源与结果回写的可测核心逻辑（与 wave_decision 同口径）。

纯 I/O 边界：不依赖 mcp / openpyxl / numpy，可注入 httpx.MockTransport 单测。
- 回源：只接受 http(s)、不跟随重定向、限时、边下限大小、校验 xlsx magic；
- 回写：保留 resultUrl 原有 query，追加 filename / summary，body 为字节。
"""
from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlparse, urlsplit, urlunsplit

import httpx

# 单个输入工作簿上限（与 wave_decision 同口径）
MAX_INPUT_BYTES = int(os.environ.get("PM_MAX_INPUT_BYTES", str(32 * 1024 * 1024)))
# 平台 file put 上限 5MB
MAX_RESULT_BYTES = 5 * 1024 * 1024
DOWNLOAD_TIMEOUT = float(os.environ.get("PM_DOWNLOAD_TIMEOUT_S", "30"))
POST_TIMEOUT = float(os.environ.get("PM_POST_TIMEOUT_S", "60"))
SUMMARY_MAX_CHARS = 200


def check_http_url(url: str) -> str | None:
    """只接受 http/https；返回错误文案，None 表示放行。"""
    try:
        u = urlparse(url)
    except Exception:
        return "错误：无效的 URL"
    if u.scheme not in ("http", "https") or not u.netloc:
        return "错误：仅支持 http/https URL"
    if u.username or u.password or u.fragment:
        return "错误：URL 不得含凭据或片段"
    return None


def _xlsx_ok(data: bytes) -> bool:
    """xlsx 是 ZIP，前两字节 PK；其它形态一律拒绝。"""
    return data[:2] == b"PK"


def download_workbook(url: str, path: Path, transport: httpx.BaseTransport | None = None) -> Path | str:
    """下载工作簿到 path；成功返回 path，失败返回错误文案（str）。"""
    err = check_http_url(url)
    if err:
        return err
    try:
        with httpx.Client(
            timeout=DOWNLOAD_TIMEOUT,
            follow_redirects=False,
            transport=transport,
            trust_env=False,
        ) as client:
            with client.stream("GET", url) as resp:
                if resp.status_code != 200:
                    return f"错误：下载输入文件失败（HTTP {resp.status_code}），签名可能已过期"
                length = resp.headers.get("content-length")
                if length:
                    try:
                        if int(length) > MAX_INPUT_BYTES:
                            return f"错误：输入文件超过上限 {MAX_INPUT_BYTES // 1024 // 1024}MB"
                    except ValueError:
                        pass
                data = bytearray()
                for chunk in resp.iter_bytes(64 * 1024):
                    data.extend(chunk)
                    if len(data) > MAX_INPUT_BYTES:
                        return f"错误：输入文件超过上限 {MAX_INPUT_BYTES // 1024 // 1024}MB"
    except httpx.HTTPError as exc:
        return f"错误：下载输入文件失败（{type(exc).__name__}）"
    if not _xlsx_ok(bytes(data)):
        return "错误：输入文件不是有效的 xlsx 工作簿"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(bytes(data))
    return path


def with_result_params(url: str, filename: str, summary: str | None = None) -> str:
    """追加 filename / summary，保留 resultUrl 原有 query（u/d/exp/sig/... 一个不丢）。"""
    parts = urlsplit(url)
    query = parse_qsl(parts.query, keep_blank_values=True)
    query = [(k, v) for k, v in query if k not in ("filename", "summary")]
    query.append(("filename", filename))
    if summary:
        query.append(("summary", summary[:SUMMARY_MAX_CHARS]))
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), parts.fragment))


def post_result(
    url: str,
    body: bytes,
    transport: httpx.BaseTransport | None = None,
) -> dict:
    """POST 结果到 resultUrl。成功返回 {"path": ..., "size": ...}，失败返回 {"error": ...}。"""
    err = check_http_url(url)
    if err:
        return {"error": err}
    if not body:
        return {"error": "错误：回写内容为空"}
    if len(body) > MAX_RESULT_BYTES:
        return {"error": f"错误：回写内容超过上限 {MAX_RESULT_BYTES // 1024 // 1024}MB"}
    try:
        with httpx.Client(
            timeout=POST_TIMEOUT,
            follow_redirects=False,
            transport=transport,
            trust_env=False,
        ) as client:
            resp = client.post(url, content=body, headers={"Content-Type": "application/octet-stream"})
    except httpx.HTTPError as exc:
        return {"error": f"错误：结果回写失败（{type(exc).__name__}）"}
    if resp.status_code not in (200, 202):
        return {"error": f"错误：结果回写失败（HTTP {resp.status_code}）"}
    try:
        payload = resp.json()
    except ValueError:
        return {"error": "错误：平台未返回 JSON"}
    if not isinstance(payload, dict):
        return {"error": "错误：平台返回不是对象"}
    target = payload.get("path")
    if not isinstance(target, str) or not target.strip():
        return {"error": "错误：平台未返回结果 path"}
    return {"path": target, "size": payload.get("size")}


def failed_payload(message: str) -> dict:
    """失败结果：与成功同形，status 只有 success / failed。"""
    return {"status": "failed", "message": message[:SUMMARY_MAX_CHARS]}
