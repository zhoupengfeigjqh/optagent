# -*- coding: utf-8 -*-
"""读取输入工作簿（六个 sheet）并做结构与引用校验。"""

from __future__ import annotations

from openpyxl import load_workbook

from config import (
    AVAILABILITY,
    DEVICE_TYPES,
    EVENT_ACTIONS,
    EVENT_OBJECT_TYPES,
    EVENT_SOURCES,
    LOCATION_TYPES,
    ORDER_TYPES,
    SEVERITY_LEVELS,
    SLOTS,
    TASK_TYPES,
    VALID_ORDER_STATUS,
    VALID_TASK_STATUS,
    as_str,
)


SHEET_ORDERS = "出库订单"
SHEET_TASKS = "硬件任务"
SHEET_LOCATIONS = "库位库区"
SHEET_DEVICES = "设备工位状态"
SHEET_STRATEGY = "策略配置"
SHEET_EVENTS = "拥堵事件"
REQUIRED_SHEETS = [SHEET_ORDERS, SHEET_TASKS, SHEET_LOCATIONS, SHEET_DEVICES, SHEET_STRATEGY, SHEET_EVENTS]


def _rows(ws):
    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        return []
    headers = [as_str(h) for h in rows[0]]
    out = []
    for r in rows[1:]:
        if all(v is None or str(v).strip() == "" for v in r):
            continue
        out.append({headers[i]: r[i] for i in range(len(headers))})
    return out


def _f(v):
    return None if v is None or str(v).strip() == "" else float(v)


def _i(v):
    return None if v is None or str(v).strip() == "" else int(v)


def load_input(workbook_path: str) -> dict:
    wb = load_workbook(workbook_path, data_only=True, read_only=True)
    try:
        return _load_from_workbook(wb)
    finally:
        # read_only 模式持有文件句柄；不关闭会导致临时文件无法删除（Windows 下直接报错）
        wb.close()


def _load_from_workbook(wb) -> dict:
    missing = [s for s in REQUIRED_SHEETS if s not in wb.sheetnames]
    if missing:
        raise ValueError(f"输入工作簿缺少 sheet：{missing}")

    orders = [
        {
            "order_id": as_str(r.get("订单号")),
            "material_voucher": as_str(r.get("物料凭证号")),
            "type": as_str(r.get("出库单类型")),
            "status": as_str(r.get("出库单状态")),
            "creator": as_str(r.get("制单人")),
            "movement_type": as_str(r.get("移动类型")),
            "priority": _i(r.get("优先级")),
            "mrp": as_str(r.get("MRP控制者")),
            "station": as_str(r.get("下发工位")),
            "urgency": as_str(r.get("订单紧急度*")),
            "slot": as_str(r.get("计划时段*")),
            "details": _i(r.get("物料明细数*")),
        }
        for r in _rows(wb[SHEET_ORDERS])
    ]

    tasks = [
        {
            "task_id": as_str(r.get("任务编号")),
            "container": as_str(r.get("容器号")),
            "status": as_str(r.get("任务状态")),
            "start_location": as_str(r.get("起始库位")),
            "target_location": as_str(r.get("目标库位")),
            "info": as_str(r.get("任务信息")),
            "priority": _i(r.get("优先级")),
            "task_type": as_str(r.get("硬件任务类型")),
            "order_id": as_str(r.get("关联订单号*")),
            "start_at": as_str(r.get("计划开始时间*")),
        }
        for r in _rows(wb[SHEET_TASKS])
    ]

    locations = {
        as_str(r.get("库位")): {
            "area": as_str(r.get("库区")),
            "aisle": as_str(r.get("巷道")),
            "station": as_str(r.get("工位")),
            "type": as_str(r.get("库位类型")),
            "available": as_str(r.get("可用状态")),
        }
        for r in _rows(wb[SHEET_LOCATIONS])
    }

    devices = {}
    for r in _rows(wb[SHEET_DEVICES]):
        linked = as_str(r.get("关联工位*"))
        devices[as_str(r.get("设备/工位ID"))] = {
            "type": as_str(r.get("类型")),
            "occupancy": _f(r.get("占用率")),
            "status": as_str(r.get("可用状态")),
            "capacity": _f(r.get("产能")),
            "current_tasks": _i(r.get("当前任务数")),
            "updated_at": as_str(r.get("更新时间")),
            "linked_stations": [s for s in linked.split(";") if s.strip()] if linked else [],
            "backup": as_str(r.get("备选工位*")),
        }

    strategy_rows = _rows(wb[SHEET_STRATEGY])
    enabled = [r for r in strategy_rows if as_str(r.get("是否启用")).strip().lower() in ("是", "1", "true")]
    if not enabled:
        raise ValueError("策略配置中未找到任何“是否启用=是”的策略。")
    if len({as_str(r.get("策略编码")) for r in enabled}) != 1:
        raise ValueError("策略配置中只允许启用一个策略。")
    s0 = enabled[0]
    strategy = {
        "code": as_str(s0.get("策略编码")),
        "name": as_str(s0.get("策略名")),
        "version": as_str(s0.get("版本号")),
        "params": {as_str(r.get("参数名")): as_str(r.get("参数值")) for r in enabled},
    }

    events = [
        {
            "event_id": as_str(r.get("事件ID")),
            "time": as_str(r.get("事件时间")),
            "action": as_str(r.get("事件动作")),
            "object_type": as_str(r.get("对象类型")),
            "object_id": as_str(r.get("对象ID")),
            "occupancy": _f(r.get("占用率")),
            "backlog": _i(r.get("积压任务数")),
            "wait_sec": _i(r.get("等待时长")),
            "source": as_str(r.get("来源")),
            "severity": as_str(r.get("严重等级")),
        }
        for r in _rows(wb[SHEET_EVENTS])
    ]

    return {"orders": orders, "tasks": tasks, "locations": locations, "devices": devices, "events": events, "strategy": strategy}


