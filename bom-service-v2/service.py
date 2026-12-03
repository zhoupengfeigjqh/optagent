"""Shared implementation for the two MCP tools."""
import os
from pathlib import Path

from engine import matching, ranking, review
from engine.contracts import MappingIncomplete
from engine.embedding import ColumnVectors
from engine.files import normalize_id, read_sheets
from engine.headers import locate_header
from engine.model import ChatModel, PromptCache
from engine.planner import Planner, PlanRow

ROOT = Path(__file__).resolve().parent


class Table:
    """Give both Excel readers the cell interface used by the existing matcher."""

    def __init__(self, rows, name, header):
        self.name, self.rows = name, rows
        self.nrows = len(self.rows)
        self.ncols = max(map(len, self.rows), default=0)
        if not 1 <= header <= self.nrows or not self.ncols:
            raise ValueError(f"{self.name} 的表头行 {header} 超出数据范围")
        if self.ncols > 512:
            raise ValueError(f"{self.name} 的使用区域超过每表最多 512 列")
        self.header = header
        self.columns = [ranking.extract_column(self, i, header - 1) for i in range(self.ncols)]

    def cell_value(self, row, col):
        values = self.rows[row]
        return values[col] if col < len(values) else None


def model_client():
    url = os.getenv("BOM_LLM_BASE_URL", "").strip()
    model = os.getenv("BOM_LLM_MODEL", "").strip()
    key = os.getenv("BOM_LLM_API_KEY", "").strip()
    json_mode = os.getenv("BOM_LLM_JSON_MODE", "true").strip().lower()
    if json_mode not in ("true", "false"):
        raise ValueError("BOM_LLM_JSON_MODE 需填写 true 或 false")
    cache = PromptCache.from_env()
    if url or model or key:
        if not url or not model:
            raise ValueError("自定义模型需同时设置 BOM_LLM_BASE_URL 和 BOM_LLM_MODEL")
        return ChatModel(model, url, key, json_mode == "true", max_attempts=1, cache=cache)
    legacy_key = os.getenv("DEEPSEEK_API_KEY", "").strip()
    if legacy_key:
        model = os.getenv("DEEPSEEK_MODEL", "").strip() or "deepseek-v4-flash"
        return ChatModel(model, "https://api.deepseek.com", legacy_key, json_mode == "true",
                         max_attempts=1, cache=cache)
    raise ValueError("表头识别需要模型服务。请在服务器 .env 设置 BOM_LLM_BASE_URL 和 BOM_LLM_MODEL，或配置 DEEPSEEK_API_KEY")


def recognize(master, child, aliases, client, vectors, rows=None):
    targets = master.columns
    if rows is None:
        rows = matching.build_rows(child.columns, targets,
                                   matching.normalize_aliases(aliases, targets), review.DEFAULTS)
    matching.add_harrier_candidates([rows], child.columns, targets, vectors)
    payload = {c["column"]: {"column": c["column"], **matching.review_column(master, i, c, c["header"])}
               for i, c in enumerate(targets)}
    matching.review_mode("original", rows, payload, child, child.columns, review.DEFAULTS, client)
    names = {c["column"]: c["header"] for c in targets}
    result = []
    for r in rows:
        candidates = [{"column": c["target_column"], "header": c["target_header"], "score": c["score"]}
                      for c in r["candidates"] if c["rank"] is not None][:5]
        compared = [{**c, "header": names[c["target_column"]]} for c in r["harrier_candidates"][:5]]
        result.append({"child_column": r["child_column"], "child_header": r["original_header"],
                       "target_column": r["final_target"], "target_header": names.get(r["final_target"]),
                       "proposed_target": r["target"],
                       "decision": r["decision"], "reason": r["decision_note"] or review.DECISIONS[r["decision"]],
                       "triggers": [review.TRIGGERS[t] for t in r["trigger_reasons"]], "candidates": candidates,
                       "harrier_candidates": compared, "llm_review": r["deepseek"], "deepseek": r["deepseek"]})
    return result


