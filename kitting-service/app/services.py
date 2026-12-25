"""在内存里串联四步计算，让 Excel、JSON 和终端共用同一份结果。"""
from importlib import import_module
from warnings import warn

from common import STAGES
from verify import verify

# 目录名以数字开头，用 import_module 加载各环节的 Python 模块。
allocate = import_module(STAGES[0] + ".allocate").allocate
pairs = import_module(STAGES[1] + ".pairs").pairs
plan = import_module(STAGES[2] + ".moves").plan
sorting = import_module(STAGES[3] + ".sort")
schedule, replay = sorting.schedule, sorting.replay


def calculate(raw, params, slots):
    """输入两张 Excel 表的记录、计划参数及库位。返回四类明细，空结果也是列表。"""
    allocation = allocate(raw, params)
    relations = pairs(raw, params)
    if relations["标识缺失"]:
        missing = "、".join(str(r["物料"]) for r in relations["标识缺失"])
        warn(f"下列物料在库存表缺少专用件标识，未计入共现：{missing}", stacklevel=2)

    move_input = {"库存": raw["库存"], "模拟库位": slots,
                  "订单汇总": allocation["订单汇总"], "预分配明细": allocation["预分配明细"],
                  "共现关系": relations["共现关系"]}
    moves = plan(move_input, params)
    sort_input = {"库存": raw["库存"], "模拟库位": slots, "理货任务": moves["理货任务"]}
    ordered = schedule(sort_input)
    ordered["回放记录"] = replay(sort_input, ordered["执行清单"])
    # 只让通过库存守恒、依赖和库位回放等检查的结果进入输出层。
    verify(raw, params, allocation, relations, moves, ordered, move_input, sort_input)

    orders = {r["订单号"]: r for r in allocation["订单汇总"]}
    gaps = []
    for row in allocation["齐套缺口清单"]:
        order = orders[row["订单号"]]
        gaps.append({**row, "订单状态": order["状态"], "计划开始日期": order["计划开始日期"], "单位": "件"})
    # 分配完成后再调整展示顺序，不影响先后占用库存的计算逻辑。
    gaps.sort(key=lambda r: r["缺口数"] == 0)
    return {
        "齐套缺口清单": gaps,
        "同订单专用件共现关系表": relations["共现关系"],
        "WMS库存理货任务": moves["理货任务"],
        "带优先级的理货任务清单": ordered["执行清单"],
    }
