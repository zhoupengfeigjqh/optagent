"""合并任务的执行与单次交付。

一次任务只 POST 一次：有插入行给 xlsx，无插入行给结果 JSON。
失败也走同一条回写路径，否则后台记录里什么都没有。
"""
import json
import secrets
import tempfile
import time
from pathlib import Path, PurePosixPath
from urllib.parse import parse_qsl, urlsplit

from file_space import deliver, download, download_workbook, unpack_children
from job_queue import log
from office_writer import write_excel
from service import plan_merge
from workbook_issues import issue_rows

SUMMARY_MAX = 200
STEM_MAX = 40
FALLBACK_STEM = "总BOM"
UNSAFE_CHARS = frozenset('/\\:*?"<>|')


def new_job_id(now=None):
    stamp = int((time.time() if now is None else now) * 1000)
    return f"bom_{stamp}_{secrets.token_hex(4)}"


def owner_of(result_url):
    query = dict(parse_qsl(urlsplit(result_url).query))
    return query.get("u"), query.get("sid")


def original_name(master_path):
    """主 BOM 的原文件名。下载时本地名已固定为 `master`，原名只剩签名 URL 的 `p` 参数里。"""
    parts = urlsplit(master_path)
    query = dict(parse_qsl(parts.query, keep_blank_values=True))
    raw = query.get("p") or ""
    if not raw:
        # 直连文件的地址没有 `p`；签名路由 `/api/files/raw` 末段不是工作簿，按无原名处理
        tail = PurePosixPath(parts.path).name
        raw = tail if PurePosixPath(tail).suffix.lower() in (".xls", ".xlsx") else ""
    return PurePosixPath(raw).name


def master_stem(master_path):
    """主 BOM 原名 → 产出文件名主干（清成平台能接受的单段名）。"""
    stem = Path(original_name(master_path)).stem
    cleaned = "".join("_" if (ch in UNSAFE_CHARS or ord(ch) < 32 or ord(ch) == 127) else ch
                      for ch in stem)
    while ".." in cleaned:
        cleaned = cleaned.replace("..", ".")
    cleaned = cleaned.strip(" ._")[:STEM_MAX]
    return cleaned or FALLBACK_STEM


def master_file_name(master_path):
    """问题清单「子 BOM」列里代表主表的名字：主 BOM 文件名（含扩展名）。"""
    suffix = PurePosixPath(original_name(master_path)).suffix.lower()
    return f"{master_stem(master_path)}{suffix if suffix in ('.xls', '.xlsx') else '.xlsx'}"


def skip_records(skipped):
    """压缩包里被跳过的文件 → 问题清单记录：单份文件不合法不再拖垮整包。"""
    return [
        {"level": "warning", "code": "CHILD_SKIPPED", "message": f"子 BOM 文件已跳过：{reason}",
         "file": name, "reason": reason}
        for name, reason in skipped
    ]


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
    stem = master_stem(master_path)
    json_name = f"{stem}_{job_id}.json"
    started = time.monotonic()
    log("bom.job.start", job_id=job_id, uid=uid, sid=sid)
    try:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            master = download_workbook(master_path, root / "master")
            folder = root / "children"
            skipped = unpack_children(download(children_zip_path, root / "children.zip"), folder)
            sheet, _header, ops, records = plan_merge(
                master, folder, aliases, confirmed_columns or {}, exclude or [], mapping_mode, language
            )
            records = skip_records(skipped) + records
            counts = counts_of(records)
            review = review_count(records)
            inserted = sum(len(op["rows"]) for op in ops)
            issues = issue_rows(records, master_file_name(master_path))
            problems = len(issues) - 1
            unused = [r["file"] for r in records
                      if r.get("code") == "UNREFERENCED_FILE" and r.get("file")]
            summary = summary_text(rows=inserted, counts=counts, review=review, problems=problems,
                                   unused=unused)
            if ops or problems:
                output = root / f"{stem}_{job_id}.xlsx"
                write_excel(master, sheet, ops, output, issues)
                data, filename = output.read_bytes(), output.name
            else:
                data, filename = _result_json(json_name, counts, summary)
        entry = deliver(data, filename, summary, result_url)
    except Exception as exc:
        message = one_line(f"失败 · {type(exc).__name__}: {exc}")
        log("bom.job.failed", job_id=job_id, error=message)
        _deliver_failure(json_name, message, result_url)
        return
    log(
        "bom.job.done",
        job_id=job_id,
        rows=inserted,
        errors=counts["error"],
        warns=counts["warn"],
        review=review,
        ms=int((time.monotonic() - started) * 1000),
    )
    log("bom.job.delivered", job_id=job_id, path=entry["filePath"], bytes=len(data))


def summary_text(*, rows, counts, review, problems, unused=()):
    if rows:
        head = f"部分完成：{rows} 行，{review} 列待确认" if review else f"合并完成：{rows} 行"
        text = one_line(f"{head}，问题 {problems} 条，详见问题清单") if problems else one_line(head)
    elif review:
        text = one_line(f"失败 · {review} 列待确认，请核对问题清单后按确认结果重试")
    elif counts["error"]:
        text = one_line(f"失败 · {problems} 条问题，详见问题清单")
    else:
        text = one_line(f"合并结束：没有需要插入的行，问题 {problems} 条，详见问题清单") if problems else "合并结束：没有需要插入的行"
    if unused:
        # 未被引用的子 BOM 不进问题清单（不是写入问题），但用户需要知道包里白带了哪些文件
        names = "、".join(unused[:3]) + (" 等" if len(unused) > 3 else "")
        text = one_line(f"{text}；另有 {len(unused)} 份子 BOM 未被引用（{names}）")
    return text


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


def _result_json(filename, counts, summary):
    """无插入行、无问题的成功交付；有 error/待确认必然产生问题清单行、走 xlsx，故此处恒定成功。"""
    body = {"status": "success", "message": summary, "counts": counts}
    return json.dumps(body, ensure_ascii=False).encode("utf-8"), filename


def _deliver_failure(filename, message, result_url):
    body = {"status": "failed", "message": message, "counts": {"error": 1, "warn": 0}}
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    try:
        entry = deliver(data, filename, message, result_url)
    except Exception as exc:
        log("bom.job.delivered", job_id=job_id, error=f"{type(exc).__name__}: {exc}")
        return
    log("bom.job.delivered", job_id=job_id, path=entry["filePath"], bytes=len(data))
