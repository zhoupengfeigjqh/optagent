# -*- coding: utf-8 -*-
"""分时段波次预切分（wave_pre_split）。"""

from __future__ import annotations

import math

from common import build_indexes, order_geometry, orders_geometry
from config import ORDER_TYPES, SLOT_CODE, SLOT_ORDER, as_str

TYPE_ORDER = ["容器出库", "拣货出库", "盘点出库"]
URGENCY_ORDER = {"高": 0, "中": 1, "低": 2}


def _station_ok(order, devices, runtime):
    d = devices.get(as_str(order["station"]))
    if d is None:
        return False, "工位不存在"
    if as_str(d["type"]) != "工位":
        return False, "设备类型非工位"
    if as_str(d["status"]) != "可用":
        return False, "工位不可用"
    if d["capacity"] is None or float(d["capacity"]) <= 0:
        return False, "工位产能非正"
    if float(d["occupancy"]) >= float(runtime["trigger_station_occupancy"]):
        return False, "工位占用率超新增波次阈值"
    return True, ""


def wave_pre_split(norm, strategy):
    runtime = strategy["runtime"]
    _, tasks_by_order, _ = build_indexes(norm)
    locations, devices = norm["locations"], norm["devices"]

    eligible, unassigned = [], []
    for o in norm["orders"]:
        if as_str(o["status"]) != "已审批":
            unassigned.append({"order_id": as_str(o["order_id"]), "reason": "非已审批"})
            continue
        if not any(as_str(t["status"]) == "待执行" for t in tasks_by_order.get(as_str(o["order_id"]), [])):
            unassigned.append({"order_id": as_str(o["order_id"]), "reason": "无待执行任务"})
            continue
        ok, reason = _station_ok(o, devices, runtime)
        if not ok:
            unassigned.append({"order_id": as_str(o["order_id"]), "reason": reason})
            continue
        eligible.append(o)

    groups = {}
    for o in eligible:
        areas, aisles, pa, psl = order_geometry(o, tasks_by_order, locations)
        key = (as_str(o["slot"]), as_str(o["type"]), as_str(o["station"]), pa, psl)
        groups.setdefault(key, []).append((o, areas, aisles, pa, psl))

    group_keys = sorted(
        groups.keys(),
        key=lambda k: (SLOT_ORDER.index(k[0]), TYPE_ORDER.index(k[1]), k[2], k[3], k[4]),
    )

    waves = []
    order_initial_wave = {}
    wave_counter = 0

    for slot, otype, station, pa, psl in group_keys:
        items = sorted(
            groups[(slot, otype, station, pa, psl)],
            key=lambda x: (URGENCY_ORDER[as_str(x[0]["urgency"])], int(x[0]["priority"]), as_str(x[0]["order_id"])),
        )
        capacity = float(devices[station]["capacity"])
        cur_orders, cur_details = [], 0

        def flush():
            nonlocal cur_orders, cur_details, wave_counter
            if not cur_orders:
                return
            wave_counter += 1
            wid = f"W{wave_counter:02d}"
            areas, aisles = orders_geometry(cur_orders, tasks_by_order, locations)
            waves.append({
                "wave_id": wid, "time_slot": slot, "time_slot_code": SLOT_CODE[slot],
                "type": otype, "type_code": ORDER_TYPES[otype],
                "orders": list(cur_orders), "order_count": len(cur_orders), "detail_count": cur_details,
                "workstation": station, "areas": areas, "aisles": aisles,
                "primary_area": pa, "primary_aisle": psl,
                "estimated_min": math.ceil(cur_details / capacity * 60),
                "oversize": cur_details > int(runtime["wave_max_details"]),
                "is_split_batch": False, "root_id": wid, "source_wave_ids": None,
            })
            for oid in cur_orders:
                order_initial_wave[oid] = wid
            cur_orders, cur_details = [], 0

        for o, *_ in items:
            details = int(o["details"])
            if cur_orders and (
                len(cur_orders) + 1 > int(runtime["wave_max_orders"])
                or cur_details + details > int(runtime["wave_max_details"])
            ):
                flush()
            cur_orders.append(as_str(o["order_id"]))
            cur_details += details
        flush()

    return {
        "waves": waves,
        "unassigned": unassigned,
        "eligible_order_ids": [as_str(o["order_id"]) for o in eligible],
        "order_initial_wave": order_initial_wave,
    }
