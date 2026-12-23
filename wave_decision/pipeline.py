# -*- coding: utf-8 -*-
"""六个 MCP 工具的纯函数实现，供 main.py 与 mcp_server.py 复用。"""

from __future__ import annotations

import time

from common import build_indexes
from config import as_str, resolve_strategy
from congestion import congestion_regulate as _congestion_regulate, recommend_route_workstation as _recommend_route
from data import load_input, validate_and_normalize
from package import build_package
from pre_split import wave_pre_split as _wave_pre_split
from ranking import rank_tasks


def _load(input_file: str):
    raw = load_input(input_file)
    norm, report = validate_and_normalize(raw)
    if norm is None:
        raise ValueError("输入校验失败：" + "；".join(r["说明"] for r in report))
    return norm, report, resolve_strategy(raw["strategy"])


def _clean_wave(w: dict) -> dict:
    out = {
        "wave_id": w["wave_id"], "time_slot": w["time_slot_code"], "type": w["type_code"],
        "orders": list(w["orders"]), "order_count": w["order_count"], "detail_count": w["detail_count"],
        "workstation": w["workstation"], "areas": list(w["areas"]), "aisles": list(w["aisles"]),
        "estimated_min": w["estimated_min"], "oversize": w["oversize"],
    }
    if w.get("source_wave_ids"):
        out["source_wave_ids"] = list(w["source_wave_ids"])
    return out


def run_full(input_file: str) -> dict:
    norm, report, strategy = _load(input_file)

    t0 = time.perf_counter()
    pre_split = _wave_pre_split(norm, strategy)
    ranking = rank_tasks(norm, strategy, pre_split)
    t1 = time.perf_counter()
    congestion = _congestion_regulate(norm, strategy, pre_split, ranking)
    t2 = time.perf_counter()

    measured = {
        "wave_strategy_gen_ms": int((t1 - t0) * 1000),
        "wave_calc_ms": int((t2 - t0) * 1000),
        "control_response_ms": int((t2 - t1) * 1000),
    }
    package = build_package(norm, strategy, pre_split, ranking, congestion, measured)
    return {
        "norm": norm, "report": report, "strategy": strategy,
        "pre_split": pre_split, "ranking": ranking, "congestion": congestion, "package": package,
    }


def load_validate_excel(input_file: str) -> dict:
    norm, report, strategy = _load(input_file)
    return {
        "ok": True,
        "strategy": {"code": strategy["code"], "name": strategy["name"], "version": strategy["version"]},
        "counts": {
            "orders": len(norm["orders"]), "tasks": len(norm["tasks"]),
            "locations": len(norm["locations"]), "devices": len(norm["devices"]), "events": len(norm["events"]),
        },
        "validation_report": report,
    }


def wave_pre_split(input_file: str) -> dict:
    norm, _, strategy = _load(input_file)
    pre_split = _wave_pre_split(norm, strategy)
    return {
        "waves": [_clean_wave(w) for w in pre_split["waves"]],
        "unassigned": pre_split["unassigned"],
        "eligible_order_ids": pre_split["eligible_order_ids"],
    }


def task_priority_rank(input_file: str) -> dict:
    norm, _, strategy = _load(input_file)
    pre_split = _wave_pre_split(norm, strategy)
    ranking = rank_tasks(norm, strategy, pre_split)
    rows = []
    for tid in ranking["base_order"]:
        r = ranking["records"][tid]
        rows.append({
            "task_id": r["task_id"], "order_id": r["order_id"], "wave_id": r["initial_wave_id"],
            "rank": r["initial_rank"], "score": r["score"], "score_factors": r["score_factors"],
            "score_breakdown": r["score_breakdown"], "weights": r["weights"],
            "start_at": r["start_at"], "priority_tier": r["tier"], "released": not r["held"],
        })
    return {"strategy_code": strategy["code"], "tasks": rows}


def congestion_regulate(input_file: str) -> dict:
    norm, _, strategy = _load(input_file)
    pre_split = _wave_pre_split(norm, strategy)
    ranking = rank_tasks(norm, strategy, pre_split)
    congestion = _congestion_regulate(norm, strategy, pre_split, ranking)
    return {
        "commands": congestion["commands"],
        "regulation_log": congestion["regulation_log"],
        "final_waves": [_clean_wave(w) for w in congestion["waves"]],
        "current_full_order": congestion["current_full_order"],
        "task_wave": congestion["task_wave"],
        "active_holds": congestion["active_holds"],
    }


def recommend_route_workstation(input_file: str, task_id: str, event_id: str | None = None) -> dict:
    norm, _, strategy = _load(input_file)
    _, _, events = build_indexes(norm)
    if event_id:
        event = next((e for e in events if as_str(e["event_id"]) == event_id), None)
        if event is None:
            raise ValueError(f"事件不存在：{event_id}")
    else:
        task = next((t for t in norm["tasks"] if as_str(t["task_id"]) == task_id), None)
        if task is None:
            raise ValueError(f"任务不存在：{task_id}")
        order = next(o for o in norm["orders"] if as_str(o["order_id"]) == as_str(task["order_id"]))
        event = {"object_type": "工位", "object_id": as_str(order["station"])}
    rec = _recommend_route(norm, strategy, task_id, event)
    if rec is None:
        return {"task_id": task_id, "recommended": False, "reason": "当前任务不满足备选工位推荐条件"}
    return {"task_id": task_id, "recommended": True, **rec}


def build_execution_package(input_file: str) -> dict:
    return run_full(input_file)["package"]
