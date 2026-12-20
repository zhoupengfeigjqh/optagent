"""容器内验收客户端：直接连 MCP 服务，并用本地 HTTP 桩模拟平台签名直链与 resultUrl。"""
import argparse
import asyncio
from functools import partial
from http.server import BaseHTTPRequestHandler, SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
import tempfile
import threading
from urllib.parse import parse_qs, urlparse

import httpx
from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client
from openpyxl import load_workbook

from excel_io import compare, read_book

SAMPLES = Path(__file__).resolve().parent / "examples"
if not SAMPLES.is_dir():
    SAMPLES = SAMPLES.parent / "examples"


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass


class PutHandler(BaseHTTPRequestHandler):
    posts: list[tuple[dict, bytes]] = []

    def do_POST(self):
        query = parse_qs(urlparse(self.path).query)
        body = self.rfile.read(int(self.headers.get("content-length", "0")))
        self.posts.append((query, body))
        filename = query.get("filename", ["result.xlsx"])[0]
        self.send_response(202)
        self.send_header("content-type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps({
            "path": f"临时空间/后台产出/{filename}", "size": len(body),
        }).encode("utf-8"))

    def log_message(self, *_args):
        pass


def serve_files(files: dict[str, Path]):
    """在容器内起临时静态服务，模拟平台铸造的下载直链。"""
    tmp = tempfile.TemporaryDirectory()
    for name, source in files.items():
        (Path(tmp.name) / name).write_bytes(source.read_bytes())
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=tmp.name))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{httpd.server_port}"
    return base, lambda: (httpd.shutdown(), httpd.server_close(), tmp.cleanup())


def serve_put():
    """模拟平台 /api/files/put：记录 POST 并返回 path。"""
    PutHandler.posts = []
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), PutHandler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{httpd.server_port}/api/files/put?u=admin&sig=stub&sid=th_1"
    return url, lambda: (httpd.shutdown(), httpd.server_close())


def one_sheet(binary: bytes, name: str) -> bytes:
    book = load_workbook(BytesIO(binary))
    for tab in list(book):
        if tab.title != name:
            book.remove(tab)
    out = BytesIO()
    book.save(out)
    return out.getvalue()


def strip_meta(payload: dict) -> dict:
    return {k: v for k, v in payload.items()
            if k not in ("filePath", "filePathName", "delivery_note")}


def unpack(payload: dict):
    """拆出四表结果；filePath 由平台回写响应给出，不再从 Base64 解。"""
    return strip_meta(payload), payload.get("filePath", "")


async def call(session, name, args, *, check=False):
    result = await session.call_tool(name, arguments=args)
    if result.isError:
        raise RuntimeError(result.content[0].text[:500])
    if not result.structuredContent:
        raise RuntimeError("MCP 未返回 structuredContent")
    payload = result.structuredContent
    if check:
        records, path = unpack(payload)
        if not path:
            raise RuntimeError(f"回写未给出 filePath：{payload.get('delivery_note', '')}")
        compare(strip_meta(json.loads(result.content[0].text)), records)
        return records, path
    return payload


