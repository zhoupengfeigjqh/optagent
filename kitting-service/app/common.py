"""四个环节共享的参数、目录和数据口径。"""
from datetime import date
from pathlib import Path
import json

ROOT = Path(__file__).resolve().parent
STAGES = ("01_齐套缺口计算", "02_专用件共现分析", "03_理货任务生成", "04_理货任务排序")
CHILD = "子件物料【list】"
FLAG = "专用/公用件标识"


def settings():
    params = json.loads((ROOT / "参数.json").read_text(encoding="utf-8-sig"))
    for key in ("天数", "最少共现", "每格秒", "每站拣选秒", "整托装卸秒", "最多移托"):
        if type(params[key]) is not int or params[key] < int(key == "天数"):
            raise ValueError(f"参数不合法：{key}")
    slots = json.loads((ROOT / STAGES[2] / "模拟库位.json").read_text(encoding="utf-8-sig"))
    return params, slots


def window_rows(rows, params):
    """窗口含起始日、不含结束日。ISO 日期字符串可以直接按时间排序。"""
    start = date.fromisoformat(params["起始日"])
    dates, selected = {}, []
    for row in rows:
        order, day = row["订单号"], row["计划开始日期"]
        if not order or not row[CHILD] or dates.setdefault(order, day) != day:
            raise ValueError(f"订单号、子件或开工日异常：{order}")
        if 0 <= (date.fromisoformat(day) - start).days < params["天数"]:
            selected.append(row)
    return sorted(selected, key=lambda row: (row["计划开始日期"], row["订单号"]))
