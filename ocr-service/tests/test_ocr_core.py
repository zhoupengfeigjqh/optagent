"""ocr_core 纯逻辑单测

运行方式（**宿主机本地**；宪章原则三：测试环境＝仅本地，容器 MUST NOT 承担测试职责）：
    cd ocr-service && pip install -r requirements-test.txt && python -m pytest -q tests

覆盖：回源**协议**校验（只接受 http/https）、下载的 HTTP 状态与大小上限，
以及结果形状（均经 ``httpx.MockTransport`` 注入，不发真实请求）。

**2026-09-28**：回源 host 白名单（`OCR_URL_ALLOW_HOSTS`）已移除，相应用例一并删除。
**2026-12-20**：OCR 改为纯同步模式，异步受理与 resultUrl 回写相关用例一并删除。
"""
import importlib
import json

import httpx
import pytest


def _load_core(monkeypatch, max_bytes: int | None = None):
    """按给定环境变量重新加载 ocr_core（该模块在导入期读取环境变量）。

    未显式给出的变量一律清空：每个用例的起点都是"干净缺省"，不受本机环境影响。
    """
    monkeypatch.delenv("OCR_MAX_BYTES", raising=False)
    if max_bytes is not None:
        monkeypatch.setenv("OCR_MAX_BYTES", str(max_bytes))

    import ocr_core

    return importlib.reload(ocr_core)


def _transport(status: int, content):
    """构造只返回固定响应的 MockTransport（不产生真实网络请求）。"""
    return httpx.MockTransport(
        lambda request: httpx.Response(status, content=content)
    )


# ---------- 回源协议校验 ----------


@pytest.mark.parametrize(
    "url",
    ["", "not-a-url", "ftp://backend/x", "file:///etc/passwd", "临时空间/a.png"],
)
def test_non_http_urls_are_rejected(monkeypatch, url):
    core = _load_core(monkeypatch)

    assert core.check_http_url(url) is not None


@pytest.mark.parametrize(
    "url",
    [
        "http://backend:3000/api/files/raw?u=admin",
        "https://mcp.example.com/api/files/raw",
        # 回归锚点：白名单已移除（2026-09-28）——任意主机都放行，协议校验仍在
        "http://192.168.1.2:3000/api/files/raw",
    ],
)
def test_http_urls_pass_without_any_allowlist(monkeypatch, url):
    core = _load_core(monkeypatch)

    assert core.check_http_url(url) is None


# ---------- 受限下载 ----------


def test_download_returns_bytes_on_200(monkeypatch):
    core = _load_core(monkeypatch, max_bytes=1024)

    result = core.download("http://backend:3000/x", transport=_transport(200, b"abc"))

    assert result == b"abc"


def test_download_reports_expired_signature_on_non_200(monkeypatch):
    core = _load_core(monkeypatch, max_bytes=1024)

    result = core.download("http://backend:3000/x", transport=_transport(403, b""))

    assert isinstance(result, str)
    assert "签名可能已过期" in result


def test_download_rejects_oversized_body_by_content_length(monkeypatch):
    core = _load_core(monkeypatch, max_bytes=10)

    result = core.download("http://backend:3000/x", transport=_transport(200, b"x" * 100))

    assert isinstance(result, str)
    assert "超过上限" in result


def test_download_rejects_oversized_chunked_body(monkeypatch):
    """无 content-length（分块传输）时按累计字节拦截。"""
    core = _load_core(monkeypatch, max_bytes=10)
    transport = httpx.MockTransport(
        lambda request: httpx.Response(200, content=iter([b"x" * 8] * 3))
    )

    result = core.download("http://backend:3000/x", transport=transport)

    assert isinstance(result, str)
    assert "超过上限" in result


# ---------- 结果形状（标准 JSON）----------


def test_success_result_shape(monkeypatch):
    core = _load_core(monkeypatch)

    result = core.success_result("产能表\n冲压 1200\n")

    assert result["status"] == "success"
    assert result["message"] == "识别到 2 行文字"
    assert result["text"] == "产能表\n冲压 1200\n"


def test_failed_result_shape_has_empty_text(monkeypatch):
    """失败与成功**同一形状**，只是 status 不同、text 为空串。"""
    core = _load_core(monkeypatch)

    result = core.failed_result("未识别到文字")

    assert result == {"status": "failed", "message": "未识别到文字", "text": ""}


def test_result_json_is_readable_unicode(monkeypatch):
    core = _load_core(monkeypatch)

    text = core.result_json(core.success_result("产能表"))

    assert "产能表" in text  # 不转义成 \uXXXX，便于人/模型直读
    assert json.loads(text)["text"] == "产能表"
