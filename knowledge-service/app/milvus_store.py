"""Milvus 读写与检索：单 collection `kb_chunks`。

字段设计（详见《知识库服务部署文档.md》）：
- 标量：kb_name / file_id / file_name / chunk_index / text / summary / keywords[] / questions[]
- dense_text    ← BGE-M3 对「切片正文」编码（1024 维，COSINE）
- dense_summary ← BGE-M3 对「切片摘要」编码（1024 维，COSINE；摘要为空时用正文兜底，字段不留空）
- sparse        ← Milvus 2.5+ 内置 BM25 Function 从 text 自动生成（chinese 分词器）；
                  查询时 `data=[查询原文]` 即可，不用自己算稀疏向量

三种检索（与 admin-backend 本地兜底引擎同一套口径）：
- keyword：sparse 字段 BM25，只保留得分 > 0
- vector ：dense_summary（按 thresholds.summary 过滤）∪ dense_text（按 thresholds.text 过滤），
            同一切片命中去重，摘要路径优先于切片路径
- hybrid ：两路候选各取 `max(top_k*3, 20)`，RRF(k=60) 融合
"""
from __future__ import annotations

import logging
import threading
from typing import Any, Sequence

from .config import Settings
from .embedder import Embedder

logger = logging.getLogger(__name__)

RRF_K = 60

OUTPUT_FIELDS = [
    "kb_name",
    "file_id",
    "file_name",
    "chunk_index",
    "text",
    "summary",
    "keywords",
    "questions",
]

# 入库字段护栏（Milvus VARCHAR 上限 65535；单条脏数据不应让整批入库失败）
MAX_TEXT_CHARS = 60000
MAX_SUMMARY_CHARS = 1000
MAX_KEYWORD_CHARS = 200
MAX_QUESTION_CHARS = 500
MAX_KEYWORDS = 16
MAX_QUESTIONS = 16


class MilvusUnavailableError(RuntimeError):
    """Milvus 连不上 / collection 初始化失败（route 层映射为 HTTP 503）。"""


# ---------- 纯函数（无 pymilvus 依赖，可直接单测） ----------


def escape_expr(value: str) -> str:
    """Milvus 过滤表达式里的字符串字面量转义。"""
    return str(value).replace("\\", "\\\\").replace('"', '\\"')


def kb_filter(kb_name: str) -> str:
    return f'kb_name == "{escape_expr(kb_name)}"'


def file_filter(kb_name: str, file_id: str) -> str:
    return f'{kb_filter(kb_name)} and file_id == "{escape_expr(file_id)}"'


def normalize_text(text: str) -> str:
    cleaned = str(text or "").strip()
    return cleaned[:MAX_TEXT_CHARS]


def normalize_summary(summary: str, text: str) -> str:
    """摘要为空时用正文前 80 字兜底：保证 dense_summary 字段永远有内容可编码。"""
    cleaned = str(summary or "").strip()
    if cleaned == "":
        cleaned = " ".join(str(text or "").split())[:80]
    return cleaned[:MAX_SUMMARY_CHARS]


def normalize_list(items: Sequence[str] | None, max_items: int, max_chars: int) -> list[str]:
    out: list[str] = []
    for item in items or []:
        value = str(item).strip()
        if value == "":
            continue
        out.append(value[:max_chars])
        if len(out) >= max_items:
            break
    return out


def hit_from_entity(entity: dict[str, Any], score: float) -> dict[str, Any]:
    """Milvus 返回的 entity → admin-backend 契约中的 hit 结构（不带得分字段）。"""
    keywords = entity.get("keywords") or []
    questions = entity.get("questions") or []
    try:
        chunk_index = int(entity.get("chunk_index", 0) or 0)
    except (TypeError, ValueError):
        chunk_index = 0
    return {
        "file_id": str(entity.get("file_id", "")),
        "file_name": str(entity.get("file_name", "")),
        "chunk_index": chunk_index,
        "text": str(entity.get("text", "")),
        "summary": str(entity.get("summary", "")),
        "keywords": [str(k) for k in keywords] if isinstance(keywords, (list, tuple)) else [],
        "questions": [str(q) for q in questions] if isinstance(questions, (list, tuple)) else [],
        "score": round(float(score), 6),
    }


