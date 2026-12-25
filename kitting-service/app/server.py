"""无状态 Streamable HTTP MCP 服务：kitting_preparation。

模型侧填文件空间相对路径，平台按 file_args 铸成签名直链；服务下载后同步计算，
返回四类明细；有 resultUrl 时把四表工作簿回写平台，并把响应 path 作为顶层
filePath / filePathName 返回（聊天里直接出现可点入口）。回写失败只写
delivery_note，不连累已经算好的业务结果。不下发 WMS 指令。
"""
import json
import os
import secrets
import time
from threading import BoundedSemaphore
from typing import Annotated

import anyio
import uvicorn
from mcp.server.fastmcp import FastMCP
from mcp.types import CallToolResult, TextContent, ToolAnnotations
from pydantic import Field
from starlette.responses import JSONResponse

from adapter import Output, compute_excel
from common import settings
from excel_io import workbook_bytes
from file_space import check_http_url, deliver, source_name, valid_result_url

mcp = FastMCP("kitting-mcp", host="0.0.0.0", port=8000, stateless_http=True,
              json_response=True, streamable_http_path="/mcp",
              instructions="传入备料表/库存表的文件空间相对路径，返回四类齐套明细；"
                           "有 resultUrl 时回写四表 xlsx 并给出 filePath。不下发指令。")
read_only = ToolAnnotations(readOnlyHint=True, destructiveHint=False,
                            idempotentHint=True, openWorldHint=False)
token = os.getenv("MCP_TOKEN", "").strip()
allowed_origins = set(filter(None, os.getenv("MCP_ALLOWED_ORIGINS", "").split(",")))
Days = Annotated[int, Field(ge=1, description="从起始日开始的连续天数，含起始日")]
ToolResult = Annotated[CallToolResult, Output]
_GATE = BoundedSemaphore(max(1, int(os.getenv("KITTING_MAX_CONCURRENT", "4"))))
_QUEUE_TIMEOUT_S = float(os.getenv("KITTING_QUEUE_TIMEOUT_S", "10"))


def tool_result(payload: dict) -> CallToolResult:
    text = json.dumps(payload, ensure_ascii=False)
    return CallToolResult(
        content=[TextContent(type="text", text=text)],
        structuredContent=payload,
    )


@mcp.tool(title="齐套理货", annotations=read_only)
async def kitting_preparation(
    workbook_path: Annotated[
        str,
        Field(
            title="生产订单备料表",
            description="生产订单备料 xlsx 的文件空间相对路径（如 临时空间/备料.xlsx），"
                        "平台会自动铸成下载直链；请勿自行填写 http 地址。单文件时须同时含“库存”工作表",
        ),
    ],
    inventory_path: Annotated[
        str,
        Field(
            title="库存表",
            description="库存 xlsx 的文件空间相对路径（如 临时空间/库存.xlsx），"
                        "平台会自动铸成下载直链；请勿自行填写 http 地址。必填",
        ),
    ],
    start_date: Annotated[
        str | None,
        Field(title="起始日", description="YYYY-MM-DD；缺省使用参数配置的 2027-01-01"),
    ] = None,
    days: Days | None = None,
    resultUrl: Annotated[
        str,
        Field(
            title="结果回写地址",
            description="产出回写地址。由运行环境自动注入，请勿自行填写；"
                        "留空（默认）时只返回四表结果、不交付 xlsx",
        ),
    ] = "",
) -> ToolResult:
    """同步分析备料与库存，返回四类明细：齐套缺口清单、同订单专用件共现关系表、WMS库存理货任务、带优先级的理货任务清单；有回写地址时额外交付含这四张表的 xlsx。"""
    if not _GATE.acquire(timeout=_QUEUE_TIMEOUT_S):
        raise ValueError(
            f"当前齐套分析请求已满，排队超过 {_QUEUE_TIMEOUT_S:g} 秒，请稍后重试"
        )
    try:
        book_url = check_http_url("workbook_path", workbook_path)
        inv_url = check_http_url("inventory_path", inventory_path)
        records = await anyio.to_thread.run_sync(compute_excel, book_url, inv_url, start_date, days)
        result: dict = dict(records)

        put_url = valid_result_url(resultUrl)
        if not put_url:
            return tool_result(result)

        workbook = await anyio.to_thread.run_sync(workbook_bytes, records)
        filename = f"{source_name(book_url)}_{time.strftime('%Y%m%d_%H%M%S')}_{secrets.token_hex(2)}.xlsx"
        summary = (f"齐套分析完成：缺口 {len(records['齐套缺口清单'])} 行，"
                   f"理货任务 {len(records['WMS库存理货任务'])} 条")[:200]
        path, err = await anyio.to_thread.run_sync(deliver, put_url, filename, workbook, summary)
        if path:
            result.update({"filePath": path, "filePathName": filename})
        else:
            result["delivery_note"] = f"四表工作簿未交付：{err}"
        return tool_result(result)
    finally:
        _GATE.release()


@mcp.custom_route("/healthz", methods=["GET"])
async def health(_request):
    return JSONResponse({"status": "ok", "service": "kitting-mcp", "version": "3.1.0"})


inner = mcp.streamable_http_app()


async def app(scope, receive, send):
    if scope["type"] != "http" or scope["path"] == "/healthz":
        return await inner(scope, receive, send)
    headers = dict(scope["headers"])
    origin = headers.get(b"origin", b"").decode("latin1")
    if origin and origin not in allowed_origins:
        return await JSONResponse({"error": "Origin forbidden"}, 403)(scope, receive, send)
    if token and not secrets.compare_digest(headers.get(b"authorization", b""), b"Bearer " + token.encode()):
        return await JSONResponse({"error": "Unauthorized"}, 401,
                                  headers={"WWW-Authenticate": "Bearer"})(scope, receive, send)
    if scope["method"] == "POST":
        body = bytearray()
        while True:
            event = await receive()
            if event["type"] == "http.disconnect":
                return
            body.extend(event.get("body", b""))
            if len(body) > 8 * 1024 * 1024:
                return await JSONResponse({"error": "request too large"}, 413)(scope, receive, send)
            if not event.get("more_body", False):
                break
        delivered = False

        async def replay_body():
            nonlocal delivered
            if delivered:
                return await receive()
            delivered = True
            return {"type": "http.request", "body": bytes(body), "more_body": False}
        return await inner(scope, replay_body, send)
    return await inner(scope, receive, send)


if __name__ == "__main__":
    if os.getenv("MCP_BIND", "127.0.0.1") != "127.0.0.1" and not token:
        raise SystemExit("非本机绑定必须配置 MCP_TOKEN")
    settings()  # 启动前检查配置文件可读
    uvicorn.run(app, host="0.0.0.0", port=8000, access_log=False, limit_concurrency=16)
