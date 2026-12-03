"""Offline integration test with a local model stub, file space and MCP client."""
import argparse
import asyncio
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qsl, quote, urlsplit
from zipfile import ZipFile

from mcp import ClientSession
from mcp.client.streamable_http import streamablehttp_client
from openpyxl import Workbook, load_workbook

from job_queue import JobBusyError, JobQueue

ISSUE_HEADER = ["子 BOM", "行", "编号", "列", "问题类型", "处理结果"]


def workbook(rows, extra_sheet=False):
    wb = Workbook()
    ws = wb.active
    ws.title = "BOM"
    for row in rows:
        ws.append(row)
    if extra_sheet:
        wb.create_sheet("check", 0)["A1"] = f"=BOM!B{len(rows)}"
    data = BytesIO()
    wb.save(data)
    return data.getvalue()


def workbook_with_sheet(rows, title):
    wb = Workbook()
    ws = wb.active
    ws.title = "BOM"
    for row in rows:
        ws.append(row)
    wb.create_sheet(title)
    data = BytesIO()
    wb.save(data)
    return data.getvalue()


def fixture(master_xls, child_xls):
    h = ["物料编号", "数量"]
    files = {"master": workbook([["装配明细"], [], h, ["PART", 1], ["TAIL", 99]], True),
             "child": workbook([["子件明细"], [], [], [], h, ["SUB", 2], ["0007", 3]]),
             "sub": workbook([["下级明细"], h, ["LEAF", 4]]),
             "edge": workbook([["边界样例"]] + [[] for _ in range(13)] + [h, ["PRIVATE_ROW_16", 1]]),
             "late": workbook([["超出预览样例"]] + [[] for _ in range(14)] + [h])}
    files["review_master"] = workbook([h + ["描述"], ["PART-B", 1, "部件"]])
    files["review_child"] = workbook([h + [None], ["B-01", 2, "子零件"]])
    files["named_master"] = workbook_with_sheet([h, ["PART", 1]], "问题清单")
    files["blank_master"] = workbook([h, ["BLANK", 1]])
    files["blank_child"] = workbook([h, ["X-01", 1], [None, 5], ["X-03", 2]])
    zipped = BytesIO()
    with ZipFile(zipped, "w") as z:
        z.writestr("子件/PART.xlsx", files["child"])
        z.writestr("子件/SUB.xlsx", files["sub"])
        z.writestr("副本/SUB.xlsx", files["sub"])  # 拍平后重名：只跳过这一份，不整包失败
    files["children"] = zipped.getvalue()
    zipped = BytesIO()
    with ZipFile(zipped, "w") as z:
        z.writestr("PART.xlsx", files["edge"])
    files["edge_children"] = zipped.getvalue()
    zipped = BytesIO()
    with ZipFile(zipped, "w") as z:
        z.writestr("PART-B.xlsx", files["review_child"])
    files["review_children"] = zipped.getvalue()
    zipped = BytesIO()
    with ZipFile(zipped, "w") as z:
        z.writestr("BLANK.xlsx", files["blank_child"])
    files["blank_children"] = zipped.getvalue()
    if master_xls and child_xls:
        files.update(real_master=master_xls.read_bytes(), real_child=child_xls.read_bytes())
        zipped = BytesIO()
        with ZipFile(zipped, "w") as z:
            z.writestr(child_xls.name, files["real_child"])
        files["real_children"] = zipped.getvalue()
    return files


def make_handler(files, written):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            data = files.get(urlsplit(self.path).path.strip("/"))
            if data is None:
                self.send_error(404)
                return
            self.send_response(200)
            self.end_headers()
            self.wfile.write(data)

        def do_POST(self):
            if self.path == "/v1/chat/completions":
                request = json.load(BytesIO(self.rfile.read(int(self.headers["Content-Length"]))))
                assert request["model"] == "bom-smoke-test"
                payload = json.loads(request["messages"][-1]["content"])
                content = json.dumps(model_answer(payload), ensure_ascii=False)
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps({"choices": [{"message": {"content": content}}]}).encode())
                return
            url = urlsplit(self.path)
            query = dict(parse_qsl(url.query))
            assert url.path == "/output" and query.get("sig") == "test", self.path
            assert query.get("filename"), self.path
            written.append({"filename": query["filename"], "summary": query.get("summary"),
                            "body": self.rfile.read(int(self.headers["Content-Length"]))})
            self.send_response(202)
            self.end_headers()
            self.wfile.write(json.dumps({"path": f"临时空间/后台产出/{query['filename']}"}).encode())
    return Handler


