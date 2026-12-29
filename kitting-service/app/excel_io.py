"""Python 工作流的 Excel 适配层。每张表对应一组字典，算法只接触业务字段。"""
from datetime import date, datetime
from math import isclose
from io import BytesIO
from unicodedata import east_asian_width

from openpyxl import Workbook, load_workbook
from openpyxl.formatting.rule import CellIsRule
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

# 无记录时也要保留列名，供下游读取。
HEADERS = {
    "生产订单备料": "订单号 计划开始日期 母件物料 子件物料【list】 单位 需求数 本次发料数 库存地点 批次 WBS号 发料备注",
    "库存": "物料号 批次 库存数量 WBS号 库存地点 库位 箱号 托盘号 专用/公用件标识",
    "齐套缺口清单": "订单号 物料 需求数 本次发料数 待发数 可用库存 分配数 缺口数 原因 订单状态 计划开始日期 批次 WBS号 库存地点 单位",
    "同订单专用件共现关系表": "专用件组合 共现频次 支持度 提升度 进入理货 订单号 物料甲 物料乙 甲订单数 乙订单数 总订单数",
    "WMS库存理货任务": "任务号 物料 批次 源库位 目标库位 理货动作 数量 关联订单 箱号 托盘号 库存地点 WBS号 专用件组合 前置任务 最早开工日 拣选节省秒 搬运秒 净节省秒",
    "带优先级的理货任务清单": "执行顺序 任务号 优先级 排序依据 前置任务 物料 源库位 目标库位 理货动作 数量 批次 WBS号 库存地点 箱号 托盘号 专用件组合 最早开工日 拣选节省秒 搬运秒 净节省秒 关联订单",
}


# 新增列按名称读取，原有输入及输出表头均不变。
ORDER_EXTRA = "订单行号 订单状态 累计实际已发数量 已齐套回库数量 分拣在制数量 要求齐套完成时间 出库窗口开始时间 出库窗口结束时间 后续作业秒 安全缓冲秒".split()
STOCK_EXTRA = "库存明细ID 库存状态 托盘业务类型 锁定数量 锁定订单号 可自由分配数量 托盘作业状态 库存快照时间 预留明细 记录类型".split()
ROUTE_EXTRA = "巷道号 堆垛机编号 接驳口编号 可达工位编号 容量上限 取托秒 余料回库秒 移位行走秒 启用状态 运行状态 最早可用时间 接驳状态 工位容量".split()
INPUT_EXTRA = {"生产订单备料": ORDER_EXTRA, "库存": STOCK_EXTRA + ROUTE_EXTRA}


def input_cell(name, key, value):
    if key in INPUT_EXTRA.get(name, ()):
        if isinstance(value, datetime):
            return value.isoformat(sep=" ", timespec="seconds")
        if isinstance(value, date):
            return value.isoformat() + " 00:00:00"
        if isinstance(value, str):
            return value.strip()
    return normalize(value)


def normalize(value):
    if isinstance(value, (date, datetime)):
        return value.strftime("%Y-%m-%d")
    return "" if value is None else value


def read_book(path, sheets=None, *, max_rows=None):
    book = load_workbook(path, data_only=True, read_only=True, keep_links=False)
    data = {}
    try:
        for name in sheets or book.sheetnames:
            if name not in book.sheetnames:
                raise ValueError(f"输入缺少工作表「{name}」，现有工作表：{book.sheetnames}")
            sheet = book[name]
            if max_rows and ((sheet.max_row or 0)>max_rows+1 or (sheet.max_column or 0)>32):
                raise ValueError(f"{name} 超出行列数限制，请清理多余格式或拆分工作簿")
            rows = sheet.values
            keys = list(next(rows, ()))
            expected = HEADERS[name].split()
            if not all(isinstance(k, str) and k.strip() for k in keys) or len(set(keys)) != len(keys):
                raise ValueError(f"{name} 存在空白或重复列名")
            missing = set(expected) - set(keys)
            unknown = set(keys) - set(expected) - set(INPUT_EXTRA.get(name, ()))
            if missing or unknown:
                raise ValueError(f"{name} 表头不匹配，缺少 {sorted(missing)}，未知 {sorted(unknown)}")
            if name in INPUT_EXTRA and set(keys)==set(expected) and set(book.sheetnames) & {
                    "订单进度", "库存状态", "预留明细", "库位路线", "作业资源"}:
                raise ValueError(f"{name} 检测到旧版补充页，请使用新版单表模板，避免遗漏补充数据")
            data[name] = []
            for i, row in enumerate(rows, 1):
                if max_rows and i > max_rows:
                    raise ValueError(f"{name} 超过 {max_rows} 行")
                if any(v not in (None, "") for v in row):
                    data[name].append({k: input_cell(name,k,v) for k,v in zip(keys,row)})
    finally:
        book.close()
    return data


