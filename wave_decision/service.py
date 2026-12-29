# -*- coding: utf-8 -*-
"""MCP 编排：URL 下载 → 04版决策 → 一份分表 Excel → 回写 resultUrl。"""

from __future__ import annotations

import tempfile
import time
import uuid
from pathlib import Path

from data import read_input, validate
from engine import run_full
from file_io import check_http_url, download_workbook, failed_payload, post_result, with_result_params
from output import RESULT_SHEETS, build_workbook_bytes


def _run_id() -> str:
    return f"wd_{int(time.time() * 1000)}_{uuid.uuid4().hex[:6]}"


def run_wave_decision(excel_url: str, result_url: str | None) -> dict:
    """同步跑完整流程；两个地址最终都必须是 http(s) URL，一份分表 Excel 写入 resultUrl。"""
    for label, value in (("excel_url", excel_url), ("resultUrl", result_url)):
        if not value:
            return failed_payload(f"失败 · 缺少 {label}（须先由平台铸成 http(s) 下载/回写 URL）")
        problem = check_http_url(value)
        if problem:
            return failed_payload(f"失败 · {label} {problem}")

    with tempfile.TemporaryDirectory(prefix="wave_decision_") as td:
        path = download_workbook(excel_url, Path(td) / "input.xlsx")
        if isinstance(path, str):
            return failed_payload(f"失败 · {path.removeprefix('错误：')}")
        try:
            norm = read_input(str(path))
            report = validate(norm)
            result = run_full(norm, report)
        except Exception as exc:
            return failed_payload(f"失败 · 决策计算失败：{type(exc).__name__}: {exc}")

    try:
        name, data = build_workbook_bytes(result)
    except Exception as exc:
        return failed_payload(f"失败 · 结果工作簿生成失败：{type(exc).__name__}: {exc}")

    metrics = result["metrics"]
    summary = (
        f"智能波次决策完成：{metrics['final_wave_count']} 个波次、"
        f"{metrics['command_count']} 条指令、{metrics['eligible_tasks']} 个候选任务；"
        f"1个Excel（{len(RESULT_SHEETS)}张工作表）写入resultUrl"
    )
    run_id = _run_id()
    filename = f"{run_id}_{name}"
    delivered = post_result(with_result_params(result_url, filename, summary), data)
    if "error" in delivered:
        return failed_payload(f"失败 · 决策已完成但结果回写失败：{delivered['error']}")
    files = [{"fileName": filename, "filePath": delivered["path"]}]

    return {
        "status": "success",
        "message": summary,
        "filePath": files[0]["filePath"],
        "filePathName": files[0]["fileName"],
        "files": files,
        "sheetNames": list(RESULT_SHEETS),
    }
