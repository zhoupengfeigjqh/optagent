"""knowledge-service 纯逻辑 / 桩对象单元测试（不依赖 pymilvus / torch / fastapi，可直接跑）：

    cd optagent/knowledge-service && python -m unittest discover -s tests -v
"""
import base64
import os
import sys
import unittest
from dataclasses import dataclass, field
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import Settings  # noqa: E402
from app.milvus_store import (  # noqa: E402
    MilvusKnowledgeStore,
    escape_expr,
    file_filter,
    hit_from_entity,
    kb_filter,
    merge_vector_hits,
    normalize_list,
    normalize_summary,
    normalize_text,
    rrf_fuse,
)
from app.parser import ParseError, decode_base64, parse_document  # noqa: E402


class FilterAndNormalizeTests(unittest.TestCase):
    def test_escape_expr(self):
        self.assertEqual(escape_expr('a"b\\c'), 'a\\"b\\\\c')

    def test_filters(self):
        self.assertEqual(kb_filter("物流知识库"), 'kb_name == "物流知识库"')
        self.assertEqual(file_filter("kb", "f_1"), 'kb_name == "kb" and file_id == "f_1"')

    def test_normalize_summary_fallback_and_truncate(self):
        self.assertEqual(normalize_summary("", "电机过热时先停机检查风机"), "电机过热时先停机检查风机")
        self.assertEqual(normalize_summary("  自定义摘要  ", "正文"), "自定义摘要")
        self.assertEqual(len(normalize_summary("x" * 5000, "正文")), 1000)
        self.assertEqual(len(normalize_text("x" * 70000)), 60000)

    def test_normalize_list(self):
        self.assertEqual(normalize_list(["  电机 ", "", "过热"], 16, 200), ["电机", "过热"])
        self.assertEqual(len(normalize_list([f"k{i}" for i in range(30)], 16, 200)), 16)
        self.assertEqual(normalize_list(["abcdef"], 16, 3), ["abc"])

    def test_hit_from_entity_tolerates_missing(self):
        hit = hit_from_entity({}, 0.5)
        self.assertEqual(hit["file_id"], "")
        self.assertEqual(hit["keywords"], [])
        self.assertEqual(hit["score"], 0.5)


class FusionTests(unittest.TestCase):
    @staticmethod
    def _hit(file_id, idx, **extra):
        base = {
            "file_id": file_id,
            "file_name": f"{file_id}.txt",
            "chunk_index": idx,
            "text": f"text {file_id}#{idx}",
            "summary": "",
            "keywords": [],
            "questions": [],
            "score": 1.0,
        }
        base.update(extra)
        return base

    def test_rrf_fuse_order_and_fields(self):
        kw = [self._hit("a", 1, keyword_score=3.0), self._hit("b", 2, keyword_score=2.0)]
        vec = [
            self._hit("b", 2, vector_score=0.8, vector_path="summary"),
            self._hit("c", 3, vector_score=0.7, vector_path="chunk"),
        ]
        fused = rrf_fuse(kw, vec, top_k=5)
        self.assertEqual([(h["file_id"], h["chunk_index"]) for h in fused], [("b", 2), ("a", 1), ("c", 3)])
        b = fused[0]
        self.assertAlmostEqual(b["score"], round(1 / 62 + 1 / 61, 6))
        self.assertEqual(b["keyword_score"], 2.0)
        self.assertEqual(b["vector_score"], 0.8)
        self.assertEqual(b["vector_path"], "summary")
        self.assertNotIn("vector_path", fused[1])
        self.assertNotIn("keyword_score", fused[2])

    def test_rrf_fuse_top_k(self):
        kw = [self._hit("a", i, keyword_score=1.0) for i in range(5)]
        self.assertEqual(len(rrf_fuse(kw, [], top_k=2)), 2)

    def test_merge_vector_hits_summary_priority(self):
        summary_raw = [
            {"score": 0.5, "entity": self._hit("a", 1)},  # 摘要命中 a
            {"score": 0.05, "entity": self._hit("d", 4)},  # 低于摘要阈值 → 丢弃
        ]
        text_raw = [
            {"score": 0.2, "entity": self._hit("a", 1)},  # 同片正文也命中 → 保留 summary 路径，分取 0.5
            {"score": 0.12, "entity": self._hit("b", 2)},  # 仅正文命中 → chunk 路径
            {"score": 0.01, "entity": self._hit("c", 3)},  # 低于正文阈值 → 丢弃
        ]
        hits = merge_vector_hits(summary_raw, text_raw, {"summary": 0.15, "text": 0.10})
        by_key = {(h["file_id"], h["chunk_index"]): h for h in hits}
        self.assertEqual(set(by_key), {("a", 1), ("b", 2)})
        self.assertEqual(by_key[("a", 1)]["vector_path"], "summary")
        self.assertEqual(by_key[("a", 1)]["vector_score"], 0.5)
        self.assertEqual(by_key[("b", 2)]["vector_path"], "chunk")
        self.assertEqual(hits[0]["file_id"], "a")


