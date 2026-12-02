from collections import Counter
import hashlib
from . import review
from .features import clean, normalize_header as normalize, profile
from .files import MODEL_PREVIEW_ROWS
from .ranking import match_column

FIELD_NOTES = {
    "codice comau (sap)": "COMAU/SAP 物料编码；图号与 SAP 编码是否可合并需按业务确认。",
    "posiz.": "BOM 中的项目位置号，可有顺序编号和 1/N 一类的后缀。",
    "qta'": "装配所需件数，同一数量可在多行重复。",
    "descrizione": "物料或部件的自然语言描述。",
    "materiale tabella fornitore": "列名涉及材料、表格或供应商，具体用法按业务确认。",
    "sigla commerciale": "商业代号、型号或规格，按表头解释。",
    "ricambio": "备件相关标识，按表头解释。",
    "revis.": "修订标识，按表头解释。",
    "tav.": "图纸或图页相关标识，按表头解释。",
}
CONTEXT_PROMPT = review.PROMPT + """
header_reliability 为 suspected_wrong 时，子表原表头已隐藏，不要重建或猜测它。
consecutive_rows 保留实际行顺序、重复值和空值。nearby_values 是同一行邻近列的值，
可用于对比分组、顺序与重复，不能凭列的位置猜字段。主表 field_note 可帮助区分字段。
证据引用只从相应的 samples 数组中逐字选择。邻列值不作为当前列的引用证据。
"""


def normalize_aliases(obj, targets):
    if obj is None:
        return {}
    if not isinstance(obj, dict):
        raise ValueError("别名文件应为 JSON 对象，键是子表列名，值是主表表头。")
    counts = Counter(normalize(t["header"]) for t in targets)
    aliases = {}
    for source, target in obj.items():
        if not isinstance(target, str) or not normalize(source) or not normalize(target):
            raise ValueError("别名与目标都应为非空列名。")
        key = normalize(source)
        if counts[normalize(target)] != 1 or key in aliases:
            raise ValueError(f"别名或目标存在歧义：{source}")
        aliases[key] = target
    return aliases


def build_rows(children, targets, aliases, config):
    rows = []
    target_names = {normalize(c["header"]) for c in targets if normalize(c["header"])}
    for child in children:
        header = child["header"]
        key = normalize(header)
        alias = aliases.get(key) if key and key not in target_names else None
        row = match_column(child, targets, alias or header)
        route = "blank" if not key else ("unfamiliar" if key not in target_names and not alias else None)
        rows.append({"child_column": child["column"], "original_header": child["header"],
                     "test_header": header, "alias": alias, "harrier_route": route,
                     "child_non_empty_count": child["non_empty_count"], **row})
    counts = Counter(row["target"] for row in rows if row["target"] is not None)
    for row in rows:
        if row["target"] is not None and counts[row["target"]] > 1:
            row["notes"].append("同一主表列同时被多列选中，需复核。")
        first, margin, flags = review.triage(row, counts, config)
        masked = row["method"] == "exact_header" and bool({"data_conflict", "competing_mapping"} & set(flags))
        row.update(ranked_target=first["target_column"] if first else None,
                   ranked_score=first["score"] if first else None, ranked_margin=margin,
                   trigger_reasons=flags, header_masked_for_review=masked,
                   harrier_candidates=[], harrier_target=None, deepseek={"status": "not_needed"})
    return rows


def column_text(column, header=""):
    return "\n".join(([header] if header else []) + [item["value"] for item in column["samples"]])


def _harrier_pending(groups, children):
    sources = review.by_column(children)
    pending = []
    for rows in groups:
        for row in rows:
            route = row["harrier_route"]
            if route is None:
                continue
            text = column_text(sources[row["child_column"]], row["test_header"] if route == "unfamiliar" else "")
            if text:
                pending.append((row, route, text))
    return pending