def _hit_key(hit: dict[str, Any]) -> tuple[str, int]:
    return (str(hit.get("file_id", "")), int(hit.get("chunk_index", 0) or 0))


def rrf_fuse(
    keyword_hits: Sequence[dict[str, Any]],
    vector_hits: Sequence[dict[str, Any]],
    *,
    top_k: int,
    k: int = RRF_K,
) -> list[dict[str, Any]]:
    """RRF 融合两路排序结果：`score = Σ 1/(k + rank)`，rank 从 1 起（与 Node 侧口径一致）。"""
    fused: dict[tuple[str, int], dict[str, Any]] = {}
    rrf: dict[tuple[str, int], float] = {}
    for rank, item in enumerate(keyword_hits, start=1):
        key = _hit_key(item)
        entry = fused.setdefault(key, {**item, "score": 0.0})
        entry["keyword_score"] = item.get("keyword_score", item.get("score", 0.0))
        rrf[key] = rrf.get(key, 0.0) + 1.0 / (k + rank)
    for rank, item in enumerate(vector_hits, start=1):
        key = _hit_key(item)
        entry = fused.setdefault(key, {**item, "score": 0.0})
        entry["vector_score"] = item.get("vector_score", item.get("score", 0.0))
        entry["vector_path"] = item.get("vector_path", "chunk")
        rrf[key] = rrf.get(key, 0.0) + 1.0 / (k + rank)

    hits: list[dict[str, Any]] = []
    for key, entry in fused.items():
        entry["score"] = round(rrf[key], 6)
        hits.append(entry)
    hits.sort(key=lambda h: (-h["score"], int(h.get("chunk_index", 0) or 0)))
    return hits[:top_k]


def merge_vector_hits(
    summary_raw: Sequence[dict[str, Any]],
    text_raw: Sequence[dict[str, Any]],
    thresholds: dict[str, float],
) -> list[dict[str, Any]]:
    """向量检索双路合并：先正文路径、后摘要路径（摘要优先），按阈值过滤并去重。

    `summary_raw` / `text_raw` 每项形如 `{"score": float, "entity": {...}}`（Milvus 原始返回归一后）。
    """
    summary_thr = float(thresholds.get("summary", 0.15))
    text_thr = float(thresholds.get("text", 0.10))
    merged: dict[tuple[str, int], dict[str, Any]] = {}

    for raw in text_raw:  # 切片正文路径
        score = float(raw.get("score", 0.0))
        if score <= 0 or score < text_thr:
            continue
        hit = hit_from_entity(raw.get("entity", {}), score)
        hit["vector_score"] = round(score, 4)
        hit["score"] = round(score, 4)
        hit["vector_path"] = "chunk"
        merged[_hit_key(hit)] = hit

    for raw in summary_raw:  # 摘要路径（优先：同一切片记 summary，得分取两者较高）
        score = float(raw.get("score", 0.0))
        if score <= 0 or score < summary_thr:
            continue
        entity = raw.get("entity", {})
        key = (str(entity.get("file_id", "")), int(entity.get("chunk_index", 0) or 0))
        prev = merged.get(key)
        hit = prev if prev is not None else hit_from_entity(entity, score)
        best = max(score, float(prev.get("vector_score", 0.0))) if prev is not None else score
        hit["vector_score"] = round(best, 4)
        hit["score"] = round(best, 4)
        hit["vector_path"] = "summary"
        merged[key] = hit

    hits = list(merged.values())
    hits.sort(key=lambda h: (-float(h.get("vector_score", 0.0)), int(h.get("chunk_index", 0) or 0)))
    return hits


# ---------- Milvus 存储 ----------