def model_answer(payload):
    assert "PRIVATE_ROW_16" not in json.dumps(payload)
    if "tasks" in payload:
        return {"results": [{"id": task["id"], "target_column": None, "reason": "测试保留待确认"}
                            for task in payload["tasks"]]}
    for sheet in payload.get("source_sheets", payload.get("sheets", [])):
        rows = sheet["rows"]
        assert [r["row"] for r in rows] == list(range(1, len(rows) + 1)) and len(rows) <= 15
        if rows and "超出预览样例" in rows[0]["values"]:
            return {"sheet": sheet["sheet"], "header_row": 16}
        for entry in rows:
            names = [v.strip() for v in entry["values"] if isinstance(v, str) and v.strip()]
            if "数量" not in names and "QTA'" not in names:
                continue
            answer = {"sheet": sheet["sheet"], "header_row": entry["row"], "errors": [], "warnings": []}
            if "source_sheets" in payload:
                answer["mappings"] = [{"source_column": n, "target_column": n} for n in names
                                      if n in payload["target_headers"] and n not in payload["excluded_target_columns"]]
            else:
                answer.update(item_column="物料编号" if "物料编号" in names else "CODICE COMAU (SAP)",
                              position_column="POSIZ." if "POSIZ." in names else None)
            return answer
    return {"sheet": None, "header_row": None}


def wait_post(written, timeout=240):
    deadline = time.monotonic() + timeout
    while not written:
        if time.monotonic() > deadline:
            raise AssertionError("等待后台回写超时")
        time.sleep(.1)
    return written.pop(0)


def check_queue():
    """容量 1：worker 被占住时第二个排队、第三个必须被拒。"""
    gate, started = threading.Event(), threading.Event()
    pending = JobQueue(capacity=1)

    def block():
        started.set()
        gate.wait(10)

    pending.submit("j1", block)
    assert started.wait(5), "队列 worker 未启动"
    pending.submit("j2", lambda: None)
    try:
        pending.submit("j3", lambda: None)
    except JobBusyError:
        pass
    else:
        raise AssertionError("队列满时未拒绝")
    finally:
        gate.set()


def issue_row(book, issue_type):
    for row in book["问题清单"].iter_rows(min_row=2, values_only=True):
        if row[4] == issue_type:
            return row
    return None


def is_red(cell):
    color = cell.font.color
    return bool(color) and str(getattr(color, "rgb", "") or "").upper() in ("FFFF0000", "00FF0000")


def workbook_of(entry):
    assert entry["filename"].endswith(".xlsx"), entry
    return load_workbook(BytesIO(entry["body"]))


def check_same_name_direct():
    """同名直配：位置号与数量数值撞车时也不再送去复核（FR-037）。"""
    from engine import review
    row = {"method": "exact_header", "test_header": "POSIZ.", "target": "B", "child_non_empty_count": 12,
           "candidates": [
               {"target_column": "B", "score": .667, "data_similarity": .524, "target_non_empty_count": 26},
               {"target_column": "C", "score": .654, "data_similarity": .934, "target_non_empty_count": 26}]}
    _, _, flags = review.triage(row, {"B": 1, "C": 1}, review.DEFAULTS)
    assert flags == [], flags
    decision, target, _ = review.decide(row, row["candidates"][0], .013, flags, {"status": "not_needed"},
                                        review.DEFAULTS)
    assert (decision, target) == ("direct", "B"), (decision, target)


