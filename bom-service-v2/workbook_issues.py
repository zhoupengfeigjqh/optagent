"""合并记录 → `问题清单` sheet 的行。

六列：子 BOM / 行 / 编号 / 列 / 问题类型 / 处理结果。内部分两步：技术记录按码翻成业务行，
再按（子 BOM、列、类型、结果）折叠同一处的多个行号与编号。两个写出引擎只渲染这里产出的行数组，
结构一致性由本投影单点保证。
"""
from pathlib import PurePath

HEADER = ["子 BOM", "行", "编号", "列", "问题类型", "处理结果"]
EMPTY_ROW = ["—", "—", "—", "—", "—", "本次合并没有需要处理的问题"]
MASTER = "主表"
BLANK = "—"

# 码 →（问题类型, 处理结果）。只收「影响写入结果」的；定位与统计类提示不进表。
ISSUES = {
    "MASTER_ITEM_MISSING": ("物料编号缺失", "未展开"),
    "EMPTY_ITEM_ID_KEEP": ("物料编号缺失", "留空"),
    "EMPTY_ITEM_ID_SKIP": ("物料编号缺失", "整行跳过"),
    "UNMATCHED_ITEM": ("未找到子 BOM", "未展开"),
    "MULTIPLE_FILES": ("子 BOM 文件名重复", "未展开"),
    "CIRCULAR_REFERENCE": ("循环引用", "未合并"),
    "DEPTH_LIMIT": ("展开层级超限", "未合并"),
    "SOURCE_FAILED": ("子表读取失败", "未合并"),
    "MAPPING_INCOMPLETE": ("关键字段未映射", "未合并"),
    "AMBIGUOUS_EXISTING_HIERARCHY": ("编号与主表重复（整份未合并）", "未合并"),
    "DUPLICATE_SOURCE_ITEM": ("编号与位置号重复", "整行跳过"),
    "DUPLICATE_ITEM": ("编号重复（主表无位置号）", "整行跳过"),
    "EMPTY_POSITION": ("位置号缺失", "整行跳过"),
    "EMPTY_CHILDREN": ("子表没有可写入的行", "未合并"),
}


def issue_rows(records, master_name=None):
    """`master_name` 是主 BOM 文件名：主表级问题在「子 BOM」列写它，而不是笼统的「主表」。

    「行」永远是**原表行号**（主表的行、或该子 BOM 的行）；交付文件插入行后行号会下移，
    所以定位以（子 BOM 文件 + 行 + 编号）三者为准。
    """
    table = master_name or MASTER
    rows = [HEADER] + _business_rows(records, table)
    return rows if len(rows) > 1 else [HEADER, EMPTY_ROW]


def _business_rows(records, table):
    rows = []
    for record in records:
        code = record.get("code")
        if code == "REVIEW_COLUMNS":
            rows.extend(_review_rows(record, table))
            continue
        if code == "CHILD_SKIPPED":
            # 被跳过的文件没有行号也没有列，原因只能写进「处理结果」，否则看不出为什么跳过
            rows.append([_file_of(record, table), BLANK, BLANK, BLANK, "子 BOM 文件被跳过",
                         str(record.get("reason") or "未合并")])
            continue
        labels = ISSUES.get(code)
        if labels:
            rows.append([_file_of(record, table), _rows_of(record), _item_of(record), BLANK, *labels])
    return _fold(rows)


def _file_of(record, table):
    return PurePath(str(record.get("file") or "")).name or table


def _rows_of(record):
    numbers = list(record.get("rows") or []) + [record.get("row")]
    return _joined(str(number) for number in numbers if number not in (None, ""))


def _item_of(record):
    return str(record.get("item") or "").strip() or BLANK


def _review_rows(record, table):
    """待确认按列拆行；整份子表被跳过时，所有待确认列都是「未合并」——那几行都没写。"""
    result = "未合并" if record.get("skipped") else "留空"
    rows = []
    for column in record.get("columns") or []:
        where = column.get("source_location") or {}
        rows.append([_file_of(record, table), BLANK, BLANK,
                     _column_label(where.get("column"), where.get("header")), "列映射待确认", result])
    return rows


def _column_label(letter, header):
    if not letter:
        return BLANK
    return f"{letter}（{header}）" if header else str(letter)