def _harrier_docs(targets, routes):
    return {route: [(c["column"], column_text(c, c["header"] if route == "unfamiliar" else ""))
                    for c in targets] for route in routes}


def harrier_texts(rows, children, targets):
    """预编码用：这份子表参与向量比对时需要的全部文本（子表列 + 主表候选）。"""
    pending = _harrier_pending([rows], children)
    docs = _harrier_docs(targets, {route for _, route, _ in pending})
    texts = [text for _, _, text in pending] + [doc for items in docs.values() for _, doc in items]
    return [text for text in dict.fromkeys(texts) if text]


def add_harrier_candidates(groups, children, targets, vectors):
    """空表头只比数据。陌生表头以表头和样例组成文本。分数只用于建议。"""
    pending = _harrier_pending(groups, children)
    if not pending:
        return
    docs = _harrier_docs(targets, {route for _, route, _ in pending})
    vectors.ensure([text for _, _, text in pending]
                   + [doc for items in docs.values() for _, doc in items])
    for row, route, text in pending:
        vector = vectors[text]
        candidates = [{"target_column": column, "score": float(vector @ vectors[doc])}
                      for column, doc in docs[route] if doc]
        candidates.sort(key=lambda c: c["score"], reverse=True)
        row["harrier_candidates"] = candidates
        row["harrier_target"] = candidates[0]["target_column"] if candidates else None


def review_column(sheet, index, column, observed_header, masked=False, with_neighbors=False):
    row_limit = min(sheet.nrows, MODEL_PREVIEW_ROWS)
    cells = [{"row": row + 1, "value": value} for row in range(sheet.header, row_limit)
             if (value := clean(sheet.cell_value(row, index)))]
    preview = {**column, "samples": cells[:10], "non_empty_count": len(cells), "features": profile(cells)}
    payload = review.model_column(preview, "" if masked else observed_header)
    if with_neighbors:
        payload["header_reliability"] = "suspected_wrong" if masked else ("present" if normalize(observed_header) else "missing")
    else:
        payload["field_note"] = FIELD_NOTES.get(normalize(observed_header), "")
    consecutive = []
    if cells:
        start = cells[0]["row"] - 1
        for r in range(start, min(start + 8, row_limit)):
            entry = {"value": clean(sheet.cell_value(r, index)) or None}
            if with_neighbors:
                nearby = (index - 1, index + 1)
                entry["nearby_values"] = [clean(sheet.cell_value(r, c)) or None
                                          for c in nearby if 0 <= c < sheet.ncols]
            consecutive.append(entry)
    payload["consecutive_rows"] = consecutive
    return payload


class ContextReview:
    def __init__(self, client):
        self.client = client

    def ask(self, _prompt, payload):
        return self.client.ask(CONTEXT_PROMPT, payload)


def review_mode(mode, rows, master_payload, child_sheet, children, config, client):
    sources = {c["column"]: (i, c) for i, c in enumerate(children)}
    pending = []
    for row in rows:
        if not row["trigger_reasons"]:
            continue
        index, child = sources[row["child_column"]]
        # 复用 08 的匿名任务标识，不在请求中放入原表头或参考答案。
        job_id = hashlib.sha256(f"{mode}:{row['child_column']}".encode()).hexdigest()[:12]
        job = {"id": job_id, "child": review_column(child_sheet, index, child, row["test_header"],
                                                   row["header_masked_for_review"], with_neighbors=True)}
        pending.append((row, job))
    print(f"{mode}: Harrier {sum(bool(r['harrier_candidates']) for r in rows)} 列；"
          f"复核 {len(pending)} 列，屏蔽表头 {sum(r['header_masked_for_review'] for r in rows)} 列", flush=True)
    results = review.batch_review(ContextReview(client) if client else None,
                                  [job for _, job in pending], master_payload)
    for row, job in pending:
        row["deepseek"] = results[job["id"]]
    return review.finalize(rows, config)