def load_table(path, client, hints=()):
    sheets = read_sheets(path)
    sheet, row = locate_header(sheets, client, hints)
    return Table(sheets[sheet], sheet, row)


def vector_model_dir():
    return Path(os.getenv("HARRIER_MODEL_DIR", ROOT / "models" / "harrier-oss-v1-0.6b"))


class MatchedPlanner(Planner):
    """Reuse hierarchy expansion, file indexing and conflict checks from the GUI tool."""

    def __init__(self, folder, client, aliases, confirmed, excluded):
        super().__init__(client, folder, excluded=excluded)
        self.aliases, self.confirmed = aliases, confirmed
        if set(confirmed) - {p.name for p in self.index.files}:
            raise ValueError("人工映射里的文件名必须与输入的子 BOM 文件名完全相同")
        self.vectors = ColumnVectors(vector_model_dir())
        self.children, self.built, self.child_errors = {}, {}, {}

    def prepare_master(self, path):
        super().prepare_master(path)
        self.master = Table(self.rows, self.sheet, self.header_row)
        self.col_indices = {c["column"]: i for i, c in enumerate(self.master.columns)}

    def prepare_children(self):
        """先把子表全部读进来、把列文本一次性编码，再进入逐文件映射。

        这样主表列向量只算一次（原先每份子表各算一遍），子表列文本也能合成少数几批编码。
        此阶段只做准备，不写 records：记录顺序仍由展开阶段的访问顺序决定。
        """
        try:
            aliases = matching.normalize_aliases(self.aliases, self.master.columns)
        except ValueError:
            return  # 别名本身有歧义时，交给展开阶段报同一个错
        hints = self.headers + list(self.aliases or {})
        texts = []
        for path in self.index.files:
            try:
                sheets = read_sheets(path)
                sheet, header_row = locate_header(sheets, self.model, hints)
                child = Table(sheets[sheet], sheet, header_row)
            except Exception as exc:  # 读表或定位失败留到被引用时按原语义报 SOURCE_FAILED
                self.child_errors[path] = exc
                continue
            self.children[path] = child
            rows = matching.build_rows(child.columns, self.master.columns, aliases, review.DEFAULTS)
            self.built[path] = rows
            texts.extend(matching.harrier_texts(rows, child.columns, self.master.columns))
        self.vectors.ensure(texts)

    def source(self, path):
        if path not in self.cache:
            try:
                self.cache[path] = self.map_child(path)
            except ValueError as exc:
                self.cache[path] = exc
        data = self.cache[path]
        if isinstance(data, Exception):
            raise data
        return data

    def review_details(self, path, child, row, rows):
        source = row["child_column"]
        proposed = row["proposed_target"]
        votes = (
            proposed, row["llm_review"].get("target"),
            *(candidate["column"] for candidate in row["candidates"]),
            *(candidate["target_column"] for candidate in row["harrier_candidates"]),
        )
        targets = [
            {"workbook_role": "master_bom", "sheet": self.sheet, "header_row": self.header_row,
             "column": letter, "cell": f"{letter}{self.header_row}",
             "header": self.master.columns[self.col_indices[letter]]["header"]}
            for letter in dict.fromkeys(votes) if letter in self.col_indices
        ]
        related = [
            {"column": other["child_column"], "header": other["child_header"],
             "cell": f"{other['child_column']}{child.header}"}
            for other in rows if proposed and other["proposed_target"] == proposed and other["child_column"] != source
        ]
        return {
            **row,
            "source_location": {"file": path.name, "sheet": child.name, "header_row": child.header,
                                "column": source, "cell": f"{source}{child.header}", "header": row["child_header"]},
            "target_candidates": targets,
            "related_source_columns": related,
        }

    def map_child(self, path):
        hints = self.headers + list(self.aliases or {})
        child = self.children.get(path)
        if child is None:
            error = self.child_errors.get(path)
            if isinstance(error, Exception):
                raise error
            child = load_table(path, self.model, hints)
        self.record("notice", "CHILD_HEADER", "已定位子表表头", file=path.name, sheet=child.name, header_row=child.header)
        rows = recognize(self.master, child, self.aliases, self.model, self.vectors, self.built.pop(path, None))
        confirmed = self.confirmed.get(path.name, {})
        if set(confirmed) - {r["child_column"] for r in rows}:
            raise ValueError(f"{path.name} 的人工映射含有不存在的子表列")
        pairs, pending = {}, []
        for i, r in enumerate(rows):
            col = r["child_column"]
            target = confirmed.get(col, r["target_column"])
            if col not in confirmed and r["decision"] == "review":
                pending.append(self.review_details(path, child, r, rows))
                continue
            if target is None:
                continue  # An explicit null means the reviewer chose to omit this column.
            if target not in self.col_indices:
                raise ValueError(f"{path.name} 的目标列 {target} 不存在")
            j = self.col_indices[target]
            if self.headers[j] in self.excluded:
                continue
            if j in pairs.values():
                raise ValueError(f"{path.name} 有多个子表列选择了主表 {target}")
            pairs[i] = j
            self.record("mapping", "FIELD_MAPPING", f"{col} -> {target}", file=path.name,
                        source=col, target=target, decision="confirmed" if col in confirmed else r["decision"])
        mapped = {self.headers[j] for j in pairs.values()}
        missing = [name for name in (self.item, self.position) if name and name not in mapped]
        if pending:
            self.record("warning", "REVIEW_COLUMNS", "请用户确认以下列的对应关系，再重新调用合并",
                        file=path.name, requires_user_confirmation=True, columns=pending,
                        skipped=bool(missing))
        if missing:
            # 关键列待确认：本次先不写这份子表（没有它连行都定不了），但不是错误
            if pending:
                return []
            raise MappingIncomplete(f"{path.name} 缺少关键字段 {missing[0]} 的映射")
        output = []
        for n, values in enumerate(child.rows[child.header:], child.header + 1):
            row = PlanRow([None] * len(self.headers))
            row.source_row = n
            for i, j in pairs.items():
                if i < len(values):
                    row[j] = values[i]
            if not any(v not in (None, "") for v in values):
                continue
            if normalize_id(row[self.headers.index(self.item)]):
                row.risk = "warning" if pending else None
            else:
                # 编号空但其余有值：照写进总 BOM（多为编号合并单元格的续行），只是不能当父件
                row.risk = "warning" if pending else "notice"
                self.record("notice", "EMPTY_ITEM_ID_KEEP", "子项编号为空，已按原位置写入", file=path.name, row=n)
            output.append(row)
        if not output:
            # 表头后一行可用数据都没有：与"这份零件本来没有子件"必须区分开
            self.record("warning", "EMPTY_CHILDREN", "子表没有可写入的行", file=path.name)
        return output


def plan_merge(master_path, folder, aliases, confirmed, excluded, mapping_mode, language):
    client = model_client()
    if mapping_mode == "model":
        if confirmed or aliases:
            raise ValueError("使用别名或人工映射请选择 columns 模式")
        planner = Planner(client, folder, language=language, excluded=excluded)
    else:
        planner = MatchedPlanner(folder, client, aliases, confirmed, excluded)
    planner.prepare_master(master_path)
    if isinstance(planner, MatchedPlanner):
        planner.prepare_children()
    ops = planner.plan()
    cache = getattr(planner.model, "cache", None)
    if cache is not None:
        print(f"模型请求缓存：命中 {cache.hits} 次，新建 {cache.misses} 次。", flush=True)
    # Only send logical filenames back to the client.
    for r in planner.records:
        if "file" in r:
            r["file"] = Path(r["file"]).name
        if "files" in r:
            r["files"] = [Path(p).name for p in r["files"]]
    return planner.sheet, planner.header_row, ops, planner.records
