# -*- coding: utf-8 -*-
"""端到端：本地 HTTP 模拟 Excel 下载与同一个 resultUrl 的单工作簿回写。"""

from __future__ import annotations

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from file_io import MAX_RESULT_BYTES
from output import RESULT_SHEETS

INPUT_FILE = Path(__file__).resolve().parents[1] / "data/input/智能波次决策_输入_全场景走查.xlsx"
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
        query = parse_qs(parts.query)
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        state.setdefault("posts", []).append({"query": query, "body": body})
        self.send_response(202)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({
            "path": f"临时空间/后台产出/{query.get('filename', ['result.xlsx'])[0]}",
            "size": len(body),
        }).encode())

    def log_message(self, *args):
        pass


def test_wave_decision_end_to_end_with_one_workbook_upload():
    from service import run_wave_decision

    state.clear()
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_port}"
    try:
        result = run_wave_decision(
            f"{base}/input.xlsx",
            f"{base}/api/files/put?u=u1&d=d&sig=s&s=sid&call_id=c&tool=wave__wave_decision",
        )
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)

    assert result["status"] == "success", result
    assert len(result["files"]) == 1
    assert len(state["posts"]) == 1
    assert result["filePath"] == result["files"][0]["filePath"]
    assert result["filePathName"] == result["files"][0]["fileName"]
    assert result["sheetNames"] == RESULT_SHEETS
    item, post = result["files"][0], state["posts"][0]
    assert item["fileName"].endswith("_智能波次决策_结果.xlsx")
    assert item["filePath"] == f"临时空间/后台产出/{item['fileName']}"
    assert post["body"][:2] == b"PK", "回写的应是 xlsx 工作簿字节"
    assert len(post["body"]) < MAX_RESULT_BYTES
    assert post["query"]["sig"] == ["s"] and post["query"]["call_id"] == ["c"]
    assert post["query"]["filename"][0] == item["fileName"]
    assert post["query"]["summary"][0].startswith("智能波次决策完成：")
    assert post["query"]["summary"][0].endswith("1个Excel（11张工作表）写入resultUrl")


def test_urls_are_required_and_local_paths_are_rejected():
    from service import run_wave_decision

    local = str(INPUT_FILE)
    result_url = "http://127.0.0.1:9/api/files/put?sig=s"
    assert run_wave_decision(local, result_url)["status"] == "failed"
    assert "excel_url" in run_wave_decision(local, result_url)["message"]
    assert run_wave_decision("http://127.0.0.1:9/input.xlsx", "")["status"] == "failed"
    assert "resultUrl" in run_wave_decision("http://127.0.0.1:9/input.xlsx", "")["message"]
