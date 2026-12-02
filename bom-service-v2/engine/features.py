import re
from difflib import SequenceMatcher

import xlrd

FEATURE_WEIGHTS = {
    "number_ratio": 0.22,
    "slash_position_ratio": 0.18,
    "alphanumeric_ratio": 0.16,
    "leading_zero_ratio": 0.10,
    "long_text_ratio": 0.14,
    "unique_ratio": 0.08,
    "mean_length": 0.12,
}

def clean(value):
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def normalize_header(value):
    return " ".join(clean(value).split()).casefold()


def column_data(sheet, column, header_row):
    """只排除空单元格；样例保留行号，统计使用表头以下所有非空单元格。"""
    cells = [{"row": r + 1, "value": clean(sheet.cell_value(r, column))}
             for r in range(header_row + 1, sheet.nrows)
             if clean(sheet.cell_value(r, column))]
    return {"column": xlrd.colname(column), "header": clean(sheet.cell_value(header_row, column)),
            "non_empty_count": len(cells), "samples": cells[:10], "features": profile(cells)}


def profile(cells):
    values = [clean(c["value"]) for c in cells if clean(c["value"])]
    if not values:
        return None
    n = len(values)
    def ratio(predicate):
        return sum(1 for v in values if predicate(v)) / n
    return {
        "number_ratio": ratio(lambda v: bool(re.fullmatch(r"[+-]?\d+(?:[.,]\d+)?", v))),
        "slash_position_ratio": ratio(lambda v: bool(re.fullmatch(r"\d+\s*/\s*[A-Za-z]+", v))),
        "alphanumeric_ratio": ratio(lambda v: any(c.isalpha() for c in v) and any(c.isdigit() for c in v)),
        "leading_zero_ratio": ratio(lambda v: bool(re.fullmatch(r"0\d+", v))),
        "long_text_ratio": ratio(lambda v: len(v) >= 12 and any(c.isspace() for c in v)),
        "unique_ratio": len(set(values)) / n,
        "mean_length": sum(len(v) for v in values) / n,
    }


def compare_headers(left, right):
    a, b = normalize_header(left), normalize_header(right)
    if not a or not b:
        return None
    return SequenceMatcher(None, a, b).ratio()
