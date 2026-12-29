# -*- coding: utf-8 -*-
"""智能波次决策 MCP 服务（streamable-http）：工具装配层，编排逻辑在 service.py。

一次工具调用的完整语义：
  输入 Excel 文件空间相对路径（平台经 file_args 铸成签名下载直链）
  → 服务内同步完成：下载 → 校验七个 sheet → 门禁 → 预切分 → 排序 → 拥堵调控
  → 把一份分表 Excel 字节 POST 回平台注入的 resultUrl（一次 POST）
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
            title="输入工作簿",
            description=(
                "输入工作簿 xlsx 的文件空间相对路径（如 数据准备/波次数据/智能波次决策_输入_全场景走查.xlsx），"
                "平台会自动铸成下载直链；请勿自行填写 http 地址。工作簿须含出库订单、硬件任务、库位库区、"
                "设备工位状态、策略配置、拥堵事件、门禁证据七个 sheet"
            ),
        ),
    ],
    resultUrl: Annotated[
        str | None,
        Field(
            title="结果回写地址",
            description="产出回写地址。由运行平台自动注入，请勿自行填写；计算完成后一份分表 Excel 回写至此",
        ),
    ] = None,
) -> dict:
    """读取输入工作簿，完成04版波次决策，将一份分表 Excel 回写到 resultUrl，返回摘要与 filePath 入口。"""
    return run_wave_decision(excel_url, resultUrl)


if __name__ == "__main__":
    mcp.run(transport="streamable-http")
