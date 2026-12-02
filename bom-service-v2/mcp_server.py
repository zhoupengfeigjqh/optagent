import logging
import os
from typing import Annotated, Literal

from mcp.server.fastmcp import FastMCP
from pydantic import Field

from file_space import checked_url
from job_queue import JobQueue, log
from merge_job import new_job_id, run_merge_job

mcp = FastMCP("bom", host=os.getenv("MCP_HOST", "127.0.0.1"), port=int(os.getenv("MCP_PORT", "8000")),
              stateless_http=True, json_response=True)
# Signed file-space URLs contain short-lived credentials in their query.
logging.getLogger("httpx").setLevel(logging.WARNING)
jobs = JobQueue()
Master = Annotated[str, Field(description="主 BOM 文件空间相对路径，由平台 file_args 转成签名 URL。")]
ChildrenZip = Annotated[str, Field(description="子 BOM ZIP 文件空间相对路径，包内保留物料编号文件名；由平台 file_args 转成签名 URL。")]


@mcp.tool(title="合并 BOM")
async def bom_merge(master_path: Master,
                    children_zip_path: ChildrenZip,
                    aliases: dict[str, str] | None = None,
                    confirmed_columns: Annotated[dict[str, dict[str, str | None]] | None,
                                                 Field(description="用户明确选择后再传。按子文件名提供列字母映射，如 PART.xls 中 B 到 C；null 表示跳过非关键列")] = None,
                    exclude: list[str] | None = None, mapping_mode: Literal["columns", "model"] = "columns",
                    language: str = "en",
                    resultUrl: Annotated[str | None, Field(description="运行平台自动注入的产物回写地址，模型留空")] = None) -> dict:
    """提交主 BOM 和子 BOM ZIP，立即返回受理（含 job_id），合并在服务后台进行。

    完成后结果出现在平台「后台记录」里，并可在后续对话中读取，**无需重复提交**。
    交付物是一个 XLSX：合并后的总 BOM 与合并过程中的全部问题（含待确认列）都在同一个工作簿里。
    若问题清单里有待确认列，先向用户展示来源列、候选目标列和原因；收到选择后用相同输入
    再次调用本工具，并在 confirmed_columns 中提交经用户确认的映射。
    """
    if not resultUrl:
        raise ValueError("缺少平台注入的 resultUrl，无法交付合并结果")
    checked_url(resultUrl)
    job_id = new_job_id()
    jobs.submit(job_id, lambda: run_merge_job(
        job_id=job_id, master_path=master_path, children_zip_path=children_zip_path,
        aliases=aliases, confirmed_columns=confirmed_columns, exclude=exclude,
        mapping_mode=mapping_mode, language=language, result_url=resultUrl))
    log("bom.job.accepted", job_id=job_id, queued=jobs.qsize())
    return {
        "job_id": job_id,
        "status": "accepted",
        "message": "已受理，正在后台合并；完成后结果出现在后台记录里，无需重复提交。",
    }


if __name__ == "__main__":
    mcp.run(transport="streamable-http")
