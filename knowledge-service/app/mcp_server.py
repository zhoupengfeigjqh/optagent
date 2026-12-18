"""MCP 工具（FastMCP，streamable-http，端点 `/mcp`）。

暴露两个工具给数字人 / Agent：
- knowledge_search：跨/指定知识库检索（hybrid 默认、keyword、vector 三种方式）
- knowledge_list  ：列出已有知识库与切片数量

两个工具与 REST `/search` 共用同一个 `MilvusKnowledgeStore` 实例（同进程、同一份模型权重）。
"""
from __future__ import annotations

import logging
from typing import Annotated, Any

from fastmcp import FastMCP
from pydantic import Field

from .milvus_store import MilvusKnowledgeStore

logger = logging.getLogger(__name__)

#: MCP 工具调用时的默认阈值（与 admin-backend config.ts 的默认值一致）
DEFAULT_THRESHOLDS = {"summary": 0.15, "text": 0.10}


def build_mcp(store: MilvusKnowledgeStore) -> FastMCP:
    mcp = FastMCP(
        "knowledge-base",
        instructions=(
            "企业知识库检索服务：回答业务/设备/流程类问题前，先用 knowledge_search 检索知识库，"
            "依据返回的切片正文作答，并注明来源文件。"
        ),
    )

    @mcp.tool(title="知识库检索")
    def knowledge_search(
        query: Annotated[
            str,
            Field(description="检索问题或测试字符，必填。用自然语言描述要找的内容，如「电机过热怎么处理」"),
        ],
        kb_name: Annotated[
            str,
            Field(description="要检索的知识库名称；留空（默认）表示跨全部知识库检索"),
        ] = "",
        mode: Annotated[
            str,
            Field(description="检索方式：hybrid（默认，关键词 BM25 + 向量融合）/ keyword（关键词）/ vector（语义向量）"),
        ] = "hybrid",
        top_k: Annotated[
            int,
            Field(description="返回条数，1~20，默认 5"),
        ] = 5,
    ) -> dict[str, Any]:
        """从知识库中检索与 query 最相关的切片，返回切片正文、摘要、关键词、来源文件与得分。

        返回：{query, kb_name, mode, total_chunks, note, hits:[{file_id, file_name, chunk_index,
        text, summary, keywords, questions, score, keyword_score?, vector_score?, vector_path?}]}
        """
        query_text = (query or "").strip()
        if query_text == "":
            return {"error": "query 不能为空", "hits": []}
        mode_norm = mode if mode in ("keyword", "vector", "hybrid") else "hybrid"
        top_k_norm = max(1, min(20, int(top_k or 5)))
        kb_norm = (kb_name or "").strip()
        try:
            result = store.search(
                kb_name=kb_norm,
                query=query_text,
                mode=mode_norm,
                top_k=top_k_norm,
                thresholds=DEFAULT_THRESHOLDS,
            )
        except Exception as exc:  # noqa: BLE001 —— 工具返回错误说明而不是把异常抛给模型
            logger.exception("knowledge_search 失败")
            return {"error": f"{type(exc).__name__}: {exc}", "hits": []}
        return {
            "query": query_text,
            "kb_name": kb_norm,
            "mode": mode_norm,
            "total_chunks": result.get("total_chunks", 0),
            "note": result.get("note", ""),
            "hits": result.get("hits", []),
        }

    @mcp.tool(title="知识库列表")
    def knowledge_list() -> dict[str, Any]:
        """列出当前已有知识库名称与各自切片数量（用于确认 kb_name 参数怎么填）。"""
        try:
            return {"items": store.list_kbs()}
        except Exception as exc:  # noqa: BLE001
            logger.exception("knowledge_list 失败")
            return {"error": f"{type(exc).__name__}: {exc}", "items": []}

    return mcp