async def smoke(session):
    expected = json.loads((SAMPLES / "expected.json").read_text(encoding="utf-8"))
    binary = (SAMPLES / "input.xlsx").read_bytes()
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        (tmp / "input.xlsx").write_bytes(binary)
        (tmp / "orders.xlsx").write_bytes(one_sheet(binary, "生产订单备料"))
        (tmp / "stock.xlsx").write_bytes(one_sheet(binary, "库存"))
        base, stop_files = serve_files({
            "input.xlsx": tmp / "input.xlsx",
            "orders.xlsx": tmp / "orders.xlsx",
            "stock.xlsx": tmp / "stock.xlsx",
        })
        put_url, stop_put = serve_put()
        try:
            both = {"workbook_path": f"{base}/orders.xlsx",
                    "inventory_path": f"{base}/stock.xlsx"}
            cases = [
                ("双文件", both, "full"),
                ("短窗口", {**both, "days": 1}, "short"),
                ("空窗口", {**both, "start_date": "2030-01-01", "days": 1}, "empty"),
            ]
            for label, args, mode in cases:
                records, path = await call(session, "kitting_preparation",
                                           {**args, "resultUrl": put_url}, check=True)
                counts = [len(records[name]) for name in expected]
                if mode == "full":
                    compare(records, expected)
                elif mode == "short" and counts != [9, 1, 0, 0]:
                    raise RuntimeError(f"短窗口行数异常：{counts}")
                elif mode == "empty" and any(counts):
                    raise RuntimeError(f"空窗口结果异常：{counts}")
                print(label, "四表行数", counts, "filePath =", path)
            for bad in [
                {**both, "workbook_path": "临时空间/备料.xlsx"},
                {**both, "inventory_path": "临时空间/库存.xlsx"},
                {**both, "workbook_path": f"{base}/missing.xlsx"},
            ]:
                res = await session.call_tool("kitting_preparation", arguments=bad)
                if not res.isError:
                    raise RuntimeError("无效输入未被拒绝")
            print("相对路径、缺失文件均被拒绝；回写次数", len(PutHandler.posts))
        finally:
            stop_put()
            stop_files()


async def main(args):
    token = os.getenv("MCP_TOKEN", "").strip()
    headers = {"Authorization": "Bearer " + token} if token else {}
    async with httpx.AsyncClient(headers=headers, timeout=90, trust_env=False) as http:
        async with streamable_http_client(args.url, http_client=http) as (reader, writer, _):
            async with ClientSession(reader, writer) as session:
                init = await session.initialize()
                tools = {t.name: t for t in (await session.list_tools()).tools}
                print("MCP", init.protocolVersion, "工具", sorted(tools))
                if list(tools) != ["kitting_preparation"]:
                    raise RuntimeError("工具清单不是唯一的 kitting_preparation")
                if "resultUrl" not in (tools["kitting_preparation"].inputSchema or {}).get("properties", {}):
                    raise RuntimeError("kitting_preparation 未声明 resultUrl")
                if args.smoke:
                    await smoke(session)
                    return

                files = {"workbook.xlsx": args.excel, "inventory.xlsx": args.inventory}
                base, stop_files = serve_files(files)
                put_url, stop_put = serve_put()
                try:
                    params = {"workbook_path": f"{base}/workbook.xlsx",
                              "inventory_path": f"{base}/inventory.xlsx",
                              "resultUrl": put_url}
                    if args.start:
                        params["start_date"] = args.start
                    if args.days is not None:
                        params["days"] = args.days
                    payload = await call(session, "kitting_preparation", params)
                    records, path = unpack(payload)
                    args.output.mkdir(parents=True, exist_ok=True)
                    (args.output / "result.json").write_text(
                        json.dumps(records, ensure_ascii=False, indent=2), encoding="utf-8")
                    if args.save_response:
                        (args.output / "structuredContent.json").write_text(
                            json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
                    if PutHandler.posts:
                        (args.output / "result.xlsx").write_bytes(PutHandler.posts[-1][1])
                    print("已生成", args.output / "result.json", "filePath =", path)
                finally:
                    stop_put()
                    stop_files()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--url", default="http://127.0.0.1:8000/mcp")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--smoke", action="store_true")
    mode.add_argument("--excel", type=Path)
    parser.add_argument("--inventory", type=Path)
    parser.add_argument("--output", type=Path, default=Path("/exchange/plan"))
    parser.add_argument("--save-response", action="store_true", help="同时写出 structuredContent.json")
    parser.add_argument("--start")
    parser.add_argument("--days", type=int)
    opts = parser.parse_args()
    if opts.excel and not opts.inventory:
        parser.error("--inventory 必填，与 --excel 成对提供")
    asyncio.run(main(opts))
