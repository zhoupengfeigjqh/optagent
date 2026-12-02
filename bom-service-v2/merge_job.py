"""合并任务的执行与单次交付。

一次任务只 POST 一次：有插入行给 xlsx，无插入行给结果 JSON。
失败也走同一条回写路径，否则后台记录里什么都没有。
"""
import json
import secrets
import tempfile
import time
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

from file_space import deliver, download, download_workbook, unpack_children
from job_queue import log
from office_writer import write_excel
from service import plan_merge
from workbook_issues import issue_rows

SUMMARY_MAX = 200


def new_job_id(now=None):
    stamp = int((time.time() if now is None else now) * 1000)
    return f"bom_{stamp}_{secrets.token_hex(4)}"


def owner_of(result_url):
    query = dict(parse_qsl(urlsplit(result_url).query))
    return query.get("u"), query.get("sid")


def run_merge_job(
    *,
    job_id,
    master_path,
    children_zip_path,
    aliases,
    confirmed_columns,
    exclude,
    mapping_mode,
    language,
    result_url,
):
    uid, sid = owner_of(result_url)
    started = time.monotonic()
    log("bom.job.start", job_id=job_id, uid=uid, sid=sid)
    try:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            master = download_workbook(master_path, root / "master")
            folder = root / "children"
            unpack_children(download(children_zip_path, root / "children.zip"), folder)
            sheet, _header, ops, records = plan_merge(
                master, folder, aliases, confirmed_columns or {}, exclude or [], mapping_mode, language
            )
            counts = counts_of(records)
            review = review_count(records)
            rows = sum(len(op["rows"]) for op in ops)
            summary = summary_text(rows=rows, counts=counts, review=review)
            if ops:
                output = root / f"{job_id}_总BOM.xlsx"
                write_excel(master, sheet, ops, output, issue_rows(records))
                data, filename = output.read_bytes(), output.name
            else:
                data, filename = _result_json(job_id, counts, review, summary)
        entry = deliver(data, filename, summary, result_url)
    except Exception as exc:
        message = one_line(f"失败 · {type(exc).__name__}: {exc}")
        log("bom.job.failed", job_id=job_id, error=message)
        _deliver_failure(job_id, message, result_url)
        return
    log(
        "bom.job.done",
        job_id=job_id,
        rows=rows,
        errors=counts["error"],
        warns=counts["warn"],
        review=review,
        ms=int((time.monotonic() - started) * 1000),
    )
    log("bom.job.delivered", job_id=job_id, path=entry["filePath"], bytes=len(data))


def summary_text(*, rows, counts, review):
    problems = counts["error"] + counts["warn"]
    if rows:
        head = f"部分完成：{rows} 行，{review} 列待确认" if review else f"合并完成：{rows} 行"
        tail = f"问题 {problems} 条（错误 {counts['error']} / 警告 {counts['warn']}），详见问题清单"
        return one_line(f"{head}，{tail}")
    if review:
        return one_line(f"失败 · {review} 列待确认，请核对问题清单后按确认结果重试")
    if counts["error"]:
        return one_line(f"失败 · {counts['error']} 条错误，详见问题清单")
    return "合并结束：没有需要插入的行"


def counts_of(records):
    errors = sum(1 for record in records if record.get("level") == "error")
    warns = sum(1 for record in records if record.get("level") == "warning")
    return {"error": errors, "warn": warns}


def review_count(records):
    return sum(
        len(record.get("columns") or []) for record in records if record.get("code") == "REVIEW_COLUMNS"
    )


def one_line(text, limit=SUMMARY_MAX):
    return " ".join(str(text or "").split())[:limit]


def _result_json(job_id, counts, review, summary):
    blocking = counts["error"] > 0 or review > 0
    body = {
        "status": "failed" if blocking else "success",
        "message": summary,
        "counts": counts,
    }
    return json.dumps(body, ensure_ascii=False).encode("utf-8"), f"{job_id}.json"


def _deliver_failure(job_id, message, result_url):
    body = {"status": "failed", "message": message, "counts": {"error": 1, "warn": 0}}
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    try:
        entry = deliver(data, f"{job_id}.json", message, result_url)
    except Exception as exc:
        log("bom.job.delivered", job_id=job_id, error=f"{type(exc).__name__}: {exc}")
        return
    log("bom.job.delivered", job_id=job_id, path=entry["filePath"], bytes=len(data))
