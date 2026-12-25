"""FastAPI 挂载冒烟测试（需要 fastapi / httpx；未安装时自动跳过）。

    cd optagent/knowledge-service && python -m unittest tests.test_app_smoke -v
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

try:
    from fastapi.testclient import TestClient

    from app.config import Settings
    from app.main import create_app

    HAS_DEPS = True
except Exception:  # noqa: BLE001 —— 裸 Python 环境未装 fastapi/httpx 时跳过
    HAS_DEPS = False


class FakeEmbedder:
    model_name = "fake"
    dim = 4
    loaded = True

    def load(self):
        return None

    def encode_dense(self, texts):
        return [[1.0, 0.0, 0.0, 0.0] for _ in texts]


class FakeStore:
    def __init__(self):
        self.embedder = FakeEmbedder()
        self.started = False
        self.closed = False

    def startup(self):
        self.started = True

    def close(self):
        self.closed = True

    def count(self, kb_name=None):
        return 3

    def search(self, **kwargs):
        return {
            "hits": [
                {
                    "file_id": "f_1",
                    "file_name": "手册.txt",
                    "chunk_index": 1,
                    "text": "电机过热先停机",
                    "summary": "电机过热处理",
                    "keywords": ["电机"],
                    "questions": [],
                    "score": 0.5,
                }
            ],
            "total_chunks": 3,
            "note": f"fake:{kwargs['mode']}:{kwargs['kb_name']}",
        }

    def ingest(self, **kwargs):
        return len(kwargs["chunks"])

    def delete(self, **kwargs):
        return 1


@unittest.skipUnless(HAS_DEPS, "未安装 fastapi/httpx，跳过冒烟测试")
class AppSmokeTests(unittest.TestCase):
    def test_rest_routes_and_lifespan(self):
        store = FakeStore()
        app = create_app(Settings(), store)  # type: ignore[arg-type]
        with TestClient(app) as client:
            self.assertTrue(store.started)
            self.assertEqual(client.get("/health").json()["status"], "ok")
            resp = client.post("/search", json={"kb_name": "kb", "query": "电机过热", "mode": "hybrid", "top_k": 3})
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(body["total_chunks"], 3)
            self.assertEqual(body["hits"][0]["file_id"], "f_1")
            self.assertEqual(body["note"], "fake:hybrid:kb")
            self.assertEqual(client.post("/search", json={"kb_name": "kb", "query": " "}).status_code, 422)
            ingest = client.post(
                "/ingest",
                json={"kb_name": "kb", "file_id": "f_1", "file_name": "a.txt", "chunks": [{"index": 1, "text": "t"}]},
            )
            self.assertEqual(ingest.json()["inserted"], 1)
            self.assertEqual(client.post("/delete", json={"kb_name": "kb", "file_id": "f_1"}).json()["deleted"], 1)
            parsed = client.post("/parse", json={"file_name": "旧.doc", "ext": "doc", "content_base64": "eA=="})
            self.assertEqual(parsed.status_code, 422)
            self.assertIn("docx", parsed.json()["detail"])
        self.assertTrue(store.closed)

    def test_mcp_endpoint_removed(self):
        store = FakeStore()
        app = create_app(Settings(), store)  # type: ignore[arg-type]
        with TestClient(app) as client:
            self.assertEqual(client.post("/mcp").status_code, 404)
            self.assertEqual(client.get("/mcp").status_code, 404)
            root = client.get("/").json()
            self.assertNotIn("/mcp", root["endpoints"])


if __name__ == "__main__":
    unittest.main()
