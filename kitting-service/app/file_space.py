"""平台签名文件空间的下载与回写适配（参考 fresh-service-v4）。

模型侧填文件空间相对路径，平台按 ``file_args`` 原位铸造成签名直链；本模块只接受
http/https 直链，收到相对路径即视为平台漏配 ``file_args``。产出回写走同一个平台的
``/api/files/put``，``filePath`` 取响应里的 ``path``，服务不自行拼接。
"""
import os
import re
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlencode, urlparse, urlsplit, urlunsplit

import httpx

DOWNLOAD_TIMEOUT = float(os.getenv("KITTING_DOWNLOAD_TIMEOUT_S", "30"))
PUT_TIMEOUT = float(os.getenv("KITTING_PUT_TIMEOUT_S", "30"))
MAX_DOWNLOAD_BYTES = 2 * 1024 * 1024
MAX_RESULT_BYTES = int(os.getenv("KITTING_RESULT_MAX_BYTES", str(5 * 1024 * 1024)))
STEM_MAX_CHARS = 40
UNSAFE_CHARS = set('/\\:*?"<>|')


def check_http_url(param: str, value: str) -> str:
    """校验服务**实际收到**的是平台铸造后的 http/https 直链。"""
    url = (value or "").strip()
    parts = urlparse(url)
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        raise ValueError(
            f"{param} 需要平台铸造后的 http/https 下载直链"
            f"（模型侧应填文件空间相对路径，由平台 file_args 铸造）；当前值：{value!r}"
        )
    if parts.username or parts.password or parts.fragment:
        raise ValueError(f"{param} 的签名直链不得含用户名、密码或 fragment")
    return url


def valid_result_url(value: str) -> str:
    """``resultUrl`` 的口径：非 http/https 一律当没有（降级，不抛错）。"""
    url = (value or "").strip()
    parts = urlparse(url)
    if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
        return ""
    if parts.username or parts.password or parts.fragment:
        return ""
    return url


def download(url: str, transport: httpx.BaseTransport | None = None) -> bytes:
    """下载工作簿字节；不跟随重定向、限时、限 2 MiB。"""
    check_http_url("文件地址", url)
    try:
        with httpx.Client(timeout=DOWNLOAD_TIMEOUT, follow_redirects=False,
                          trust_env=False, transport=transport) as client:
            with client.stream("GET", url) as response:
                if response.status_code != 200:
                    raise ValueError(f"下载文件失败（HTTP {response.status_code}），签名可能已过期")
                chunks, total = [], 0
                for chunk in response.iter_bytes(64 * 1024):
                    total += len(chunk)
                    if total > MAX_DOWNLOAD_BYTES:
                        raise ValueError(f"单个输入文件超过 {MAX_DOWNLOAD_BYTES // 1024 // 1024} MiB")
                    chunks.append(chunk)
                return b"".join(chunks)
    except httpx.HTTPError as exc:
        raise ValueError(f"下载文件失败（{exc.__class__.__name__}）") from None


def source_name(url: str) -> str:
    """取原文件名主干：签名直链的文件名在 query 的 ``p`` 里，兼容 path 末段。"""
    parts = urlsplit(url)
    query = dict(parse_qsl(parts.query, keep_blank_values=True))
    raw = unquote(query.get("p", "")) or unquote(parts.path.rsplit("/", 1)[-1])
    stem = Path(raw).stem or "齐套分析"
    cleaned = "".join("_" if (c in UNSAFE_CHARS or ord(c) < 0x20 or ord(c) == 0x7F) else c
                      for c in stem)
    cleaned = re.sub(r"\.+", ".", cleaned).strip(" .")[:STEM_MAX_CHARS]
    return cleaned or "齐套分析"


def put_url(result_url: str, filename: str, summary: str) -> str:
    """保留原有 query，追加 ``filename`` / ``summary``。"""
    parts = urlsplit(result_url)
    query = parse_qsl(parts.query, keep_blank_values=True)
    query.append(("filename", filename))
    if summary:
        query.append(("summary", summary))
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), parts.fragment))


def deliver(result_url: str, filename: str, data: bytes, summary: str,
            transport: httpx.BaseTransport | None = None) -> tuple[str, str]:
    """回写一份产出，返回 ``(filePath, 失败说明)``。"""
    if len(data) > MAX_RESULT_BYTES:
        return "", f"产出 {len(data)} 字节，超过回写上限 {MAX_RESULT_BYTES} 字节"
    try:
        with httpx.Client(timeout=PUT_TIMEOUT, follow_redirects=False,
                          trust_env=False, transport=transport) as client:
            response = client.post(
                put_url(result_url, filename, summary),
                content=data,
                headers={"content-type": "application/octet-stream"},
            )
    except httpx.HTTPError as exc:
        return "", f"回写请求失败（{exc.__class__.__name__}: {exc}）"
    if response.status_code not in (200, 202):
        body = (response.text or "").strip().replace("\n", " ")[:200]
        return "", f"回写被拒（HTTP {response.status_code}）：{body}"
    try:
        path = (response.json() or {}).get("path")
    except ValueError:
        path = None
    if not isinstance(path, str) or not path:
        return "", "回写成功但响应里没有 path（拿不到 filePath）"
    return path, ""
