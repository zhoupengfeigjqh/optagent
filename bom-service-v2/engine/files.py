"""Read workbook previews and resolve BOM identifiers to filenames."""
from pathlib import Path
import re

import openpyxl
import xlrd

MODEL_PREVIEW_ROWS = 15

def read_sheets(path):
    path = Path(path)
    max_cells = 2_000_000
    if path.suffix.lower() == '.xls':
        book = xlrd.open_workbook(str(path), on_demand=True)
        try:
            sheets, count = {}, 0
            for name in book.sheet_names():
                sheet = book.sheet_by_name(name)
                count += sheet.nrows * sheet.ncols
                if count > max_cells:
                    raise ValueError('工作簿使用区域超过 200 万个单元格')
                sheets[name] = [sheet.row_values(r) for r in range(sheet.nrows)]
            return sheets
        finally:
            book.release_resources()
    if path.suffix.lower() == '.xlsx':
        book = openpyxl.load_workbook(path, read_only=True, data_only=True)
        try:
            result, count = {}, 0
            for sheet in book:
                if (sheet.max_column or 0) * (sheet.max_row or 0) + count > max_cells:
                    raise ValueError('工作簿使用区域超过 200 万个单元格')
                rows = []
                for row in sheet.iter_rows(values_only=True):
                    count += max(1, len(row))
                    if count > max_cells:
                        raise ValueError('工作簿使用区域超过 200 万个单元格')
                    rows.append(list(row))
                result[sheet.title] = rows
            return result
        finally:
            book.close()
    raise ValueError(f'不支持的格式: {path.suffix}')


def previews(sheets):
    return [{'sheet': name, 'rows': [{'row': number, 'values': values}
                                    for number, values in enumerate(rows[:MODEL_PREVIEW_ROWS], 1)]}
            for name, rows in sheets.items()]


def headers_at(sheets, sheet, row):
    if not isinstance(sheet, str) or sheet not in sheets or type(row) is not int or row < 1 or row > len(sheets[sheet]):
        raise ValueError('模型指定的工作表或表头行不存在')
    headers = sheets[sheet][row - 1]
    named = [str(x).strip() for x in headers if x is not None and str(x).strip()]
    if not named or len(named) != len(set(named)):
        raise ValueError('表头为空或含有重复字段，不能自动映射')
    return [str(x).strip() if x is not None else '' for x in headers]


def normalize_id(value):
    if value is None:
        return ''
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return str(value).strip().casefold()


class FileIndex:
    def __init__(self, folder, suffix_regex=r'_\d{2}_[0-9A-Za-z]+'):
        self.root = Path(folder)
        self.files = sorted(p for p in self.root.rglob('*') if p.is_file()
                            and p.suffix.lower() in ('.xls', '.xlsx') and not p.name.startswith('~$'))
        self.suffix = re.compile(suffix_regex, re.I)
        self.used = set()

    def relative(self, path):
        """问题清单里给人看的标识：ZIP 内相对路径，避免同名文件分不清。"""
        try:
            return Path(path).relative_to(self.root).as_posix()
        except ValueError:
            return Path(path).name

    def resolve(self, item, mark_used=True):
        key = normalize_id(item)
        if not key:
            return None, 'empty'
        exact = [p for p in self.files if p.stem.casefold() == key]
        if len(exact) > 1:
            return exact, 'ambiguous'
        if exact:
            if mark_used:
                self.used.add(exact[0])
            return exact[0], 'exact'
        candidates = [p for p in self.files if p.stem.casefold().startswith(key)
                      and self.suffix.fullmatch(p.stem[len(key):])]
        if len(candidates) > 1:
            return candidates, 'ambiguous'
        if candidates:
            if mark_used:
                self.used.add(candidates[0])
            return candidates[0], 'suffix'
        return None, 'missing'
