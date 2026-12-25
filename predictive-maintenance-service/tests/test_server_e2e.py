# -*- coding: utf-8 -*-
"""端到端：本地 HTTP 服务模拟 Excel 下载直链 + resultUrl 回写端点。

直接调用 service.run_predictive_maintenance（编排层，不依赖 MCP SDK），
外部网络走 127.0.0.1 本地服务，不用 MockTransport。
"""
from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from file_io import MAX_RESULT_BYTES

INPUT_FILE = Path(__file__).resolve().parents[1] / "data/input/预测性维护_输入_最小走查.xlsx"

state: dict = {}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        body = INPUT_FILE.read_bytes()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        parts = urlsplit(self.path)
        state["query"] = parse_qs(parts.query)
        state["body"] = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        self.send_response(202)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({"path": "临时空间/后台产出/pm_e2e.xlsx", "size": len(state["body"])}).encode())

    def log_message(self, *args):
        pass


def test_predictive_maintenance_end_to_end():
    from service import run_predictive_maintenance

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_port}"
    try:
        result = run_predictive_maintenance(
            f"{base}/input.xlsx",
            f"{base}/api/files/put?u=u1&d=d&sig=s&s=sid&call_id=c&tool=pm__predictive_maintenance",
        )
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)

    assert result["status"] == "success", result
    assert result["filePath"] == "临时空间/后台产出/pm_e2e.xlsx"
    assert state["body"][:2] == b"PK", "回写的应是 xlsx 工作簿字节"
    assert len(state["body"]) < MAX_RESULT_BYTES
    assert state["query"]["sig"] == ["s"] and state["query"]["call_id"] == ["c"]
    assert state["query"]["filename"][0].startswith("pm_") and state["query"]["filename"][0].endswith(".xlsx")
    assert state["query"]["summary"][0].startswith("预测性维护分析完成：")
