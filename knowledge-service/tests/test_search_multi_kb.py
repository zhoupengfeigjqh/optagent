"""knowledge-service 多知识库并集检索单元测试（T015，不访问真实 Milvus / 模型）。

    cd optagent/knowledge-service && python -m unittest discover -s tests -v
"""
import sys
from pathlib import Path
from unittest import TestCase

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.config import Settings  # noqa: E402
from app.milvus_store import (  # noqa: E402
    MilvusKnowledgeStore,
    hit_from_entity,
    kb_names_filter,
    resolve_kb_filter,
)
from app.schemas import SearchRequest  # noqa: E402


class FakeEmbedder:
    model_name = "fake"
    dim = 4
    loaded = True

    def load(self):
        return None

    def encode_dense(self, texts):
        return [[1.0, 0.0, 0.0, 0.0] for _ in texts]


class RecordingMilvusClient:
    """记录 query/search 的过滤表达式，并回放两库命中。"""

    def __init__(self):
        self.calls = []
        self.query_value = 7

    def query(self, **kwargs):
        self.calls.append(("query", kwargs))
        return [{"count(*)": self.query_value}]

    def search(self, **kwargs):
        self.calls.append(("search", kwargs))
        entity_a = {
            "kb_name": "甲库",
            "file_id": "f_a",
            "file_name": "a.txt",
            "chunk_index": 1,
            "text": "苹果种植技术",
            "summary": "",
            "keywords": [],
            "questions": [],
        }
        entity_b = {
            "kb_name": "乙库",
            "file_id": "f_b",
            "file_name": "b.txt",
            "chunk_index": 2,
            "text": "苹果软件说明",
            "summary": "",
            "keywords": [],
            "questions": [],
        }
        anns = kwargs["anns_field"]
        if anns == "sparse":
            hits = [entity_a, entity_b]
            return [[{"id": 1, "distance": 3.0, "entity": h} for h in hits]]
        if anns == "dense_summary":
            return [[{"id": 2, "distance": 0.7, "entity": entity_b}]]
        if anns == "dense_text":
            return [[{"id": 3, "distance": 0.5, "entity": entity_a}]]
        return [[]]


class SearchRequestKbNamesTests(TestCase):
    def test_trim_dedup_and_empty_to_none(self):
        req = SearchRequest(query="苹果", kb_names=["  甲库 ", "乙库", "甲库"])
        self.assertEqual(req.kb_names, ["甲库", "乙库"])
        self.assertEqual(SearchRequest(query="苹果", kb_names=[]).kb_names, None)

    def test_single_kb_and_kb_names_coexist(self):
        req = SearchRequest(query="苹果", kb_name="单库", kb_names=["甲库"])
        self.assertEqual(req.kb_name, "单库")
        self.assertEqual(req.kb_names, ["甲库"])

    def test_reject_empty_item_over_limit_and_long_name(self):
        for bad in ([""], [" "], ["甲库"] * 21, ["x" * 65]):
            with self.subTest(bad=bad[:1]):
                with self.assertRaises(ValueError):
                    SearchRequest(query="苹果", kb_names=bad)


class KbFilterTests(TestCase):
    def test_kb_names_filter_escapes_and_unions(self):
        self.assertEqual(kb_names_filter(["甲库", 'a"b\\c']), 'kb_name in ["甲库", "a\\"b\\\\c"]')

    def test_resolve_kb_filter_fallback(self):
        self.assertEqual(resolve_kb_filter("单库", None), 'kb_name == "单库"')
        self.assertEqual(resolve_kb_filter("", None), "")
        self.assertEqual(resolve_kb_filter("被忽略", ["甲库", "乙库"]), 'kb_name in ["甲库", "乙库"]')

    def test_hit_from_entity_keeps_kb_name(self):
        hit = hit_from_entity({"kb_name": "甲库", "file_id": "f_1", "chunk_index": 3}, 0.9)
        self.assertEqual(hit["kb_name"], "甲库")


class MultiKbSearchTests(TestCase):
    def _store(self, client):
        store = MilvusKnowledgeStore(Settings(), FakeEmbedder(), client=client)
        store._ready = True
        return store

    def test_union_filter_global_top_k_and_kb_name(self):
        client = RecordingMilvusClient()
        store = self._store(client)
        result = store.search(
            kb_name="",
            kb_names=["甲库", "乙库"],
            query="苹果",
            mode="keyword",
            top_k=1,
            thresholds={"summary": 0.15, "text": 0.10},
        )
        self.assertEqual(len(result["hits"]), 1)
        self.assertEqual(result["hits"][0]["kb_name"], "甲库")
        self.assertEqual(result["total_chunks"], 7)
        search_calls = [kwargs for kind, kwargs in client.calls if kind == "search"]
        for call in search_calls:
            self.assertEqual(call["filter"], 'kb_name in ["甲库", "乙库"]')
            self.assertEqual(call["limit"], 1)
        query_calls = [kwargs for kind, kwargs in client.calls if kind == "query"]
        self.assertEqual(query_calls[0]["filter"], 'kb_name in ["甲库", "乙库"]')

    def test_legacy_single_kb_and_all_kb_unchanged(self):
        client = RecordingMilvusClient()
        store = self._store(client)
        store.search(kb_name="单库", kb_names=None, query="苹果", mode="keyword", top_k=5,
                     thresholds={"summary": 0.15, "text": 0.10})
        self.assertEqual(client.calls[0][1]["filter"], 'kb_name == "单库"')

        client2 = RecordingMilvusClient()
        store2 = self._store(client2)
        store2.search(kb_name="", kb_names=None, query="苹果", mode="keyword", top_k=5,
                      thresholds={"summary": 0.15, "text": 0.10})
        search_calls = [kwargs for kind, kwargs in client2.calls if kind == "search"]
        self.assertNotIn("filter", search_calls[0])