@dataclass
class FakeChunk:
    index: int
    text: str
    summary: str = ""
    keywords: list = field(default_factory=list)
    questions: list = field(default_factory=list)


class FakeEmbedder:
    model_name = "fake"
    dim = 4
    loaded = True

    def load(self):
        return None

    def encode_dense(self, texts):
        return [[1.0, 0.0, 0.0, 0.0] for _ in texts]


class FakeMilvusClient:
    """记录调用参数；按 anns_field 返回固定命中，用于验证检索链路与过滤表达式。"""

    def __init__(self):
        self.calls = []
        self.deleted = []
        self.inserted = None
        self.count_value = 5

    def search(self, **kwargs):
        self.calls.append(kwargs)
        anns = kwargs["anns_field"]
        base = {
            "file_id": "f_1",
            "file_name": "手册.txt",
            "chunk_index": 1,
            "text": "电机过热时先停机检查风机",
            "summary": "电机过热处理",
            "keywords": ["电机"],
            "questions": ["电机过热怎么办"],
        }
        if anns == "sparse":
            return [[{"id": 1, "distance": 2.5, "entity": dict(base)}]]
        if anns == "dense_summary":
            return [[{"id": 1, "distance": 0.62, "entity": dict(base)}]]
        if anns == "dense_text":
            other = dict(base, file_id="f_2", chunk_index=2)
            return [[{"id": 2, "distance": 0.31, "entity": other}]]
        return [[]]

    def query(self, **kwargs):
        return [{"count(*)": self.count_value}]

    def delete(self, **kwargs):
        self.deleted.append(kwargs)
        return {"delete_count": 2}

    def insert(self, **kwargs):
        self.inserted = kwargs
        return {"insert_count": len(kwargs["data"])}


class StoreSearchTests(unittest.TestCase):
    def _store(self):
        settings = Settings()
        store = MilvusKnowledgeStore(settings, FakeEmbedder(), client=FakeMilvusClient())
        store._ready = True
        return store

    def test_hybrid_search_passes_kb_filter_and_fuses(self):
        store = self._store()
        result = store.search(kb_name="物流库", query="电机过热", mode="hybrid", top_k=5, thresholds={"summary": 0.15, "text": 0.10})
        self.assertEqual(result["total_chunks"], 5)
        hits = result["hits"]
        self.assertEqual([(h["file_id"], h["chunk_index"]) for h in hits], [("f_1", 1), ("f_2", 2)])
        self.assertEqual(hits[0]["vector_path"], "summary")
        self.assertEqual(hits[0]["keyword_score"], 2.5)
        self.assertEqual(hits[1]["vector_path"], "chunk")
        search_calls = [c for c in store.client.calls]
        self.assertEqual([c["anns_field"] for c in search_calls], ["sparse", "dense_summary", "dense_text"])
        for call in search_calls:
            self.assertEqual(call["filter"], 'kb_name == "物流库"')
        self.assertEqual(search_calls[0]["data"], ["电机过热"])

    def test_keyword_mode_only_sparse(self):
        store = self._store()
        result = store.search(kb_name="", query="电机", mode="keyword", top_k=5, thresholds={"summary": 0.15, "text": 0.10})
        self.assertEqual([c["anns_field"] for c in store.client.calls], ["sparse"])
        self.assertNotIn("filter", store.client.calls[0])  # kb 留空 = 跨库，不加过滤
        self.assertEqual(len(result["hits"]), 1)
        self.assertEqual(result["hits"][0]["score"], 2.5)

    def test_vector_mode_threshold_filters_low_text_hit(self):
        store = self._store()
        # 提高正文阈值到 0.4：dense_text 的 0.31 被滤掉，只剩摘要命中
        result = store.search(kb_name="kb", query="电机", mode="vector", top_k=5, thresholds={"summary": 0.15, "text": 0.40})
        self.assertEqual([(h["file_id"], h["chunk_index"], h["vector_path"]) for h in result["hits"]], [("f_1", 1, "summary")])

    def test_ingest_deletes_then_inserts(self):
        store = self._store()
        chunks = [
            FakeChunk(index=1, text="电机过热先停机", summary="电机过热处理", keywords=["电机"], questions=["怎么办"]),
            FakeChunk(index=2, text="轴承异响需润滑", summary=""),
        ]
        inserted = store.ingest(kb_name="kb", file_id="f_9", file_name="手册.txt", chunks=chunks)
        self.assertEqual(inserted, 2)
        self.assertEqual(store.client.deleted[0]["filter"], 'kb_name == "kb" and file_id == "f_9"')
        rows = store.client.inserted["data"]
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[1]["summary"], "轴承异响需润滑")  # 空摘要用正文兜底
        self.assertEqual(rows[0]["dense_text"], [1.0, 0.0, 0.0, 0.0])
        self.assertNotIn("sparse", rows[0])  # sparse 由 Milvus BM25 Function 自动生成

    def test_delete_kb_or_file(self):
        store = self._store()
        store.delete(kb_name="kb")
        store.delete(kb_name="kb", file_id="f_1")
        self.assertEqual(store.client.deleted[0]["filter"], 'kb_name == "kb"')
        self.assertEqual(store.client.deleted[1]["filter"], 'kb_name == "kb" and file_id == "f_1"')


