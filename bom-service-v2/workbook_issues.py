"""合并记录 → `问题清单` sheet 的行。

两个写出引擎（LibreOffice/UNO 与 Excel/COM）只渲染这里产出的行数组，
结构一致性由本投影单点保证。
"""
import json

LEVEL_LABELS = {"error": "错误", "warning": "警告", "notice": "提示"}
HEADER = ["级别", "错误码", "文件", "对象·编号", "位置", "说明", "详情"]
EMPTY_ROW = ["提示", "—", "—", "—", "—", "本次合并没有需要处理的问题", ""]
OWN_KEYS = frozenset({"level", "code", "file", "item", "source", "target", "message"})
MAX_DETAIL = 8000


def issue_rows(records):
    picked = [r for r in records if r.get("level") in LEVEL_LABELS]
    if not picked:
        return [HEADER, EMPTY_ROW]
    rows = [HEADER]
    for record in picked:
        rows.append([
            LEVEL_LABELS[record["level"]],
            str(record.get("code") or ""),
            str(record.get("file") or ""),
            _object_of(record),
            _location_of(record),
            str(record.get("message") or ""),
            _detail_of(record),
        ])
    return rows


def _object_of(record):
    item = record.get("item")
    if item not in (None, ""):
        return str(item)
    source, target = record.get("source"), record.get("target")
    if source or target:
        return f"{source or '?'} → {target or '?'}"
    return ""


def _location_of(record):
    parts = []
    if record.get("sheet"):
        parts.append(f"工作表 {record['sheet']}")
    if record.get("header_row"):
        parts.append(f"表头第 {record['header_row']} 行")
    if record.get("row"):
        parts.append(f"第 {record['row']} 行")
    if record.get("column"):
        parts.append(f"列 {record['column']}")
    if record.get("cell"):
        parts.append(f"单元格 {record['cell']}")
    return "；".join(parts)


def _detail_of(record):
    rest = {k: v for k, v in record.items() if k not in OWN_KEYS}
    if not rest:
        return ""
    text = json.dumps(rest, ensure_ascii=False, default=str)
    return text if len(text) <= MAX_DETAIL else f"{text[:MAX_DETAIL]}…（已截断）"


if __name__ == "__main__":
    samples = {
        "空态": [],
        "普通": [{"level": "warning", "code": "REVIEW_COLUMNS", "file": "PART.xls",
                  "message": "请用户确认以下列的对应关系",
                  "columns": [{"child_column": "B", "reason": "多候选"}]}],
        "映射不进表": [{"level": "mapping", "code": "FIELD_MAPPING", "message": "B -> C"}],
        "不可序列化": [{"level": "error", "code": "SOURCE_FAILED", "message": "读取失败",
                        "cause": ValueError("坏文件")}],
        "超长": [{"level": "notice", "code": "LONG", "message": "长详情",
                  "blob": "x" * (MAX_DETAIL + 10)}],
    }
    for name, records in samples.items():
        rows = issue_rows(records)
        assert all(len(row) == len(HEADER) for row in rows), name
        assert rows[0] == HEADER, name
        print(f"{name}: 数据 {len(rows) - 1} 行")
    assert issue_rows(samples["映射不进表"]) == [HEADER, EMPTY_ROW]
    assert issue_rows(samples["超长"])[1][6].endswith("…（已截断）")
    print("PASS: 问题清单投影")
