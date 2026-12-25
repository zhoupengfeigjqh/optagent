"""OCR MCP 服务：RapidOCR（PaddleOCR 模型的 ONNX 版）+ FastMCP streamable-http。

对 Agent 暴露 ocr_image 工具：LLM 传 user-data 相对路径，backend 适配层
会把它铸成签名直链（image_url）发过来；本服务按 URL 回源下载后内存识别，
并以标准 JSON 同步返回识别结果。

无共享存储依赖：可本地容器运行，也可远程部署。

分工：回源 URL 校验与受限下载在 ``ocr_core``（不依赖模型，可单测）；
本文件只做 MCP 工具装配与模型推理。
"""
from typing import Annotated

import cv2
import numpy as np
from mcp.server.fastmcp import FastMCP
from pydantic import Field
from rapidocr_onnxruntime import RapidOCR

from ocr_core import (
    check_http_url,
    download,
    failed_result,
    result_json,
    success_result,
)

mcp = FastMCP("ocr", host="0.0.0.0", port=8000)

# 进程级单例：模型常驻内存，避免每次调用重新加载
engine = RapidOCR()


@mcp.tool(title="图片识别")
def ocr_image(
    image: Annotated[
        str,
        Field(
            title="待识别图片",
            description="要识别的图片：填文件空间相对路径（如 临时空间/a.png），backend 会自动铸成下载直链",
        ),
    ],
) -> str:
    """识别图片文字，同步返回标准 JSON 结果。"""
    return result_json(_recognize(image))


def _recognize(image_url: str) -> dict[str, object]:
    """下载 + 识别；返回**标准 JSON 结果**（不抛异常——两条路径都要把它当作工具结果）。

    成功与失败是**同一形状**，只有 ``status`` 不同：失败原因在 ``message``、``text`` 为空串。
    """
    err = check_http_url(image_url)
    if err:
        return failed_result(err)
    data = download(image_url)
    if isinstance(data, str):
        return failed_result(data)
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        return failed_result("错误：无法解码为图片（格式不支持或文件损坏）")
    result, _elapsed = engine(img)
    if not result:
        return failed_result("未识别到文字")
    # result: [[box, text, score], ...]，Agent 只需文本
    return success_result("\n".join(line[1] for line in result))


if __name__ == "__main__":
    mcp.run(transport="streamable-http")
