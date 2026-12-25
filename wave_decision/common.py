# -*- coding: utf-8 -*-
"""跨模块共用的小工具。"""

from __future__ import annotations

from datetime import datetime, timedelta

from config import SLOTS, as_str


def slot_end(start_at: str, slot: str) -> str:
    """返回任务所属计划时段的结束时间（ISO 8601，带时区）。"""
    dt = datetime.fromisoformat(start_at)
    end_h, end_m, next_day = SLOTS[slot]
    end = dt.replace(hour=end_h, minute=end_m, second=0, microsecond=0)
    if next_day:
        end += timedelta(days=1)
    return end.isoformat(timespec="seconds")


def build_indexes(norm):
    """订单/任务/事件的快速索引。"""
    orders_by_id = {as_str(o["order_id"]): o for o in norm["orders"]}
    tasks_by_order = {}
    for t in norm["tasks"]:
        tasks_by_order.setdefault(as_str(t["order_id"]), []).append(t)
    events = sorted(norm["events"], key=lambda e: (as_str(e["time"]), as_str(e["event_id"])))
    return orders_by_id, tasks_by_order, events


def sorted_unique(items):
    return sorted(set(items))


def order_geometry(order, tasks_by_order, locations):
    """订单的库区/巷道集合与主巷道。"""
    pending = [
        t for t in tasks_by_order.get(as_str(order["order_id"]), [])
        if as_str(t["status"]) == "待执行"
    ]
    aisle_count = {}
    for t in pending:
        a = as_str(locations[as_str(t["start_location"])]["aisle"])
        aisle_count[a] = aisle_count.get(a, 0) + 1
    if not aisle_count:
        return set(), set(), "", ""
    primary_aisle = sorted(aisle_count.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
    areas, aisles = set(), set()
    for t in pending:
        loc = locations[as_str(t["start_location"])]
        areas.add(as_str(loc["area"]))
        aisles.add(as_str(loc["aisle"]))
    primary_area = next(
        (as_str(locations[as_str(t["start_location"])]["area"]) for t in pending
         if as_str(locations[as_str(t["start_location"])]["aisle"]) == primary_aisle),
        "",
    )
    return areas, aisles, primary_area, primary_aisle


def orders_geometry(order_ids, tasks_by_order, locations):
    areas, aisles = set(), set()
    for oid in order_ids:
        a, s, _, _ = order_geometry({"order_id": oid}, tasks_by_order, locations)
        areas |= a
        aisles |= s
    return sorted_unique(areas), sorted_unique(aisles)


def order_task_ids(order_id, tasks_by_order):
    return [
        as_str(t["task_id"])
        for t in tasks_by_order.get(order_id, [])
        if as_str(t["status"]) == "待执行"
    ]


def fmt_num(v):
    fv = float(v)
    if fv.is_integer():
        return str(int(fv))
    return f"{fv:g}"
