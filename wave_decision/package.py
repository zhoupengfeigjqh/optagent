# -*- coding: utf-8 -*-
"""组装 execution_package.json（build_execution_package）。"""

from __future__ import annotations

from datetime import datetime, timedelta

from common import build_indexes, slot_end
from config import ORDER_TYPES, SEVERITY_CODE, as_str


def _type_preference_codes(type_preference):
    return {ORDER_TYPES.get(cn, cn): v for cn, v in type_preference.items()}


def build_package(norm, strategy, pre_split, ranking, congestion, measured) -> dict:
    orders_by_id, _, events = build_indexes(norm)
    runtime = strategy["runtime"]
    records = congestion["records"]

    last_time = max((as_str(e["time"]) for e in events), default=None)
    if last_time:
        generated_at = (datetime.fromisoformat(last_time) + timedelta(minutes=5)).isoformat(timespec="seconds")
    else:
        generated_at = "2025-01-01T10:25:00+08:00"
    package_id = "PKG-" + generated_at[:10].replace("-", "") + "-001"

    policy_snapshot = {
        "weights": {k: float(v) for k, v in strategy["weights"].items()},
        "type_preference": _type_preference_codes(runtime["type_preference"]),
        "wave_max_orders": int(runtime["wave_max_orders"]),
        "wave_max_details": int(runtime["wave_max_details"]),
        "release_window_min": int(runtime["release_window_min"]),
        "max_reroutes_per_event": int(runtime["max_reroutes_per_event"]),
        "trigger_station_occupancy": float(runtime["trigger_station_occupancy"]),
        "trigger_aisle_occupancy": float(runtime["trigger_aisle_occupancy"]),
        "trigger_backlog_tasks": int(runtime["trigger_backlog_tasks"]),
        "trigger_wait_sec": int(runtime["trigger_wait_sec"]),
        "trigger_severity": SEVERITY_CODE.get(as_str(runtime["trigger_severity"]), "HIGH"),
        "recovery_factor": float(runtime["recovery_factor"]),
    }
    if strategy["code"] == "TARGET_ORDER_FIRST":
        policy_snapshot["target_order_ids"] = list(strategy["special"].get("target_order_ids", []))
    if strategy["code"] == "TARGET_AISLE_FIRST":
        policy_snapshot["target_aisle"] = as_str(strategy["special"].get("target_aisle", ""))

    wave_plan = []
    for w in congestion["waves"]:
        item = {
            "wave_id": w["wave_id"], "time_slot": w["time_slot_code"], "type": w["type_code"],
            "orders": list(w["orders"]), "order_count": w["order_count"], "detail_count": w["detail_count"],
            "workstation": w["workstation"], "areas": list(w["areas"]), "aisles": list(w["aisles"]),
            "estimated_min": w["estimated_min"],
        }
        if w.get("source_wave_ids"):
            item["source_wave_ids"] = list(w["source_wave_ids"])
        wave_plan.append(item)

    task_sequence, rank = [], 0
    for tid in congestion["current_full_order"]:
        r = records[tid]
        if r["held"]:
            continue
        rank += 1
        order = orders_by_id[r["order_id"]]
        task_sequence.append({
            "task_id": r["task_id"], "order_id": r["order_id"], "wave_id": congestion["task_wave"][tid],
            "rank": rank, "score": r["score"], "score_factors": r["score_factors"],
            "score_breakdown": r["score_breakdown"],
            "time_window": {"start": r["start_at"], "end": slot_end(r["start_at"], as_str(order["slot"]))},
        })

    eligible_details = sum(int(orders_by_id[oid]["details"]) for oid in pre_split["eligible_order_ids"])
    metrics = {
        "input_orders": len(norm["orders"]),
        "eligible_orders": len(pre_split["eligible_order_ids"]),
        "material_details": eligible_details,
        "eligible_tasks": len(ranking["candidate_task_ids"]),
        "initial_wave_count": len(pre_split["waves"]),
        "final_wave_count": len(congestion["waves"]),
        "active_holds": congestion["active_holds"],
        "command_count": len(congestion["commands"]),
        "wave_strategy_gen_ms": measured["wave_strategy_gen_ms"],
        "wave_calc_ms": measured["wave_calc_ms"],
        "control_response_ms": measured["control_response_ms"],
        "cycle_reduction_pct": None,
    }

    return {
        "package_id": package_id, "generated_at": generated_at, "mode": "SIMULATION",
        "strategy_code": strategy["code"], "strategy_name": strategy["name"], "strategy_version": strategy["version"],
        "policy_snapshot": policy_snapshot, "wave_plan": wave_plan, "task_sequence": task_sequence,
        "commands": congestion["commands"], "regulation_log": congestion["regulation_log"], "metrics": metrics,
    }
