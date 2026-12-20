"""OCR 服务的可测核心逻辑（不依赖 rapidocr / opencv）。

分层目的：把"回源 URL 协议校验 + 受限下载"这类纯逻辑与模型推理分开，
使单测不必加载 ONNX 模型、不必安装 opencv（在宿主机本地跑 `python -m pytest -q tests` 即可）。

server.py 负责 MCP 工具装配与识别；本模块只回答"能不能下、下多少"。
"""
import json
import os
from collections.abc import Mapping
from urllib.parse import urlparse

import httpx

# 单张图片大小上限（默认 2MB，可经环境变量覆盖）：大图识别慢且收益低
MAX_BYTES = int(os.environ.get("OCR_MAX_BYTES", str(2 * 1024 * 1024)))

# 回源下载超时（秒）
DOWNLOAD_TIMEOUT = float(os.environ.get("OCR_DOWNLOAD_TIMEOUT_S", "10"))


def check_http_url(url: str) -> str | None:
    """校验回源地址的**协议**；返回错误文案，``None`` 表示放行。

    **2026-09-28 变更**：这里原有一道回源 host 白名单（`OCR_URL_ALLOW_HOSTS`，默认空集 =
    拒绝一切回源），已整体移除。原因：回源直链由运行环境按
    `PUBLIC_BASE_URL` **单点铸造**后注入，服务侧再验一遍 host 属同一判据的第二次执行；
    且它要求"平台直链基址 + 每个 MCP 服务各一份白名单"三处写同一个主机名，IP 一变就漏
    （历史上已因此出现过"回源被 SSRF 拒绝"的故障）。

    于是 SSRF 的防线收敛到**唯一的生产者**：运行环境 MUST NOT 把"模型可自由填写的地址"
    当作回源目标——URL 类参数一律经 `file_args` 的 `url` / `url:from=` 注入
    （契约见 `specs/001-*/contracts/runtime-api-delta.md` §10）。

    这里保留的协议校验与白名单无关，是廉价兜底：挡 `file:///etc/passwd` 这类非 HTTP 目标。
    """
    try:
        u = urlparse(url)
    except Exception:
        return "错误：无效的 URL"
    if u.scheme not in ("http", "https"):
        return "错误：仅支持 http/https URL"
    return None


def download(url: str, transport: httpx.BaseTransport | None = None) -> bytes | str:
    """下载图片字节；失败返回错误文案（str）。

    不跟随重定向、限时、边下边判大小（先看 content-length，再累计实际字节）。

    :param transport: 仅供测试注入（如 ``httpx.MockTransport``），生产调用保持缺省。
    """
    try:
        # 显式构造 Client：`httpx.stream()` 不暴露 transport，测试无法注入桩
        with httpx.Client(
            timeout=DOWNLOAD_TIMEOUT,
            follow_redirects=False,
            transport=transport,
        ) as client:
            with client.stream("GET", url) as r:
                if r.status_code != 200:
                    return f"错误：下载失败（HTTP {r.status_code}），签名可能已过期"
                length = r.headers.get("content-length")
                if length and int(length) > MAX_BYTES:
                    return f"错误：图片超过上限 {MAX_BYTES // 1024 // 1024}MB，请压缩后重试"
                chunks: list[bytes] = []
                total = 0
                for chunk in r.iter_bytes(64 * 1024):
                    total += len(chunk)
                    if total > MAX_BYTES:
                        return f"错误：图片超过上限 {MAX_BYTES // 1024 // 1024}MB，请压缩后重试"
                    chunks.append(chunk)
                return b"".join(chunks)
    except httpx.HTTPError as e:
        return f"错误：下载失败（{e.__class__.__name__}）"


# ---------- 结果形状（标准 JSON）----------

#: 识别成功（拿到了可用文字）
RESULT_STATUS_SUCCESS = "success"
#: 未拿到可用结果（下载/解码失败、图片无文字、回源地址不可信等）
RESULT_STATUS_FAILED = "failed"


def success_result(text: str) -> dict[str, object]:
    """成功的识别结果（标准 JSON 形状）。

    ``message`` 是**给人看的一行结论**（行数），``text`` 才是识别正文——
    两者刻意分开：列表标题用 ``message``/首行，正文用 ``text``。
    """
    lines = [line for line in text.splitlines() if line.strip()]
    return {
        "status": RESULT_STATUS_SUCCESS,
        "message": f"识别到 {len(lines)} 行文字",
        "text": text,
    }


def failed_result(message: str) -> dict[str, object]:
    """失败的结果（标准 JSON 形状）：原因在 ``message``，``text`` 恒为**空串**。

    用**同一个形状**承载成败（而不是成功给文本、失败给一句话），调用方无需分支猜测。
    """
    return {"status": RESULT_STATUS_FAILED, "message": message, "text": ""}


def result_json(result: Mapping[str, object]) -> str:
    """结果的**标准 JSON 文本**（同步返回；成功与失败同一份形状）。

    不转义非 ASCII：中文识别结果直接可读，也少传多余字节。
    """
    return json.dumps(result, ensure_ascii=False)
