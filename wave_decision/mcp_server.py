# -*- coding: utf-8 -*-
"""wave MCP 服务（streamable-http）：工具装配层，编排逻辑在 service.py。

一次工具调用的完整语义：
  输入 Excel 文件空间相对路径（平台经 file_args 铸成签名下载直链）
  → 服务内同步完成：下载 → 校验 → 预切分 → 排序 → 拥堵调控 → 组装
  → 把结果工作簿字节 POST 回平台注入的 resultUrl（一次 POST）
  → 同步返回摘要 + filePath 入口。

无后台线程、无受理 JSON；同步返回与回写内容的成败形状一致（status 只有 success / failed）。
"""
from __future__ import annotations

import os
from typing import Annotated

from mcp.server.fastmcp import FastMCP
from pydantic import Field

from service import run_wave_decision

mcp = FastMCP(
    "wave",
    host=os.getenv("MCP_HOST", "0.0.0.0"),
    port=int(os.getenv("MCP_PORT", "8000")),
    stateless_http=True,
    json_response=True,
)


@mcp.tool(title="智能波次决策")
def wave_decision(
    excel_url: Annotated[
        str,
        Field(
            description=(
                "输入 Excel：填文件空间相对路径（如 临时空间/智能波次决策_输入.xlsx），"
                "平台自动铸成下载直链。工作簿须含出库订单、硬件任务、库位库区、设备工位状态、"
                "策略配置、拥堵事件六个 sheet。"
            )
        ),
    ],
    resultUrl: Annotated[
        str | None,
        Field(description="结果回写地址，由运行平台自动注入，模型留空；计算完成后 Excel 结果回写至此。"),
    ] = None,
) -> dict:
    """同步完成智能波次决策，把 Excel 结果注入 resultUrl，返回摘要与 filePath 入口。"""
    return run_wave_decision(excel_url, resultUrl)


if __name__ == "__main__":
    mcp.run(transport="streamable-http")
