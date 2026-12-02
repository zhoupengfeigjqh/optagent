"""Create an auditable expansion plan; never mutate source files."""
from pathlib import Path

from .contracts import validate_detection, validate_mapping
from .files import MODEL_PREVIEW_ROWS, FileIndex, headers_at, normalize_id, previews, read_sheets
from .headers import validate_location
from .model import DETECT_PROMPT, MAP_PROMPT


class Planner:
    def __init__(self, model, folder, language='en', suffix_regex=r'_\d{2}_[0-9A-Za-z]+', excluded=()):
        self.model, self.language, self.excluded = model, language, tuple(excluded)
        self.index = FileIndex(folder, suffix_regex)
        self.records, self.cache, self.unmatched = [], {}, 0
        self.expanded_count = 0

    def record(self, level, code, message, **details):
        self.records.append({'level': level, 'code': code, 'message': str(message), **details})

    def prepare_master(self, path):
        sheets = read_sheets(path)
        detect = self.model.ask(DETECT_PROMPT, {'sheets': previews(sheets)})
        self.sheet, self.header_row = validate_location(sheets, detect)
        self.headers = headers_at(sheets, self.sheet, self.header_row)
        self.item, self.position = validate_detection(detect, self.headers)
        if set(self.excluded) - set(self.headers) or self.item in self.excluded or self.position in self.excluded:
            raise ValueError('排除列不能包括关键字段或不存在的列')
        self.rows = sheets[self.sheet]
        self.record('notice', 'MASTER_HEADER', '已定位主表表头和关键字段', sheet=self.sheet,
                    header_row=self.header_row, item_column=self.item, position_column=self.position)
        if not self.position:
            self.record('warning', 'POSITION_FIELD_MISSING', '主表没有位置号字段，使用父项和物料编号匹配')
        for msg in detect['warnings']:
            self.record('warning', 'MASTER_DETECTION', msg)
        return detect

    def source(self, path):
        path = Path(path)
        if path in self.cache:
            result = self.cache[path]
            if isinstance(result, Exception):
                raise result
            return result
        try:
            sheets = read_sheets(path)
            reply = self.model.ask(MAP_PROMPT, {'target_headers': self.headers,
                'target_samples': self.rows[self.header_row:min(self.header_row + 4, MODEL_PREVIEW_ROWS)],
                'target_item_column': self.item, 'target_position_column': self.position,
                'excluded_target_columns': list(self.excluded), 'preferred_description_language': self.language,
                'source_sheets': previews(sheets)})
            source_sheet, source_row = validate_location(sheets, reply)
            source_headers = headers_at(sheets, source_sheet, source_row)
            self.record('notice', 'CHILD_HEADER', '已定位子表表头', file=path.name, sheet=source_sheet, header_row=source_row)
            pairs = validate_mapping(reply, source_headers, self.headers, self.item, self.position, self.excluded)
            cols = [(source_headers.index(a), self.headers.index(b)) for a, b in pairs]
            item_source = next(a for a, b in pairs if b == self.item)
            source_item_index = source_headers.index(item_source)
            rows = []
            for row_number, row in enumerate(sheets[source_sheet][source_row:], source_row + 1):
                value = row[source_item_index] if source_item_index < len(row) else None
                if not normalize_id(value):
                    if any(v not in ('', None) for v in row):
                        self.record('warning', 'EMPTY_ITEM_ID', '子项编号为空，已跳过该行', file=str(path), row=row_number)
                    continue
                output = [None] * len(self.headers)
                for s, t in cols:
                    if s < len(row) and row[s] not in ('', None):
                        output[t] = row[s]
                rows.append(output)
            for msg in reply['warnings']:
                self.record('warning', 'MAPPING_WARNING', msg, file=str(path))
            for a, b in pairs:
                self.record('mapping', 'FIELD_MAPPING', f'{a} -> {b}', file=str(path), source=a, target=b)
            missing = [h for h in self.headers if h and h not in {b for _, b in pairs} and h not in self.excluded]
            if missing:
                self.record('warning', 'UNMAPPED_FIELDS', '未映射目标字段，新行留空', file=str(path), fields=missing)
            result = rows
        except Exception as exc:
            self.cache[path] = exc
            raise
        self.cache[path] = result
        return result

    def expand(self, row, ancestors, depth=0):
        item_idx = self.headers.index(self.item)
        item = row[item_idx] if item_idx < len(row) else None
        path, status = self.index.resolve(item)
        if status == 'missing':
            self.unmatched += 1
            return []
        if status == 'empty':
            self.record('warning', 'EMPTY_ITEM_ID', '编号为空，不自动展开')
            return []
        if status == 'ambiguous':
            self.record('error', 'MULTIPLE_FILES', '存在多个候选文件', item=str(item), files=[str(p) for p in path])
            return []
        if path in ancestors:
            self.record('error', 'CIRCULAR_REFERENCE', '检测到循环引用，已停止此分支', item=str(item), file=str(path))
            return []
        if depth >= 50:
            self.record('error', 'DEPTH_LIMIT', '超过最大展开深度', item=str(item), file=str(path))
            return []
        if status == 'suffix':
            self.record('notice', 'SUFFIX_MATCH', '使用版本后缀匹配', item=str(item), file=str(path))
        try:
            children = self.source(path)
        except Exception as exc:
            self.record('error', 'SOURCE_FAILED', exc, item=str(item), file=str(path))
            return []
        # If child IDs already appear anywhere in the original master, the flat table
        # does not prove their parent. Refuse this branch rather than duplicate/update
        # a row belonging to a different parent.
        usable = []
        for child in children:
            candidate, candidate_status = self.index.resolve(child[item_idx], mark_used=False)
            if candidate_status in ('exact', 'suffix') and candidate in ancestors + [path]:
                self.record('error', 'CIRCULAR_REFERENCE', '检测到循环引用，已停止此分支',
                            item=str(child[item_idx]), file=str(candidate))
            else:
                usable.append(child)
        children = usable
        original = {normalize_id(r[item_idx]) for r in self.rows[self.header_row:] if item_idx < len(r)}
        original.discard('')  # 编号为空的行不参与父子归属判定
        overlap = [r[item_idx] for r in children if normalize_id(r[item_idx]) in original]
        if overlap:
            self.record('warning', 'AMBIGUOUS_EXISTING_HIERARCHY',
                        '主表已有相同编号，无法仅凭平面表确定父子归属；此分支未自动修改',
                        item=str(item), file=str(path), candidates=[str(x) for x in overlap])
            return []
        output = []
        seen = {}
        pos_idx = self.headers.index(self.position) if self.position else None
        for child in children:
            if not normalize_id(child[item_idx]):
                continue
            key = (normalize_id(child[item_idx]), normalize_id(child[pos_idx]) if pos_idx is not None else '')
            seen[key] = seen.get(key, 0) + 1
        for child in children:
            has_id = bool(normalize_id(child[item_idx]))
            key = (normalize_id(child[item_idx]), normalize_id(child[pos_idx]) if pos_idx is not None else '')
            if has_id and seen[key] > 1:
                self.record('warning', 'DUPLICATE_SOURCE_ITEM', '子表中编号和位置号重复，已跳过', item=str(child[item_idx]), file=str(path))
                continue
            if has_id and self.position:
                pos = child[self.headers.index(self.position)]
                if pos in ('', None):
                    self.record('warning', 'EMPTY_POSITION', '子项位置号为空，已跳过', item=str(child[item_idx]), file=str(path))
                    continue
            self.expanded_count += 1
            if self.expanded_count > 100000:
                raise ValueError('单次合并展开超过 10 万行，请按主装配分批处理')
            output.append(child)
            if has_id:
                output.extend(self.expand(child, ancestors + [path], depth + 1))
        return output

    def plan(self):
        operations = []
        for row_number in range(self.header_row + 1, len(self.rows) + 1):
            row = self.rows[row_number - 1]
            if not any(v not in ('', None) for v in row):
                continue
            expanded = self.expand(row, [])
            if expanded:
                operations.append({'after_row': row_number, 'rows': expanded})
        for path in self.index.files:
            if path not in self.index.used:
                self.record('notice', 'UNREFERENCED_FILE', '处理过程中未引用的子 BOM 文件', file=str(path))
        self.record('notice', 'UNMATCHED_COUNT', f'未匹配子文件的编号数量: {self.unmatched}')
        return operations
