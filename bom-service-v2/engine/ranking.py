import math
from .features import FEATURE_WEIGHTS as BASE_WEIGHTS, column_data, compare_headers, normalize_header

HEADER_WEIGHT = 0.30
DATA_WEIGHT = 0.70
FEATURE_WEIGHTS = dict(BASE_WEIGHTS)
FEATURE_WEIGHTS["identifier_ratio"] = (
    FEATURE_WEIGHTS.pop("alphanumeric_ratio") + FEATURE_WEIGHTS.pop("leading_zero_ratio")
)

def extract_column(sheet, index, header_row):
    column = column_data(sheet, index, header_row)
    features = column["features"]
    if features is not None:
        # 有前导零的数字串视为编号线索；1/N 一类位置号也从混合编码线索中扣除。
        padded = features.pop("leading_zero_ratio")
        mixed = features.pop("alphanumeric_ratio")
        features["number_ratio"] = max(0.0, features["number_ratio"] - padded)
        features["identifier_ratio"] = max(0.0, mixed - features["slash_position_ratio"]) + padded
    return column


def data_similarity(left, right):
    if left is None or right is None:
        return None
    similarity = 0.0
    for name, weight in FEATURE_WEIGHTS.items():
        a, b = left[name], right[name]
        scale = max(a, b, 1.0) if name == "mean_length" else 1.0
        similarity += weight * (1 - abs(a - b) / scale)
    return similarity


def compare_candidate(child, target, header):
    header_score = compare_headers(header, target["header"])
    data_score = data_similarity(child["features"], target["features"])
    score = None
    if data_score is not None and header_score is not None:
        evidence = "表头+数据"
        score = HEADER_WEIGHT * header_score + DATA_WEIGHT * data_score
    elif data_score is not None:
        evidence = "仅数据"
        score = data_score
    else:
        evidence = "仅表头" if header_score is not None else "无证据"
    return {
        "target_column": target["column"], "target_header": target["header"],
        "target_non_empty_count": target["non_empty_count"], "header_similarity": header_score,
        "data_similarity": data_score, "score": score, "evidence": evidence,
    }


def match_column(child, targets, header):
    # 即使同名直配，也保留相似度排名用于对照实验。
    candidates = [compare_candidate(child, target, header) for target in targets]
    candidates.sort(key=lambda c: (c["score"] is None, -(c["score"] or 0)))
    for rank, candidate in enumerate(candidates, 1):
        candidate["rank"] = rank if candidate["score"] is not None else None

    key = normalize_header(header)
    exact = [t for t in targets if key and normalize_header(t["header"]) == key]
    if len(exact) == 1:
        # 同名规则决定最终选择，相似度排名不覆盖这个选择。
        return {"method": "exact_header", "target": exact[0]["column"], "score": None,
                "notes": [], "candidates": candidates}

    comparable = [c for c in candidates if c["rank"] is not None]
    notes = ["主表同名列不唯一，使用数据辅助区分。"] if len(exact) > 1 else []
    if not comparable:
        return {"method": "insufficient", "target": None, "score": None,
                "notes": notes + ["两边缺少可比较的列数据，待确认。"], "candidates": candidates}

    first = comparable[0]
    best_tied = len(comparable) > 1 and math.isclose(first["score"], comparable[1]["score"], abs_tol=1e-9)
    if best_tied:
        notes.append("最高分并列，待确认。")
    method = "header_and_data" if first["header_similarity"] is not None else "data_only"
    return {"method": method, "target": None if best_tied else first["target_column"],
            "score": first["score"], "notes": notes, "candidates": candidates}
