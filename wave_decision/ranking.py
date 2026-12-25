# -*- coding: utf-8 -*-
"""动态任务优先级基础排序（task_priority_rank）。"""

from __future__ import annotations

from common import build_indexes
from config import URGENCY_SCORE, as_str, round2, round4


def rank_tasks(norm, strategy, pre_split):
    runtime, weights = strategy["runtime"], strategy["weights"]
    orders_by_id, _, _ = build_indexes(norm)
    locations, devices = norm["locations"], norm["devices"]

    candidates = []
    for t in norm["tasks"]:
        if as_str(t["status"]) != "待执行":
            continue
        o = orders_by_id.get(as_str(t["order_id"]))
        if o is None or as_str(o["status"]) != "已审批":
            continue
        start = locations.get(as_str(t["start_location"]))
        target = locations.get(as_str(t["target_location"]))
        if start is None or as_str(start["available"]) != "可用":
            continue
        if target is None or as_str(target["available"]) != "可用":
            continue
        d = devices.get(as_str(o["station"]))
        if d is None or as_str(d["type"]) != "工位" or as_str(d["status"]) != "可用":
            continue
        if d["capacity"] is None or float(d["capacity"]) <= 0:
            continue
        candidates.append(t)

    load = {}
    for t in candidates:
        a = as_str(locations[as_str(t["start_location"])]["aisle"])
        load[a] = load.get(a, 0) + 1
    min_load = min(load.values()) if load else 1

    target_order_ids = set(strategy["special"].get("target_order_ids", []))
    target_aisle = as_str(strategy["special"].get("target_aisle", ""))

    records = {}
    for t in candidates:
        tid = as_str(t["task_id"])
        o = orders_by_id[as_str(t["order_id"])]
        aisle = as_str(locations[as_str(t["start_location"])]["aisle"])

        U = URGENCY_SCORE[as_str(o["urgency"])]
        P = 0.5 * ((5 - int(o["priority"])) / 4.0) + 0.5 * ((5 - int(t["priority"])) / 4.0)
        B = min_load / float(load[aisle])
        avail = 1.0 if as_str(devices[as_str(o["station"])]["status"]) == "可用" else 0.0
        D = (1 - float(devices[as_str(o["station"])]["occupancy"])) * avail
        Y = float(runtime["type_preference"][as_str(o["type"])])

        factors = {"U": U, "P": P, "B": B, "D": D, "Y": Y}
        contributions = {k: round2(float(weights[k]) * factors[k] * 100) for k in weights}
        score = round2(sum(contributions.values()))

        tier = 0
        if strategy["code"] == "TARGET_ORDER_FIRST" and as_str(o["order_id"]) in target_order_ids:
            tier = 1
        if strategy["code"] == "TARGET_AISLE_FIRST" and aisle == target_aisle:
            tier = 1

        records[tid] = {
            "task_id": tid, "order_id": as_str(o["order_id"]), "aisle": aisle,
            "score": score, "score_factors": {k: round4(factors[k]) for k in factors},
            "score_breakdown": contributions, "weights": dict(weights),
            "start_at": as_str(t["start_at"]), "tier": tier,
            "held": False, "hold_event_ids": set(),
            "initial_wave_id": pre_split["order_initial_wave"].get(as_str(o["order_id"]), ""),
        }

    def key(tid):
        r = records[tid]
        return (-r["tier"], -r["score"], r["start_at"], r["task_id"])

    base_order = sorted(records.keys(), key=key)
    for i, tid in enumerate(base_order, 1):
        records[tid]["initial_rank"] = i

    return {"records": records, "base_order": base_order, "candidate_task_ids": base_order, "load": load, "min_load": min_load}