async def run(args, file_url, endpoint, written):
    check_same_name_direct()
    output = file_url + "/output?sig=test"
    async with streamablehttp_client(endpoint) as (reader, writer, _):
        async with ClientSession(reader, writer) as session:
            await session.initialize()
            tools = await session.list_tools()
            assert [t.name for t in tools.tools] == ["bom_merge"]
            old_inputs = {"master_sheet", "child_sheet", "master_header_row", "child_header_row",
                          "item_column", "position_column"}
            assert all(not (old_inputs & set(t.inputSchema["properties"])) for t in tools.tools)

            async def accept(**params):
                result = await session.call_tool("bom_merge", params)
                assert not result.isError, result.content
                data = result.structuredContent or json.loads(result.content[0].text)
                assert data["status"] == "accepted" and data["job_id"].startswith("bom_"), data
                assert "无需重复提交" in data["message"], data
                return data

            master_url = file_url + "/master?p=" + quote("张三/数据准备/产品A.xlsx", safe="")
            accepted = await accept(master_path=master_url, children_zip_path=file_url + "/edge_children",
                                    resultUrl=output)
            entry = wait_post(written)
            book = workbook_of(entry)
            assert entry["filename"] == f"产品A_{accepted['job_id']}.xlsx", entry
            assert entry["summary"].startswith("合并完成"), entry
            assert [cell.value for cell in book["问题清单"][1]] == ISSUE_HEADER
            assert book["问题清单"].sheet_view.zoomScale == 100, book["问题清单"].sheet_view.zoomScale
            assert book["BOM"]["A5"].value == "PRIVATE_ROW_16"
            assert not is_red(book["BOM"]["A5"]), "无风险行不应标红"
            unmatched = issue_row(book, "未找到子 BOM")
            assert unmatched == ("产品A.xlsx", "5", "TAIL", "—", "未找到子 BOM", "未展开"), unmatched
            assert "FIELD_MAPPING" not in [row[4] for row in book["问题清单"].iter_rows(min_row=2, values_only=True)]
            book.close()
            assert not written, "一次任务只允许回写一次"

            late = await accept(master_path=file_url + "/late?p=" + quote("张三/延迟/产品B.xls", safe=""),
                                children_zip_path=file_url + "/children", resultUrl=output)
            failed = wait_post(written)
            assert failed["filename"] == f"产品B_{late['job_id']}.json", failed
            payload = json.loads(failed["body"])
            assert payload["status"] == "failed" and "前 15 行" in payload["message"], payload
            assert failed["summary"].startswith("失败 · "), failed

            missing_url = await session.call_tool("bom_merge", {"master_path": file_url + "/master",
                                                  "children_zip_path": file_url + "/children"})
            assert missing_url.isError and "resultUrl" in missing_url.content[0].text, missing_url

            if args.master_xls:
                await accept(master_path=file_url + "/real_master",
                             children_zip_path=file_url + "/real_children", resultUrl=output)
                entry = wait_post(written)
                book = workbook_of(entry)
                print("Real XLS merge:", entry["summary"], flush=True)
                assert "ITALIANO" in book.sheetnames, book.sheetnames
                assert "问题清单" in book.sheetnames
                book.close()

            expected = [("物料编号", "数量"), ("PART", 1), ("SUB", 2),
                        ("LEAF", 4), ("0007", 3), ("TAIL", 99)]
            for child_input in (
                {"children_zip_path": file_url + "/children"},
                {"children_zip_path": file_url + "/children", "mapping_mode": "model"},
            ):
                await accept(master_path=file_url + "/master", **child_input, resultUrl=output)
                entry = wait_post(written)
                book = workbook_of(entry)
                assert list(book["BOM"].values)[2:] == expected, list(book["BOM"].values)
                formula = book["check"]["A1"].value.replace("$", "").replace("'", "")
                assert formula == "=BOM!B8", formula
                skipped = issue_row(book, "子 BOM 文件被跳过")
                assert skipped and skipped[0] == "SUB.xlsx" and "重名" in skipped[5], skipped
                book.close()

            await accept(master_path=file_url + "/named_master",
                         children_zip_path=file_url + "/children", resultUrl=output)
            entry = wait_post(written)
            book = workbook_of(entry)
            assert "问题清单 (2)" in book.sheetnames, book.sheetnames
            book.close()

            await accept(master_path=file_url + "/blank_master",
                         children_zip_path=file_url + "/blank_children", resultUrl=output)
            entry = wait_post(written)
            book = workbook_of(entry)
            assert book["BOM"]["A3"].value == "X-01", book["BOM"]["A3"].value
            assert book["BOM"]["A4"].value in (None, ""), "编号为空的行必须写入总 BOM"
            assert book["BOM"]["B4"].value == 5, book["BOM"]["B4"].value
            assert book["BOM"]["A5"].value == "X-03", book["BOM"]["A5"].value
            assert is_red(book["BOM"]["B4"]), "编号为空的行应整行标红"
            assert not is_red(book["BOM"]["B3"]) and not is_red(book["BOM"]["B5"]), "正常行不应标红"
            blank = issue_row(book, "物料编号缺失")
            assert blank == ("BLANK.xlsx", "3", "—", "—", "物料编号缺失", "留空"), blank
            assert issue_row(book, "编号与位置号重复") is None, "空编号行不应被判重复"
            book.close()

            lonely = await accept(master_path=file_url + "/master?p=" + quote("张三/空跑/产品C.xlsx", safe=""),
                                  children_zip_path=file_url + "/blank_children", resultUrl=output)
            entry = wait_post(written)
            book = workbook_of(entry)
            assert entry["filename"] == f"产品C_{lonely['job_id']}.xlsx", entry
            assert entry["summary"].startswith("合并结束"), entry
            assert "未被引用" in entry["summary"] and "BLANK.xlsx" in entry["summary"], entry
            lonely_row = issue_row(book, "未找到子 BOM")
            assert lonely_row == ("产品C.xlsx", "4、5", "PART、TAIL", "—", "未找到子 BOM", "未展开"), lonely_row
            book.close()

            review_input = {"master_path": file_url + "/review_master",
                            "children_zip_path": file_url + "/review_children",
                            "resultUrl": output}
            await accept(**review_input)
            entry = wait_post(written)
            book = workbook_of(entry)
            pending = issue_row(book, "列映射待确认")
            assert pending == ("PART-B.xlsx", "—", "—", "C", "列映射待确认", "留空"), pending
            assert issue_row(book, "子表读取失败") is None, "待确认不应再产生 SOURCE_FAILED"
            assert book["BOM"]["A3"].value == "B-01", "非关键列待确认不应阻断写行"
            assert book["BOM"]["C3"].value in (None, ""), book["BOM"]["C3"].value
            assert is_red(book["BOM"]["A3"]), "有待确认列的行应标红"
            book.close()

            await accept(**review_input, confirmed_columns={"PART-B.xlsx": {"A": "A", "C": "C"}})
            entry = wait_post(written)
            book = workbook_of(entry)
            assert issue_row(book, "列映射待确认") is None, "确认后不应再有待确认项"
            assert book["BOM"]["C3"].value == "子零件", book["BOM"]["C3"].value
            assert not is_red(book["BOM"]["A3"]), "确认后不应再标红"
            book.close()

            print("PASS: accepted immediately, one upload per job, workbook carries total BOM and issue list.",
                  flush=True)
            print("PASS: pending columns are per-column, confirmation retries and single public tool.", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--master-xls", type=Path, help="可选：项目原始 9 列样例主表")
    parser.add_argument("--child-xls", type=Path)
    args = parser.parse_args()
    if bool(args.master_xls) != bool(args.child_xls):
        parser.error("两个真实样例参数须一起提供")
    check_queue()
    files, written = fixture(args.master_xls, args.child_xls), []
    with ThreadingHTTPServer(("127.0.0.1", 0), make_handler(files, written)) as host:
        threading.Thread(target=host.serve_forever, daemon=True).start()
        file_url = f"http://127.0.0.1:{host.server_port}"
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        env = {**os.environ, "MCP_HOST": "127.0.0.1", "MCP_PORT": str(port)}
        for key in ("DEEPSEEK_API_KEY", "BOM_LLM_API_KEY", "BOM_LLM_BASE_URL", "BOM_LLM_MODEL"):
            env.pop(key, None)
        env.update(BOM_LLM_BASE_URL=file_url + "/v1", BOM_LLM_MODEL="bom-smoke-test", BOM_LLM_JSON_MODE="true")
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        with tempfile.TemporaryFile() as log:
            proc = subprocess.Popen([sys.executable, str(Path(__file__).with_name("mcp_server.py"))], env=env,
                                    stdout=log, stderr=subprocess.STDOUT, creationflags=flags)
            try:
                for _ in range(300):
                    if proc.poll() is not None:
                        raise RuntimeError("MCP 启动失败")
                    try:
                        with socket.create_connection(("127.0.0.1", port), timeout=.2):
                            break
                    except OSError:
                        time.sleep(.2)
                else:
                    raise RuntimeError("MCP 启动超时")
                asyncio.run(run(args, file_url, f"http://127.0.0.1:{port}/mcp", written))
            except BaseException:
                log.seek(0)
                print(log.read().decode(errors="replace")[-4000:], file=sys.stderr)
                raise
            finally:
                proc.terminate()
                proc.wait(timeout=15)
                host.shutdown()


if __name__ == "__main__":
    main()