def compare(actual, expected):
    """对照两份表的顺序、行数、每行的字段和值。容许 Excel 小数精度差异。"""
    if list(actual) != list(expected):
        raise ValueError("工作表名称或顺序不一致")
    for name, rows in expected.items():
        if len(actual[name]) != len(rows):
            raise ValueError(f"{name} 行数不同")
        for i, (left, right) in enumerate(zip(actual[name], rows), 2):
            if left.keys() != right.keys():
                raise ValueError(f"{name} 字段不一致")
            for k, value in right.items():
                v = left[k]
                if isinstance(v, (int, float)) and isinstance(value, (int, float)):
                    if isclose(v, value, rel_tol=0, abs_tol=1e-10):
                        continue
                if v != value:
                    raise ValueError(f"{name} 第{i}行 {k} 不一致：{v!r} 和 {value!r}")


def width(value):
    return sum(2 if east_asian_width(c) in "FW" else 1 for c in str(value))


def workbook_bytes(data) -> bytes:
    """一次请求只生成一个工作簿，按业务表顺序输出。空表保留表头。"""
    book = Workbook()
    book.remove(book.active)
    blue = PatternFill("solid", fgColor="16435C")
    warn = PatternFill("solid", fgColor="FFD8CB")
    stripe = PatternFill("solid", fgColor="EDF6FA")
    for name, rows in data.items():
        ws = book.create_sheet(name)
        keys = HEADERS[name].split()
        ws.append(keys)
        ws.freeze_panes = "C2" if name == "齐套缺口清单" else "B2"
        ws.row_dimensions[1].height = 25
        for cell in ws[1]:
            cell.fill = blue
            cell.font = Font(color="FFFFFF", bold=True)
            cell.alignment = Alignment(horizontal="center", vertical="center")
        for j, key in enumerate(keys, 1):
            length = max([14, width(key)+6] + [width(row[key])+4 for row in rows])
            letter = get_column_letter(j)
            ws.column_dimensions[letter].width = min(length, 64)
            if key == "缺口数" and rows:
                ws.conditional_formatting.add(f"{letter}2:{letter}{len(rows)+1}",
                    CellIsRule(operator="greaterThan", formula=["0"], fill=warn))
        for i, row in enumerate(rows, 2):
            height = 20
            for j, key in enumerate(keys, 1):
                value = row[key]
                if isinstance(value, str) and len(value) > 32767:
                    raise ValueError(f"{name} 第{i}行 {key} 超出 Excel 单元格长度，请缩短编号或拆分计划窗口")
                if key in ("计划开始日期", "最早开工日"):
                    value = date.fromisoformat(value)
                cell = ws.cell(i, j, value)
                if isinstance(value, str):
                    cell.data_type = "s"
                if key in ("支持度", "提升度"):
                    cell.number_format = "0.0%" if key == "支持度" else "0.0000"
                if i % 2 == 0:
                    cell.fill = stripe
                cell.alignment = Alignment(vertical="center", wrap_text=True)
                height = max(height, 18 * (1 + width(value)//56))
            ws.row_dimensions[i].height = min(height, 400)
        ws.auto_filter.ref = ws.dimensions
    with BytesIO() as buffer:
        book.save(buffer)
        buffer.seek(0)
        compare(read_book(buffer), data)
        return buffer.getvalue()