def _fold(rows):
    """同一子 BOM 上、同一列、同一结论的多条并成一行：`5、6` 与对应的编号列表。"""
    merged, at = [], {}
    for row in rows:
        key = (row[0], row[3], row[4], row[5])
        if key not in at:
            at[key] = len(merged)
            merged.append(row)
            continue
        target = merged[at[key]]
        target[1] = _joined(_numbers(target[1]) + _numbers(row[1]))
        target[2] = _items(target[2], row[2])
    return merged


def _numbers(text):
    return [] if text == BLANK else [part for part in str(text).split("、") if part]


def _items(*texts):
    values = [part for text in texts for part in ([] if text == BLANK else str(text).split("、"))]
    return "、".join(dict.fromkeys(value for value in values if value)) or BLANK


def _joined(values):
    unique = list(dict.fromkeys(value for value in values if value))
    unique.sort(key=lambda value: (0, int(value)) if value.isdigit() else (1, value))
    return "、".join(unique) or BLANK


if __name__ == "__main__":
    def check(name, records, expected, master="产品A.xlsx"):
        actual = issue_rows(records, master)[1:]
        assert actual == expected, f"{name}: {actual}"
        print(f"{name}: {len(actual)} 行")

    check("折叠行号与编号", [
        {"level": "warning", "code": "DUPLICATE_SOURCE_ITEM", "file": "/x/SUB.xlsx", "rows": [6], "item": "X-02"},
        {"level": "warning", "code": "DUPLICATE_SOURCE_ITEM", "file": "/x/SUB.xlsx", "rows": [5], "item": "X-01"},
    ], [["SUB.xlsx", "5、6", "X-02、X-01", BLANK, "编号与位置号重复", "整行跳过"]])
    check("待确认：整表跳过", [{"level": "warning", "code": "REVIEW_COLUMNS", "file": "PART-B.xlsx",
                          "skipped": True, "columns": [
                              {"source_location": {"column": "C", "header": "描述"}},
                              {"source_location": {"column": "A", "header": "物料编号"}}]}],
          [["PART-B.xlsx", BLANK, BLANK, "C（描述）", "列映射待确认", "未合并"],
           ["PART-B.xlsx", BLANK, BLANK, "A（物料编号）", "列映射待确认", "未合并"]])
    check("待确认：其余列照写", [{"level": "warning", "code": "REVIEW_COLUMNS", "file": "PART-B.xlsx",
                          "skipped": False, "columns": [
                              {"source_location": {"column": "C", "header": "描述"}}]}],
          [["PART-B.xlsx", BLANK, BLANK, "C（描述）", "列映射待确认", "留空"]])
    check("编号空照写", [{"level": "notice", "code": "EMPTY_ITEM_ID_KEEP", "file": "/x/BLANK.xlsx", "row": 3}],
          [["BLANK.xlsx", "3", BLANK, BLANK, "物料编号缺失", "留空"]])
    check("主表行写主表名", [{"level": "warning", "code": "UNMATCHED_ITEM", "row": 2, "item": "A-01"}],
          [["产品A.xlsx", "2", "A-01", BLANK, "未找到子 BOM", "未展开"]])
    check("主表无位置号时编号重复", [{"level": "warning", "code": "DUPLICATE_ITEM", "file": "/x/SUB.xlsx",
                                "row": 4, "item": "X-01"}],
          [["SUB.xlsx", "4", "X-01", BLANK, "编号重复（主表无位置号）", "整行跳过"]])
    check("子表没有可写入的行", [{"level": "warning", "code": "EMPTY_CHILDREN", "file": "/x/SUB.xlsx"}],
          [["SUB.xlsx", BLANK, BLANK, BLANK, "子表没有可写入的行", "未合并"]])
    check("子 BOM 文件被跳过", [{"level": "warning", "code": "CHILD_SKIPPED", "file": "坏.xls",
                           "reason": "与包内已有文件重名"}],
          [["坏.xls", BLANK, BLANK, BLANK, "子 BOM 文件被跳过", "与包内已有文件重名"]])
    assert issue_rows([{"level": "mapping", "code": "FIELD_MAPPING", "message": "B -> C"}], "产品A.xlsx") == [HEADER, EMPTY_ROW]
    assert issue_rows([{"level": "warning", "code": "MAPPING_WARNING", "message": "提示"}]) == [HEADER, EMPTY_ROW]
    print("PASS: 问题清单投影")
