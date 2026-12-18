"""knowledge-service 请求体模型（字段与 admin-backend 的调用契约一一对应，见部署文档 §4）。"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator

SearchMode = Literal["keyword", "vector", "hybrid"]


class Thresholds(BaseModel):
    """向量检索相似度阈值（BGE-M3 余弦相似度）：摘要路径 / 切片正文路径分别配置。"""

    summary: float = Field(default=0.15, ge=0.0, le=1.0)
    text: float = Field(default=0.10, ge=0.0, le=1.0)


class SearchRequest(BaseModel):
    kb_name: str = Field(default="", description="知识库名称；留空 = 跨全部知识库检索")
    query: str = Field(min_length=1, max_length=1000)
    mode: SearchMode = "hybrid"
    top_k: int = Field(default=5, ge=1, le=50)
    thresholds: Thresholds = Field(default_factory=Thresholds)

    @field_validator("kb_name")
    @classmethod
    def _strip_kb(cls, value: str) -> str:
        return value.strip()

    @field_validator("query")
    @classmethod
    def _strip_query(cls, value: str) -> str:
        value = value.strip()
        if value == "":
            raise ValueError("query 不能为空")
        return value


class IngestChunk(BaseModel):
    index: int = Field(ge=0)
    text: str = Field(min_length=1)
    tokens: int = 0
    summary: str = ""
    keywords: list[str] = Field(default_factory=list)
    questions: list[str] = Field(default_factory=list)


class IngestRequest(BaseModel):
    kb_name: str = Field(min_length=1, max_length=128)
    file_id: str = Field(min_length=1, max_length=128)
    file_name: str = Field(min_length=1, max_length=256)
    chunks: list[IngestChunk] = Field(min_length=1)


class DeleteRequest(BaseModel):
    kb_name: str = Field(min_length=1, max_length=128)
    file_id: str | None = Field(default=None, max_length=128)


class EmbedRequest(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=256)


class ParseRequest(BaseModel):
    file_name: str = ""
    ext: str = ""
    content_base64: str = Field(min_length=1)