class MilvusKnowledgeStore:
    def __init__(self, settings: Settings, embedder: Embedder, client: Any | None = None) -> None:
        self._settings = settings
        self.embedder = embedder
        self._client = client
        self._ready = False
        self._lock = threading.Lock()

    # ---------- 生命周期 ----------

    def startup(self) -> None:
        """进程启动调用：预加载模型 + 连 Milvus 建表；任何一步失败只记日志，首个请求会重试。"""
        if self._settings.model_preload:
            try:
                self.embedder.load()
            except Exception:  # noqa: BLE001 —— 启动阶段不因模型下载失败直接退出
                logger.exception("BGE-M3 预加载失败：首次请求时会重试（请检查模型路径 / 网络 / HF_ENDPOINT）")
        try:
            self.connect()
        except Exception:  # noqa: BLE001
            logger.exception("Milvus 初始化失败：将在首次请求时重试（请检查 milvus 容器是否已就绪）")

    def connect(self) -> Any:
        with self._lock:
            if self._client is None:
                try:
                    from pymilvus import MilvusClient

                    self._client = MilvusClient(
                        uri=self._settings.milvus_uri,
                        token=self._settings.milvus_token,
                        timeout=10,
                    )
                except Exception as exc:  # noqa: BLE001
                    raise MilvusUnavailableError(f"连接 {self._settings.milvus_uri} 失败：{exc}") from exc
            try:
                self._ensure_collection_locked()
            except Exception as exc:  # noqa: BLE001
                raise MilvusUnavailableError(f"初始化 collection 「{self._settings.collection}」失败：{exc}") from exc
            self._ready = True
        return self._client

    def close(self) -> None:
        with self._lock:
            if self._client is not None:
                try:
                    self._client.close()
                except Exception:  # noqa: BLE001
                    pass
            self._client = None
            self._ready = False

    @property
    def client(self) -> Any:
        if self._ready and self._client is not None:
            return self._client
        return self.connect()

    def _ensure_collection_locked(self) -> None:
        client = self._client
        name = self._settings.collection
        if client.has_collection(collection_name=name):
            client.load_collection(collection_name=name)
            return

        from pymilvus import DataType, Function, FunctionType

        schema = client.create_schema(auto_id=True, enable_dynamic_field=False)
        schema.add_field(field_name="id", datatype=DataType.INT64, is_primary=True, auto_id=True)
        schema.add_field(field_name="kb_name", datatype=DataType.VARCHAR, max_length=256)
        schema.add_field(field_name="file_id", datatype=DataType.VARCHAR, max_length=128)
        schema.add_field(field_name="file_name", datatype=DataType.VARCHAR, max_length=512)
        schema.add_field(field_name="chunk_index", datatype=DataType.INT64)
        # text 开启中文分析器：BM25 通过下面的 Function 自动从 text 生成 sparse 字段
        schema.add_field(
            field_name="text",
            datatype=DataType.VARCHAR,
            max_length=65535,
            enable_analyzer=True,
            analyzer_params={"type": "chinese"},
            enable_match=True,
        )
        schema.add_field(field_name="summary", datatype=DataType.VARCHAR, max_length=2048)
        schema.add_field(
            field_name="keywords",
            datatype=DataType.ARRAY,
            element_type=DataType.VARCHAR,
            max_capacity=MAX_KEYWORDS,
            max_length=MAX_KEYWORD_CHARS,
        )
        schema.add_field(
            field_name="questions",
            datatype=DataType.ARRAY,
            element_type=DataType.VARCHAR,
            max_capacity=MAX_QUESTIONS,
            max_length=MAX_QUESTION_CHARS,
        )
        schema.add_field(field_name="dense_text", datatype=DataType.FLOAT_VECTOR, dim=self.embedder.dim)
        schema.add_field(field_name="dense_summary", datatype=DataType.FLOAT_VECTOR, dim=self.embedder.dim)
        schema.add_field(field_name="sparse", datatype=DataType.SPARSE_FLOAT_VECTOR)
        schema.add_function(
            Function(
                name="text_bm25",
                function_type=FunctionType.BM25,
                input_field_names=["text"],
                output_field_names=["sparse"],
            )
        )

        index_params = client.prepare_index_params()
        for field_name in ("dense_text", "dense_summary"):
            index_params.add_index(
                field_name=field_name,
                index_type="HNSW",
                metric_type="COSINE",
                params={"M": 16, "efConstruction": 200},
            )
        index_params.add_index(
            field_name="sparse",
            index_type="SPARSE_INVERTED_INDEX",
            metric_type="BM25",
            params={"inverted_index_algo": "DAAT_MAXSCORE", "bm25_k1": 1.5, "bm25_b": 0.75},
        )
        client.create_collection(
            collection_name=name,
            schema=schema,
            index_params=index_params,
            consistency_level="Strong",
        )
        logger.info("已创建 Milvus collection「%s」（dim=%s）", name, self.embedder.dim)

    # ---------- 写入 / 删除 ----------

    def ingest(self, *, kb_name: str, file_id: str, file_name: str, chunks: Sequence[Any]) -> int:
        client = self.client
        texts = [normalize_text(getattr(chunk, "text", "")) for chunk in chunks]
        summaries = [
            normalize_summary(getattr(chunk, "summary", ""), text) for chunk, text in zip(chunks, texts)
        ]
        dense_text = self.embedder.encode_dense(texts)
        dense_summary = self.embedder.encode_dense(summaries)
        rows: list[dict[str, Any]] = []
        for i, chunk in enumerate(chunks):
            rows.append(
                {
                    "kb_name": kb_name,
                    "file_id": file_id,
                    "file_name": str(file_name)[:512],
                    "chunk_index": int(getattr(chunk, "index", i)),
                    "text": texts[i],
                    "summary": summaries[i],
                    "keywords": normalize_list(getattr(chunk, "keywords", []), MAX_KEYWORDS, MAX_KEYWORD_CHARS),
                    "questions": normalize_list(getattr(chunk, "questions", []), MAX_QUESTIONS, MAX_QUESTION_CHARS),
                    "dense_text": dense_text[i],
                    "dense_summary": dense_summary[i],
                }
            )
        # 先删后插：同一文件重新切片保持幂等
        self.delete(kb_name=kb_name, file_id=file_id)
        result = client.insert(collection_name=self._settings.collection, data=rows)
        inserted = len(rows)
        if isinstance(result, dict):
            inserted = int(result.get("insert_count", len(rows)))
        logger.info("向量入库完成：kb=%s file=%s chunks=%s", kb_name, file_id, inserted)
        return inserted

    def delete(self, *, kb_name: str, file_id: str | None = None) -> int:
        client = self.client
        expr = file_filter(kb_name, file_id) if file_id else kb_filter(kb_name)
        result = client.delete(collection_name=self._settings.collection, filter=expr)
        deleted = int(result.get("delete_count", 0)) if isinstance(result, dict) else 0
        logger.info("向量删除完成：kb=%s file=%s deleted=%s", kb_name, file_id or "*", deleted)
        return deleted

    # ---------- 元信息 ----------

    def count(self, kb_name: str | None = None) -> int:
        client = self.client
        expr = kb_filter(kb_name) if kb_name else ""
        rows = client.query(collection_name=self._settings.collection, filter=expr, output_fields=["count(*)"])
        if rows and isinstance(rows[0], dict):
            return int(rows[0].get("count(*)", 0) or 0)
        return 0

    def list_kbs(self) -> list[dict[str, Any]]:
        client = self.client
        counts: dict[str, int] = {}
        try:
            iterator = client.query_iterator(
                collection_name=self._settings.collection,
                batch_size=1000,
                filter="",
                output_fields=["kb_name"],
            )
            try:
                while True:
                    batch = iterator.next()
                    if not batch:
                        break
                    for row in batch:
                        name = str(row.get("kb_name", ""))
                        if name:
                            counts[name] = counts.get(name, 0) + 1
            finally:
                iterator.close()
        except Exception as exc:  # noqa: BLE001 —— 旧 SDK 无 query_iterator 时退回单次 query
            logger.warning("query_iterator 不可用（%s），退回单次 query 统计（上限 16384 条）", exc)
            rows = client.query(
                collection_name=self._settings.collection,
                filter="",
                output_fields=["kb_name"],
                limit=16384,
            )
            for row in rows:
                name = str(row.get("kb_name", ""))
                if name:
                    counts[name] = counts.get(name, 0) + 1
        return [{"kb_name": k, "chunk_count": v} for k, v in sorted(counts.items())]

    # ---------- 检索 ----------

    def _search_raw(
        self,
        anns_field: str,
        data: list[Any],
        expr: str,
        limit: int,
        search_params: dict[str, Any],
    ) -> list[dict[str, Any]]:
        """调 Milvus search 并归一成 `[{"score": distance, "entity": {...}}]`。"""
        client = self.client
        kwargs: dict[str, Any] = {
            "collection_name": self._settings.collection,
            "data": data,
            "anns_field": anns_field,
            "limit": limit,
            "output_fields": OUTPUT_FIELDS,
            "search_params": search_params,
        }
        if expr:
            kwargs["filter"] = expr
        result = client.search(**kwargs)
        raw_hits = result[0] if result else []
        out: list[dict[str, Any]] = []
        for item in raw_hits:
            if isinstance(item, dict):
                score = float(item.get("distance", item.get("score", 0.0)))
                entity = item.get("entity") or {}
            else:  # 兼容旧 SDK 的 Hit 对象
                score = float(getattr(item, "distance", getattr(item, "score", 0.0)))
                entity = dict(getattr(item, "entity", {}) or {})
            out.append({"score": score, "entity": entity})
        return out

    def keyword_rank(self, expr: str, query: str, limit: int) -> list[dict[str, Any]]:
        """BM25 关键词检索：直接把查询原文交给 Milvus（BM25 Function 自动转稀疏向量）。"""
        raw = self._search_raw(
            "sparse",
            [query],
            expr,
            limit,
            {"metric_type": "BM25", "params": {"drop_ratio_search": 0.2}},
        )
        hits: list[dict[str, Any]] = []
        for item in raw:
            score = float(item["score"])
            if score <= 0:
                continue
            hit = hit_from_entity(item["entity"], score)
            hit["score"] = round(score, 4)
            hit["keyword_score"] = round(score, 4)
            hits.append(hit)
        return hits

    def vector_rank(self, expr: str, query: str, limit: int, thresholds: dict[str, float]) -> list[dict[str, Any]]:
        """BGE-M3 稠密向量检索：摘要路径 + 切片正文路径双路合并（摘要优先）。"""
        query_vector = self.embedder.encode_dense([query])[0]
        ef = max(64, limit * 4)
        search_params = {"metric_type": "COSINE", "params": {"ef": ef}}
        summary_raw = self._search_raw("dense_summary", [query_vector], expr, limit, search_params)
        text_raw = self._search_raw("dense_text", [query_vector], expr, limit, search_params)
        return merge_vector_hits(summary_raw, text_raw, thresholds)

    def search(
        self,
        *,
        kb_name: str,
        query: str,
        mode: str,
        top_k: int,
        thresholds: dict[str, float],
    ) -> dict[str, Any]:
        expr = kb_filter(kb_name) if kb_name else ""
        top_k = max(1, min(50, int(top_k)))
        total = self.count(kb_name or None)

        if mode == "keyword":
            hits = self.keyword_rank(expr, query, top_k)
            return {"hits": hits[:top_k], "total_chunks": total, "note": f"BM25 关键词检索（Milvus sparse）· 候选 {total} 片"}

        if mode == "vector":
            hits = self.vector_rank(expr, query, top_k, thresholds)
            return {
                "hits": hits[:top_k],
                "total_chunks": total,
                "note": f"BGE-M3 向量检索（摘要阈值 {thresholds.get('summary', 0.15)} / 切片阈值 {thresholds.get('text', 0.10)}）",
            }

        candidate_n = max(top_k * 3, 20)
        keyword_items = self.keyword_rank(expr, query, candidate_n)
        vector_items = self.vector_rank(expr, query, candidate_n, thresholds)
        hits = rrf_fuse(keyword_items, vector_items, top_k=top_k, k=RRF_K)
        return {"hits": hits, "total_chunks": total, "note": "混合检索：BM25 + BGE-M3 向量，RRF(k=60) 融合"}
