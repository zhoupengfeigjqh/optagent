# -*- coding: utf-8 -*-
"""file_io 单测：外部网络全部用 httpx.MockTransport 打桩。"""
from __future__ import annotations

from pathlib import Path

import httpx

from file_io import (
    check_http_url,
    download_workbook,
    failed_payload,
    post_result,
    with_result_params,
)

BOOK = b"PK\x03\x04" + b"\x00" * 64
SIGNED = "http://host/api/files/put?u=u1&d=dir&exp=1&sig=s&s=sid&call_id=c1&tool=pm__predictive_maintenance"


def test_check_http_url():
    assert check_http_url(SIGNED) is None
    assert check_http_url("https://host/x") is None
    assert "http/https" in check_http_url("file:///etc/passwd")
    assert "http/https" in check_http_url("not-a-url")
    assert "凭据" in check_http_url("http://u:p@host/x")
    assert "片段" in check_http_url("http://host/x#frag")


def test_download_workbook_ok(tmp_path: Path):
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "host"
        return httpx.Response(200, content=BOOK)

    transport = httpx.MockTransport(handler)
    path = download_workbook(SIGNED, tmp_path / "input.xlsx", transport)
    assert path == tmp_path / "input.xlsx"
    assert path.read_bytes() == BOOK


def test_download_workbook_failures(tmp_path: Path):
    cases = [
        (httpx.Response(403), "HTTP 403"),
        (httpx.Response(200, content=b"not a workbook"), "不是有效"),
    ]
    for response, expected in cases:
        transport = httpx.MockTransport(lambda request, r=response: r)
        result = download_workbook(SIGNED, tmp_path / f"x{len(expected)}.xlsx", transport)
        assert isinstance(result, str) and expected in result
    assert "http/https" in download_workbook("file:///etc/passwd", tmp_path / "x.xlsx")


def test_with_result_params_keeps_signature_query():
    url = with_result_params(SIGNED, "pm_1.xlsx", "预测性维护分析完成：2 台设备")
    assert "sig=s" in url and "call_id=c1" in url and "tool=pm__predictive_maintenance" in url
    assert "filename=pm_1.xlsx" in url and "summary=" in url
    again = with_result_params(url, "pm_2.xlsx", "新摘要")
    assert again.count("filename=") == 1 and "filename=pm_2.xlsx" in again


def test_post_result_ok():
    seen: dict[str, httpx.Request] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["req"] = request
        return httpx.Response(202, json={"path": "临时空间/后台产出/pm_1.xlsx", "size": 11})

    transport = httpx.MockTransport(handler)
    out = post_result(with_result_params(SIGNED, "pm_1.xlsx", "摘要"), b"bytes", transport)
    assert out == {"path": "临时空间/后台产出/pm_1.xlsx", "size": 11}
    assert seen["req"].headers["content-type"] == "application/octet-stream"


def test_post_result_failures():
    def bad(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403)

    assert "HTTP 403" in post_result(SIGNED, b"bytes", httpx.MockTransport(bad))["error"]
    assert "为空" in post_result(SIGNED, b"", httpx.MockTransport(bad))["error"]
    assert "http/https" in post_result("file:///tmp/x", b"bytes")["error"]


def test_failed_payload_shape():
    assert failed_payload("失败 · 下载失败") == {"status": "failed", "message": "失败 · 下载失败"}