class ParserTests(unittest.TestCase):
    def test_legacy_office_rejected(self):
        with self.assertRaises(ParseError) as ctx:
            parse_document("旧文档.doc", "doc", b"x")
        self.assertEqual(ctx.exception.status_code, 422)
        self.assertIn("docx", str(ctx.exception))

    def test_ext_from_file_name_when_missing(self):
        with self.assertRaises(ParseError) as ctx:
            parse_document("a.xls", "", b"x")
        self.assertIn(".xls", str(ctx.exception))

    def test_local_only_ext_rejected(self):
        with self.assertRaises(ParseError):
            parse_document("a.docx", "docx", b"x")

    def test_decode_base64(self):
        raw = b"hello"
        self.assertEqual(decode_base64(base64.b64encode(raw).decode()), raw)
        self.assertEqual(decode_base64("data:text/plain;base64," + base64.b64encode(raw).decode()), raw)
        with self.assertRaises(ParseError) as ctx:
            decode_base64("!!!not-base64!!!")
        self.assertEqual(ctx.exception.status_code, 400)


class SettingsTests(unittest.TestCase):
    def test_defaults(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            s = Settings.from_env()
        self.assertEqual(s.port, 8000)
        self.assertEqual(s.model_name, "BAAI/bge-m3")
        self.assertEqual(s.milvus_uri, "http://127.0.0.1:19530")
        self.assertEqual(s.milvus_token, "root:Milvus")
        self.assertEqual(s.model_max_length, 512)

    def test_env_override_and_empty_falls_back(self):
        env = {
            "KB_PORT": "9000",
            "KB_MODEL_PATH": "/models/bge-m3",
            "KB_MILVUS_URI": "http://milvus:19530",
            "KB_MODEL_NAME": "",  # 空串应回落默认
            "KB_ENABLE_OCR": "false",
        }
        with mock.patch.dict(os.environ, env, clear=True):
            s = Settings.from_env()
        self.assertEqual(s.port, 9000)
        self.assertEqual(s.model_path, "/models/bge-m3")
        self.assertEqual(s.milvus_uri, "http://milvus:19530")
        self.assertEqual(s.model_name, "BAAI/bge-m3")
        self.assertFalse(s.enable_ocr)


class EnvFileLoaderTests(unittest.TestCase):
    def test_env_local_overrides_env_but_real_env_wins(self):
        import tempfile
        from pathlib import Path as _Path

        from app.config import _INJECTED, load_project_env_files

        with tempfile.TemporaryDirectory() as tmp:
            base = _Path(tmp)
            (base / ".env").write_text(
                "KB_TEST_A=from-env\nKB_TEST_B=from-env\n# c\nKB_TEST_EMPTY=\n", encoding="utf-8"
            )
            (base / ".env.local").write_text("KB_TEST_B=from-local\nKB_TEST_C=from-local\n", encoding="utf-8")
            with mock.patch.dict(os.environ, {"KB_TEST_B": "real-env"}, clear=False):
                os.environ.pop("KB_TEST_A", None)
                os.environ.pop("KB_TEST_C", None)
                loaded = load_project_env_files(base)
                self.assertEqual(os.environ.get("KB_TEST_A"), "from-env")
                self.assertEqual(os.environ.get("KB_TEST_B"), "real-env")  # 真实环境变量优先
                self.assertEqual(os.environ.get("KB_TEST_C"), "from-local")
                self.assertIn("KB_TEST_A", loaded)
                self.assertNotIn("KB_TEST_EMPTY", loaded)
        for key in ("KB_TEST_A", "KB_TEST_B", "KB_TEST_C"):
            os.environ.pop(key, None)
            _INJECTED.pop(key, None)


if __name__ == "__main__":
    unittest.main()
