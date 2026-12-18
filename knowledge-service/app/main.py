"""knowledge-service 入口：FastAPI（REST）+ FastMCP（streamable-http，`/mcp`）同进程。

接口一览（详见《知识库服务部署文档.md》）：
  GET  /health  服务状态（模型 / Milvus）
  POST /search  检索 {kb_name, query, mode, top_k, thresholds}
  POST /ingest  切片向量入库 {kb_name, file_id, file_name, chunks[...]}
  POST /delete  删除向量 {kb_name, file_id?}
  POST /embed   文本 → BGE-M3 稠密向量 {texts[]}
  POST /parse   外部解析 {file_name, ext, content_base64} → {text, parser}
  *    /mcp     MCP 工具（streamable-http）：knowledge_search / knowledge_list
"""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from .config import Settings
from .embedder import BgeM3Embedder, Embedder
from .mcp_server import build_mcp
from .milvus_store import MilvusKnowledgeStore, MilvusUnavailableError
from .parser import ParseError, decode_base64, parse_document
from .schemas import DeleteRequest, EmbedRequest, IngestRequest, ParseRequest, SearchRequest

logger = logging.getLogger("knowledge-service")


def _configure_logging(level: str) -> None:
    logging.basicConfig(
        level=getattr(logging, str(level).upper(), logging.INFO),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )


def create_app(settings: Settings | None = None, store: MilvusKnowledgeStore | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    if store is None:
        embedder: Embedder = BgeM3Embedder(settings)
        store = MilvusKnowledgeStore(settings, embedder)

    mcp = build_mcp(store)
    # FastMCP 的 streamable-http 子应用（内部路由为 /mcp）
    mcp_app = mcp.http_app(path="/mcp")

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        store.startup()
        async with mcp_app.lifespan(mcp_app):
            yield
        store.close()

    app = FastAPI(title="knowledge-service", version="1.0.0", lifespan=lifespan)
    app.state.settings = settings
    app.state.store = store

    @app.exception_handler(MilvusUnavailableError)
    async def _milvus_down(_request: Request, exc: MilvusUnavailableError) -> JSONResponse:
        return JSONResponse(status_code=503, content={"detail": f"Milvus 不可用：{exc}"})

    @app.exception_handler(ParseError)
    async def _parse_error(_request: Request, exc: ParseError) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content={"detail": str(exc)})

    # 说明：以下路由函数都是同步 def —— FastAPI 会放进线程池执行，不阻塞事件循环
    # （BGE-M3 编码是 CPU 密集的阻塞调用，放进 async def 会把整个服务卡住）。

    @app.get("/")
    def root() -> dict[str, Any]:
        return {
            "service": "knowledge-service",
            "endpoints": ["/health", "/search", "/ingest", "/delete", "/embed", "/parse", "/mcp"],
        }

    @app.get("/health")
    def health() -> dict[str, Any]:
        milvus: dict[str, Any] = {
            "uri": settings.milvus_uri,
            "collection": settings.collection,
            "connected": False,
            "total_chunks": None,
        }
        status = "ok"
        try:
            milvus["total_chunks"] = store.count(None)
            milvus["connected"] = True
        except Exception as exc:  # noqa: BLE001
            status = "degraded"
            milvus["error"] = f"{type(exc).__name__}: {exc}"
        return {
            "status": status,
            "model": {
                "name": settings.model_name,
                "path": settings.model_path,
                "device": settings.model_device,
                "loaded": bool(getattr(store.embedder, "loaded", False)),
                "dim": store.embedder.dim,
            },
            "milvus": milvus,
        }

    @app.post("/search")
    def search(body: SearchRequest) -> dict[str, Any]:
        return store.search(
            kb_name=body.kb_name,
            query=body.query,
            mode=body.mode,
            top_k=body.top_k,
            thresholds=body.thresholds.model_dump(),
        )

    @app.post("/ingest")
    def ingest(body: IngestRequest) -> dict[str, Any]:
        kb_name = body.kb_name.strip()
        inserted = store.ingest(
            kb_name=kb_name,
            file_id=body.file_id,
            file_name=body.file_name,
            chunks=body.chunks,
        )
        return {"kb_name": kb_name, "file_id": body.file_id, "inserted": inserted}

    @app.post("/delete")
    def delete(body: DeleteRequest) -> dict[str, Any]:
        kb_name = body.kb_name.strip()
        deleted = store.delete(kb_name=kb_name, file_id=body.file_id)
        return {"kb_name": kb_name, "file_id": body.file_id, "deleted": deleted}

    @app.post("/embed")
    def embed(body: EmbedRequest) -> dict[str, Any]:
        vectors = store.embedder.encode_dense(body.texts)
        return {
            "model": settings.model_path or settings.model_name,
            "dim": len(vectors[0]) if vectors else store.embedder.dim,
            "vectors": vectors,
        }

    @app.post("/parse")
    def parse(body: ParseRequest) -> dict[str, Any]:
        data = decode_base64(body.content_base64)
        return parse_document(body.file_name, body.ext, data, enable_ocr=settings.enable_ocr)

    # MCP 子应用挂在最后：先匹配上面已注册的 API 路由，其余未命中路径（含 /mcp）交给 FastMCP
    app.mount("/", mcp_app)
    return app


app = create_app()


def main() -> None:
    import uvicorn

    settings = Settings.from_env()
    _configure_logging(settings.log_level)
    uvicorn.run("app.main:app", host=settings.host, port=settings.port, log_level=settings.log_level)


if __name__ == "__main__":
    main()
