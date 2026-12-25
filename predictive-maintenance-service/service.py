# -*- coding: utf-8 -*-
"""预测性维护编排：Excel 直链下载 → 同步计算 → 工作簿字节 → 回写 resultUrl。

不依赖 MCP SDK，可脱离 mcp 版本单测；mcp_server.py 只做工具装配。
"""
from __future__ import annotations

import tempfile
import time
import uuid
from pathlib import Path

from file_io import check_http_url, download_workbook, failed_payload, post_result, with_result_params
from output import build_output_sheets, write_excel_bytes
from pipeline import run_full


def _filename() -> str:
    """pm_<毫秒>_<8位随机>.xlsx：同 sid 多次调用不覆盖落盘文件。"""
    return f"pm_{int(time.time() * 1000)}_{uuid.uuid4().hex[:8]}.xlsx"


def run_predictive_maintenance(excel_url: str, result_url: str | None) -> dict:
    """同步跑完整流程；返回成功/失败同形的 dict，失败原因在 message。"""
    err = check_http_url(excel_url)
    if err:
        return failed_payload(f"失败 · {err}")

    with tempfile.TemporaryDirectory(prefix="predictive_maintenance_") as td:
        path = download_workbook(excel_url, Path(td) / "input.xlsx")
        if isinstance(path, str):
            return failed_payload(f"失败 · {path}")
        try:
            result = run_full(str(path))
        except Exception as exc:
            return failed_payload(f"失败 · 预测性维护计算失败：{type(exc).__name__}: {exc}")

    try:
        data = write_excel_bytes(build_output_sheets(result))
    except Exception as exc:
        return failed_payload(f"失败 · 结果工作簿生成失败：{type(exc).__name__}: {exc}")

    metrics = result["metrics"]
    summary = (
        f"预测性维护分析完成：{metrics['设备数']} 台设备，"
        f"最高预警等级 {metrics['最高预警等级']}，"
        f"最短剩余寿命 {metrics['最短RUL区间']} 天"
    )
    filename = _filename()

    if not result_url:
        return failed_payload("失败 · 缺少平台注入的 resultUrl，无法交付 Excel 结果")
    if check_http_url(result_url) is not None:
        return failed_payload("失败 · 回写地址不是有效的 http(s) URL")

    delivered = post_result(with_result_params(result_url, filename, summary), data)
    if "error" in delivered:
        return failed_payload(f"失败 · 分析已完成但结果回写失败：{delivered['error']}")

    return {
        "status": "success",
        "message": summary,
        "filePath": delivered["path"],
        "filePathName": filename,
    }