def validate_and_normalize(raw: dict):
    report = []
    fatal = False

    def add(level, item, detail):
        report.append({"级别": level, "校验项": item, "说明": detail})

    orders, tasks = raw["orders"], raw["tasks"]
    locations, devices, events = raw["locations"], raw["devices"], raw["events"]

    for key, rows in [("order_id", orders), ("task_id", tasks), ("event_id", events)]:
        ids = [as_str(r[key]) for r in rows]
        dup = sorted({x for x in ids if ids.count(x) > 1})
        if dup:
            fatal = True
            add("ERROR", key, f"主键重复：{dup}")

    for o in orders:
        oid = as_str(o["order_id"])
        if o["type"] not in ORDER_TYPES:
            fatal = True; add("ERROR", oid, f"出库单类型非法：{o['type']}")
        if o["status"] not in VALID_ORDER_STATUS:
            add("WARN", oid, f"出库单状态非有效值，将被过滤：{o['status']}")
        if o["urgency"] not in ("高", "中", "低"):
            fatal = True; add("ERROR", oid, f"订单紧急度非法：{o['urgency']}")
        if o["slot"] not in SLOTS:
            fatal = True; add("ERROR", oid, f"计划时段非法：{o['slot']}")
        if o["priority"] is None or not (1 <= int(o["priority"]) <= 5):
            fatal = True; add("ERROR", oid, f"订单优先级应为 1—5：{o['priority']}")
        if o["details"] is None or int(o["details"]) <= 0:
            fatal = True; add("ERROR", oid, f"物料明细数应为正整数：{o['details']}")
        if o["station"] not in devices:
            fatal = True; add("ERROR", oid, f"下发工位不存在：{o['station']}")

    order_ids = {as_str(o["order_id"]) for o in orders}
    for t in tasks:
        tid = as_str(t["task_id"])
        if t["status"] not in VALID_TASK_STATUS:
            add("WARN", tid, f"任务状态非待执行，将被排除：{t['status']}")
        if t["task_type"] not in TASK_TYPES:
            fatal = True; add("ERROR", tid, f"硬件任务类型非法：{t['task_type']}")
        if t["priority"] is None or not (1 <= int(t["priority"]) <= 5):
            fatal = True; add("ERROR", tid, f"任务优先级应为 1—5：{t['priority']}")
        if t["order_id"] not in order_ids:
            fatal = True; add("ERROR", tid, f"关联订单号不存在：{t['order_id']}")
        if t["start_location"] not in locations:
            fatal = True; add("ERROR", tid, f"起始库位不存在：{t['start_location']}")
        if t["target_location"] not in locations:
            fatal = True; add("ERROR", tid, f"目标库位不存在：{t['target_location']}")

    for lid, loc in locations.items():
        if loc["type"] not in LOCATION_TYPES:
            fatal = True; add("ERROR", lid, f"库位类型非法：{loc['type']}")
        if loc["available"] not in AVAILABILITY:
            fatal = True; add("ERROR", lid, f"可用状态非法：{loc['available']}")
        if loc["type"] == "工位交接位" and not loc["station"]:
            fatal = True; add("ERROR", lid, "工位交接位必须填写对应工位。")

    for did, d in devices.items():
        if d["type"] not in DEVICE_TYPES:
            fatal = True; add("ERROR", did, f"设备类型非法：{d['type']}")
        if d["status"] not in AVAILABILITY:
            fatal = True; add("ERROR", did, f"可用状态非法：{d['status']}")
        if d["occupancy"] is None or not (0.0 <= float(d["occupancy"]) <= 1.0):
            fatal = True; add("ERROR", did, f"占用率应为 0—1：{d['occupancy']}")

    aisles = {loc["aisle"] for loc in locations.values()}
    for e in events:
        eid = as_str(e["event_id"])
        if e["action"] not in EVENT_ACTIONS:
            fatal = True; add("ERROR", eid, f"事件动作非法：{e['action']}")
        if e["object_type"] not in EVENT_OBJECT_TYPES:
            fatal = True; add("ERROR", eid, f"对象类型非法：{e['object_type']}")
        if e["source"] not in EVENT_SOURCES:
            fatal = True; add("ERROR", eid, f"来源非法：{e['source']}")
        if e["severity"] not in SEVERITY_LEVELS:
            fatal = True; add("ERROR", eid, f"严重等级非法：{e['severity']}")
        if e["object_type"] in ("工位", "输送线") and e["object_id"] not in devices:
            fatal = True; add("ERROR", eid, f"事件对象设备不存在：{e['object_id']}")
        if e["object_type"] == "巷道" and e["object_id"] not in aisles:
            fatal = True; add("ERROR", eid, f"事件对象巷道不存在：{e['object_id']}")

    if fatal:
        return None, report
    if not report:
        add("INFO", "整体", "结构、枚举、引用、值域校验通过。")
    return raw, report
