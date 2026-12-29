# -*- coding: utf-8 -*-
"""04版主流程：门禁 → 同域同窗预切分 → 五因子排序 → 拥堵调控。

整个文件按四个步骤分节，避免跨模块来回跳转。只做确定性规则计算。
"""

from __future__ import annotations

import math
import time
from datetime import datetime, timedelta

from config import (
    BLOCKED,
    CARRIER_BY_LIBRARY,
    GATE_PASS,
    GATE_RESULTS,
    HELD,
    LIBRARY_ORDER,
    RELEASABLE,
    SCENARIO_ORDER,
    SCENARIOS,
    SLOT_ORDER,
    URGENCY_SCORE,
    WAIT_GATE,
    WINDOW_MISSED,
    as_str,
    required_gates,
    round2,
    round4,
)


# ---------------------------------------------------------------------------
# 基础时间/几何/单位工具
# ---------------------------------------------------------------------------


def _dt(value: str) -> datetime:
    return datetime.fromisoformat(value)


def _iso(value: datetime) -> str:
    return value.isoformat(timespec="seconds")


def _slot_end(start_at: str, slot: str) -> str:
    end_hour, next_day = {"上午": (12, False), "下午": (18, False), "夜班": (8, True)}[slot]
    value = _dt(start_at).replace(hour=end_hour, minute=0, second=0, microsecond=0)
    if next_day:
        value += timedelta(days=1)
    return _iso(value)


def _window_state(task: dict, reference: datetime) -> str:
    start, end = _dt(task["window_start"]), _dt(task["window_end"])
    if reference < start:
        return "NOT_OPEN"
    if reference > end:
        return "EXPIRED"
    return "OPEN"


def _task_aisle(task: dict, locations: dict) -> tuple[str, str]:
    loc = locations.get(task["start_location"], {})
    return as_str(loc.get("library", "")), as_str(loc.get("aisle", ""))


def _geometry(order_id: str, tasks_by_order: dict, locations: dict) -> tuple[list[str], list[str], str, str]:
    pending = [t for t in tasks_by_order.get(order_id, []) if t["status"] == "待执行"]
    counts: dict[str, int] = {}
    for task in pending:
        aisle = as_str(locations[task["start_location"]]["aisle"])
        counts[aisle] = counts.get(aisle, 0) + 1
    if not counts:
        return [], [], "", ""
    primary_aisle = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
    areas = {as_str(locations[t["start_location"]]["area"]) for t in pending}
    aisles = {as_str(locations[t["start_location"]]["aisle"]) for t in pending}
    primary_area = next(
        (as_str(locations[t["start_location"]]["area"]) for t in pending
         if as_str(locations[t["start_location"]]["aisle"]) == primary_aisle),
        "",
    )
    return sorted(areas), sorted(aisles), primary_area, primary_aisle


# ---------------------------------------------------------------------------
# 1. 硬门禁
# ---------------------------------------------------------------------------


def _evidence_problem(evidence: dict, plan_start: str) -> str:
    if not evidence["source"] or not evidence["snapshot_time"] or not evidence["valid_until"]:
        return "门禁证据缺少来源、快照时间或有效至"
    snapshot, valid_until = _dt(evidence["snapshot_time"]), _dt(evidence["valid_until"])
    plan = _dt(plan_start)
    if snapshot > plan:
        return "门禁快照晚于任务计划时间"
    if plan > valid_until:
        return "门禁证据已过期"
    return ""


def evaluate_gates(norm: dict, reference: datetime) -> dict[str, dict]:
    """逐任务、逐门禁评估；返回按 task_id 索引的整体门禁结论和证据明细。"""
    orders = {o["order_id"]: o for o in norm["orders"]}

    evidence_map: dict[tuple[str, str], dict] = {}
    for evidence in norm["gate_evidence"]:
        evidence_map[(evidence["task_id"], evidence["gate_code"])] = evidence

    states: dict[str, dict] = {}
    for task in norm["tasks"]:
        task_id = task["task_id"]
        order = orders.get(task["order_id"])
        window_state = _window_state(
            {"window_start": order["window_start"], "window_end": order["window_end"]}, reference
        ) if order else "NOT_OPEN"
        rows: list[dict] = []
        overall, overall_reason = WAIT_GATE, ""

        def add(code, name, decision, reason="", source="", snapshot="", valid=""):
            rows.append({
                "gate_code": code, "gate_name": name, "gate_result": decision, "reason": reason,
                "source": source, "snapshot_time": snapshot, "valid_until": valid,
            })

        if order is None or order["status"] != "已审批":
            overall, overall_reason = WAIT_GATE, "订单不存在或未审批"
        elif task["status"] != "待执行":
            overall, overall_reason = BLOCKED, f"任务状态为{task['status']}，不进入调度"
        else:
            for code, name in required_gates(order["scenario"]):
                evidence = evidence_map.get((task_id, code))
                if evidence is None:
                    decision, reason = WAIT_GATE, f"缺少{name}的门禁证据"
                    add(code, name, decision, reason)
                else:
                    decision = GATE_RESULTS.get(evidence["decision"], WAIT_GATE)
                    problem = _evidence_problem(evidence, task["plan_start"])
                    reason = evidence["reason"] or ("通过" if decision == "PASS" else "")
                    if decision == "PASS" and problem:
                        decision, reason = WAIT_GATE, problem
                    add(
                        code, name, decision, reason, evidence["source"],
                        evidence["snapshot_time"], evidence["valid_until"],
                    )
            if any(row["gate_result"] == BLOCKED for row in rows):
                overall = BLOCKED
            elif any(row["gate_result"] == WAIT_GATE for row in rows):
                overall = WAIT_GATE
            else:
                overall = GATE_PASS

            if overall == GATE_PASS and window_state != "OPEN":
                overall = WAIT_GATE
                overall_reason = "业务可释放窗口未到或已过期"
                rows.append({
                    "gate_code": "BUSINESS_WINDOW", "gate_name": "业务可释放窗口",
                    "gate_result": WAIT_GATE, "reason": overall_reason,
                    "source": "业务窗口快照", "snapshot_time": "", "valid_until": "",
                })
            if not overall_reason:
                first_bad = next((row for row in rows if row["gate_result"] != "PASS"), None)
                overall_reason = first_bad["reason"] if first_bad else "全部硬门禁通过"

        states[task_id] = {
            "task_id": task_id, "order_id": task["order_id"], "library_type": order["library"] if order else "",
            "scenario": order["scenario"] if order else "", "window_start": order["window_start"] if order else "",
            "window_end": order["window_end"] if order else "", "window_state": window_state,
            "gate_result": overall, "gate_reason": overall_reason, "gate_rows": rows,
            "schedule_status": RELEASABLE if overall == GATE_PASS else overall,
            "task": task, "order": order,
            "task_role": "candidate" if overall == GATE_PASS else "waiting",
        }
    return states


# ---------------------------------------------------------------------------
# 2. 同域、同窗、同兼容工位预切分
# ---------------------------------------------------------------------------


def wave_pre_split(norm: dict, states: dict[str, dict]) -> dict:
    tasks_by_order: dict[str, list[dict]] = {}
    for task in norm["tasks"]:
        tasks_by_order.setdefault(task["order_id"], []).append(task)
    locations, devices = norm["locations"], norm["devices"]

    eligible: list[dict] = []
    for order in norm["orders"]:
        if order["status"] != "已审批":
            continue
        passed = [
            task for task in tasks_by_order.get(order["order_id"], [])
            if task["status"] == "待执行" and states[task["task_id"]]["gate_result"] == GATE_PASS
        ]
        if not passed:
            continue
        areas, aisles, primary_area, primary_aisle = _geometry(order["order_id"], {"__p__": passed}, locations)
        station = devices[order["station"]]
        eligible.append({
            **order, "tasks": passed, "unit_count": len(passed),
            "containers": [t["container"] for t in passed],
            "areas": areas, "aisles": aisles, "primary_area": primary_area, "primary_aisle": primary_aisle,
            "process": station["process"],
        })

    groups: dict[tuple, list[dict]] = {}
    for order in eligible:
        key = (
            order["library"], order["scenario"], order["window_start"], order["window_end"],
            order["slot"], order["station"], order["process"], order["primary_area"], order["primary_aisle"],
        )
        groups.setdefault(key, []).append(order)
    group_keys = sorted(groups, key=lambda k: (
        LIBRARY_ORDER.index(k[0]), SCENARIO_ORDER.index(k[1]), k[2], SLOT_ORDER.index(k[4]), k[5], k[7], k[8],
    ))

    waves: list[dict] = []
    order_to_wave: dict[str, str] = {}
    task_to_wave: dict[str, str] = {}
    wave_no = 0

    def make_wave(key, order_items, wid):
        library, scenario, wstart, wend, slot, station, process, primary_area, primary_aisle = key
        units = sum(o["unit_count"] for o in order_items)
        capacity = float(devices[station]["capacity"])
        source_types = sorted({o["type"] for o in order_items})
        return {
            "wave_id": wid, "library_type": library, "scenario": scenario,
            "scenario_name": SCENARIOS[scenario]["name"],
            "window_start": wstart, "window_end": wend, "time_slot": slot,
            "type": source_types[0], "source_types": source_types,
            "orders": [o["order_id"] for o in order_items],
            "containers": [c for o in order_items for c in o["containers"]],
            "order_count": len(order_items), "unit_count": units, "carrier_type": CARRIER_BY_LIBRARY[library],
            "workstation": station, "process": process, "areas": sorted({a for o in order_items for a in o["areas"]}),
            "aisles": sorted({a for o in order_items for a in o["aisles"]}),
            "primary_area": primary_area, "primary_aisle": primary_aisle,
            "estimated_min": math.ceil(units / capacity * 60), "oversize": units > int(norm["strategy"]["runtime"]["wave_max_details"]) and len(order_items) == 1,
            "release_status": RELEASABLE, "is_split_batch": False, "root_id": wid, "source_wave_ids": None,
        }

    for key in group_keys:
        items = sorted(
            groups[key],
            key=lambda o: (-URGENCY_SCORE[o["urgency"]], int(o["priority"]), o["order_id"]),
        )
        current: list[dict] = []
        current_orders = 0

        def flush():
            nonlocal current, current_orders, wave_no
            if not current:
                return
            wave_no += 1
            wid = f"W{wave_no:02d}"
            wave = make_wave(key, current, wid)
            waves.append(wave)
            for order in current:
                order_to_wave[order["order_id"]] = wid
                for task in order["tasks"]:
                    task_to_wave[task["task_id"]] = wid
            current, current_orders = [], 0

        for order in items:
            units = order["unit_count"]
            if current and (
                current_orders + 1 > int(norm["strategy"]["runtime"]["wave_max_orders"])
                or sum(o["unit_count"] for o in current) + units > int(norm["strategy"]["runtime"]["wave_max_details"])
            ):
                flush()
            current.append(order)
            current_orders += 1
        flush()

    return {
        "waves": waves, "order_to_wave": order_to_wave, "task_wave": task_to_wave,
        "eligible_order_ids": [o["order_id"] for o in eligible],
        "eligible_units": sum(o["unit_count"] for o in eligible),
        "cross_library_mixed_waves": sum(
            1 for wave in waves
            if len({next(o["library"] for o in norm["orders"] if o["order_id"] == oid) for oid in wave["orders"]}) > 1
        ),
    }


# ---------------------------------------------------------------------------
# 3. 五因子基础排序
# ---------------------------------------------------------------------------


def rank_tasks(norm: dict, states: dict[str, dict], pre_split: dict) -> dict:
    runtime, weights = norm["strategy"]["runtime"], norm["strategy"]["weights"]
    orders, locations, devices = {o["order_id"]: o for o in norm["orders"]}, norm["locations"], norm["devices"]
    candidates = [s["task"] for s in states.values() if s["gate_result"] == GATE_PASS]

    load: dict[tuple[str, str], int] = {}
    for task in candidates:
        library, aisle = _task_aisle(task, locations)
        load[(library, aisle)] = load.get((library, aisle), 0) + 1
    min_load = {}
    for library in LIBRARY_ORDER:
        values = [v for (lib, _), v in load.items() if lib == library]
        min_load[library] = min(values) if values else 1

    target_ids = set(norm["strategy"]["special"].get("target_order_ids", []))
    target_aisle = as_str(norm["strategy"]["special"].get("target_aisle", ""))
    records: dict[str, dict] = {}
    for task in candidates:
        tid = task["task_id"]
        order = orders[task["order_id"]]
        library, aisle = _task_aisle(task, locations)
        urgency = URGENCY_SCORE[order["urgency"]]
        priority = 0.5 * ((5 - int(order["priority"])) / 4.0) + 0.5 * ((5 - int(task["priority"])) / 4.0)
        balance = min_load[library] / float(load[(library, aisle)])
        station = devices[order["station"]]
        available = 1.0 if station["status"] == "可用" else 0.0
        dispatch = (1 - float(station["occupancy"])) * available
        preference = float(runtime["scenario_preference"][order["scenario"]])
        factors = {"U": urgency, "P": priority, "B": balance, "D": dispatch, "Y": preference}
        contributions = {k: round2(float(weights[k]) * factors[k] * 100) for k in weights}
        score = round2(sum(contributions.values()))
        tier = int(
            (norm["strategy"]["code"] == "TARGET_ORDER_FIRST" and order["order_id"] in target_ids)
            or (norm["strategy"]["code"] == "TARGET_AISLE_FIRST" and aisle == target_aisle)
        )
        records[tid] = {
            "task_id": tid, "order_id": order["order_id"], "wave_id": pre_split["task_wave"].get(tid, ""),
            "library_type": library, "scenario": order["scenario"], "aisle": aisle,
            "score": score, "score_factors": {k: round4(v) for k, v in factors.items()},
            "score_breakdown": contributions, "weights": dict(weights), "tier": tier,
            "plan_start": task["plan_start"], "window_start": order["window_start"], "window_end": order["window_end"],
            "time_window_end": _slot_end(task["plan_start"], order["slot"]),
            "held": False, "missed": False, "hold_event_ids": set(),
        }

    def sort_key(tid: str):
        record = records[tid]
        return (
            record["window_start"], record["window_end"], -record["tier"], -record["score"],
            record["plan_start"], record["task_id"],
        )

    base_order = sorted(records, key=sort_key)
    for rank, tid in enumerate(base_order, 1):
        records[tid]["initial_rank"] = rank
    return {"records": records, "base_order": base_order, "load": load}


# ---------------------------------------------------------------------------
# 4. 事件回放与拥堵调控
# ---------------------------------------------------------------------------


def _event_limit(event: dict, runtime: dict) -> float:
    return float(runtime["trigger_aisle_occupancy"] if event["object_type"] == "堆垛机/巷道"
                 else runtime["trigger_station_occupancy"])


def _alert_triggered(event: dict, runtime: dict) -> bool:
    return (
        event["severity"] == runtime["trigger_severity"]
        or float(event["occupancy"]) > _event_limit(event, runtime)
        or int(event["backlog"]) > int(runtime["trigger_backlog_tasks"])
        or int(event["wait_sec"]) > int(runtime["trigger_wait_sec"])
    )


def _recovery_ok(event: dict, runtime: dict) -> bool:
    limit = _event_limit(event, runtime)
    factor = float(runtime["recovery_factor"])
    return (
        float(event["occupancy"]) <= limit * factor
        and int(event["backlog"]) <= int(runtime["trigger_backlog_tasks"]) * factor
        and int(event["wait_sec"]) <= int(runtime["trigger_wait_sec"]) * factor
    )


def _release_limit(station_id: str, occupancy: float, runtime: dict, devices: dict) -> int:
    capacity = float(devices[station_id]["capacity"])
    return max(1, int(math.floor(capacity * (1 - occupancy) * int(runtime["release_window_min"]) / 60.0)))


def _alert_reason(event: dict, runtime: dict) -> str:
    limit = _event_limit(event, runtime)
    return (
        f"占用率{event['occupancy']:g}>{limit:g}；积压{event['backlog']}>{runtime['trigger_backlog_tasks']}；"
        f"等待{event['wait_sec']}s>{runtime['trigger_wait_sec']}s；严重等级{event['severity']}"
    )


def _recovery_reason(event: dict, runtime: dict) -> str:
    limit = _event_limit(event, runtime)
    factor = float(runtime["recovery_factor"])
    return (
        f"占用率{event['occupancy']:g}≤{limit * factor:g}；积压{event['backlog']}≤{runtime['trigger_backlog_tasks'] * factor:g}；"
        f"等待{event['wait_sec']}s≤{runtime['trigger_wait_sec'] * factor:g}s；满足恢复条件"
    )


def _can_reroute(norm: dict, order: dict, task: dict, event: dict) -> dict | None:
    runtime, locations, devices = norm["strategy"]["runtime"], norm["locations"], norm["devices"]
    from_station = order["station"]
    from_target = task["target_location"]
    target_loc = locations.get(from_target)
    if target_loc is None or target_loc["type"] != "分拣/接驳位" or target_loc["station"] != from_station:
        return None
    source = devices.get(from_station)
    if source is None:
        return None
    backup = source["backup"]
    backup_device = devices.get(backup)
    if backup_device is None or backup_device["type"] != "分拣/接驳工位" or backup_device["status"] != "可用":
        return None
    if backup == event["object_id"] or event["object_type"] == "分拣/接驳工位" and backup == event["object_id"]:
        return None
    if backup_device["library"] != source["library"] or backup_device["process"] != source["process"]:
        return None
    if not backup_device["transport_ready"]:
        return None
    if float(backup_device["occupancy"]) >= float(runtime["trigger_station_occupancy"]):
        return None
    handoffs = sorted(
        lid for lid, loc in locations.items()
        if loc["type"] == "分拣/接驳位" and loc["station"] == backup and loc["available"] == "可用"
    )
    if not handoffs:
        return None
    return {
        "from_workstation": from_station, "to_workstation": backup,
        "from_target_location": from_target, "to_target_location": handoffs[0],
        "reason": (
            f"{from_station}拥堵；备选工位{backup}可用且同立库/同工艺、占用率"
            f"{backup_device['occupancy']:g}<{runtime['trigger_station_occupancy']:g}，建议待确认"
        ),
    }


def _affected_tasks(event: dict, records: dict, orders: dict, devices: dict) -> list[str]:
    kind, oid = event["object_type"], event["object_id"]
    affected = []
    for tid, record in records.items():
        order = orders[record["order_id"]]
        if kind == "分拣/接驳工位" and order["station"] == oid:
            affected.append(tid)
        elif kind == "输送线" and order["station"] in devices.get(oid, {}).get("linked_stations", []):
            affected.append(tid)
        elif kind == "堆垛机/巷道" and record["aisle"] == oid:
            affected.append(tid)
        elif kind == "箱式设备":
            linked = devices.get(oid, {}).get("linked_stations", [])
            if (linked and order["station"] in linked) or (not linked and record["library_type"] == devices.get(oid, {}).get("library")):
                affected.append(tid)
    return affected


def _order_units(orders: dict, records: dict) -> dict[str, int]:
    units: dict[str, int] = {}
    for record in records.values():
        units[record["order_id"]] = units.get(record["order_id"], 0) + 1
    return units


def _chunks(order_ids: list[str], units: dict[str, int], limit: int) -> list[list[str]]:
    chunks, current, total = [], [], 0
    for oid in order_ids:
        value = units.get(oid, 0)
        if current and total + value > limit:
            chunks.append(current)
            current, total = [], 0
        current.append(oid)
        total += value
    if current:
        chunks.append(current)
    return chunks


def _orders_geometry(order_ids: list[str], tasks_by_order: dict, locations: dict) -> tuple[list[str], list[str]]:
    areas = {loc_area for oid in order_ids for loc_area in _geometry(oid, tasks_by_order, locations)[0]}
    aisles = {loc_aisle for oid in order_ids for loc_aisle in _geometry(oid, tasks_by_order, locations)[1]}
    return sorted(areas), sorted(aisles)


def _wave_from_orders(template: dict, order_ids: list[str], wave_tasks: dict,
                      units: dict, locations: dict, devices: dict, wave_id: str,
                      release_status: str = RELEASABLE, is_split: bool = False) -> dict:
    groups = _orders_geometry(order_ids, wave_tasks, locations)
    unit_count = sum(units.get(oid, 0) for oid in order_ids)
    station = template["workstation"]
    containers = [t["container"] for oid in order_ids for t in wave_tasks.get(oid, []) if t["status"] == "待执行"]
    return {
        "wave_id": wave_id, "library_type": template["library_type"], "scenario": template["scenario"],
        "scenario_name": template["scenario_name"], "window_start": template["window_start"],
        "window_end": template["window_end"], "time_slot": template["time_slot"],
        "type": template["type"], "source_types": template.get("source_types", [template["type"]]),
        "orders": list(order_ids), "containers": containers, "order_count": len(order_ids),
        "unit_count": unit_count, "carrier_type": template["carrier_type"], "workstation": station,
        "process": template["process"], "areas": groups[0], "aisles": groups[1],
        "primary_area": template["primary_area"], "primary_aisle": template["primary_aisle"],
        "estimated_min": math.ceil(unit_count / float(devices[station]["capacity"]) * 60),
        "oversize": False,
        "release_status": release_status, "is_split_batch": is_split,
        "root_id": template["root_id"], "source_wave_ids": None,
    }


def _flush_merge(buffer, context) -> dict | None:
    if len(buffer) <= 1:
        return None
    orders = [oid for wave in buffer for oid in wave["orders"]]
    merge_id = f"{buffer[0]['root_id']}-M{context['merge_no']}"
    merged = _wave_from_orders(buffer[0], orders, context["wave_tasks"],
                               context["units"], context["locations"], context["devices"], merge_id)
    merged["root_id"] = buffer[0]["root_id"]
    merged["source_wave_ids"] = [w["wave_id"] for w in buffer]
    for oid in orders:
        for task in context["wave_tasks"].get(oid, []):
            if task["task_id"] in context["task_wave"]:
                context["task_wave"][task["task_id"]] = merge_id
    return merged


def regulate(norm: dict, pre_split: dict, ranking: dict) -> dict:
    runtime, devices, locations = norm["strategy"]["runtime"], norm["devices"], norm["locations"]
    orders = {o["order_id"]: o for o in norm["orders"]}
    records = ranking["records"]
    wave_tasks: dict[str, list[dict]] = {}
    for task in norm["tasks"]:
        if task["task_id"] in records:
            wave_tasks.setdefault(task["order_id"], []).append(task)
    waves = [dict(w) for w in pre_split["waves"]]
    task_wave = dict(pre_split["task_wave"])
    current_full_order = list(ranking["base_order"])
    active_holds: dict[str, dict] = {}
    pending_reroute: list[dict] = []
    commands: list[dict] = []
    regulation_log: list[dict] = []
    cmd_counter = 0
    units = _order_units(orders, records)

    def order_key(tid: str):
        record = records[tid]
        return (
            record["window_start"], record["window_end"], -record["tier"], -record["score"],
            record["plan_start"], record["task_id"],
        )

    def recompute_full_order():
        released = sorted((tid for tid in records if not records[tid]["held"] and not records[tid]["missed"]), key=order_key)
        blocked = sorted((tid for tid in records if records[tid]["held"] or records[tid]["missed"]), key=order_key)
        return released + blocked

    def emit(cmd_type: str, **fields) -> dict:
        nonlocal cmd_counter
        cmd_counter += 1
        command = {"cmd_id": f"C{cmd_counter:03d}", "type": cmd_type, "status": "EFFECTIVE"}
        command.update(fields)
        commands.append(command)
        return command

    def wave_ids():
        return [wave["wave_id"] for wave in waves]

    def target_type(kind: str) -> str:
        return {"分拣/接驳工位": "STATION", "输送线": "CONVEYOR", "堆垛机/巷道": "AISLE", "箱式设备": "BOX_EQUIPMENT"}.get(kind, kind)

    def merge_buffer(buffer, merge_seq, event_id, event_time, oid, merge_limit):
        merged = _flush_merge(buffer, {
            "task_wave": task_wave, "wave_tasks": wave_tasks, "units": units,
            "locations": locations, "devices": devices, "merge_no": merge_seq,
        })
        if not merged:
            return None, []
        merge = emit(
            "MERGE", event_id=event_id, source_wave_ids=merged["source_wave_ids"],
            result_wave_id=merged["wave_id"],
            reason=f"{oid}恢复后实时可释放上限{merge_limit}{CARRIER_BY_LIBRARY[merged['library_type']]}次；合并后{merged['unit_count']}{CARRIER_BY_LIBRARY[merged['library_type']]}次、{merged['order_count']}订单未超限",
            effective_at=event_time,
        )
        for old in commands:
            if old["type"] == "SPLIT" and old["result_wave_ids"] == merged["source_wave_ids"] and old["status"] == "EFFECTIVE":
                old["status"] = "SUPERSEDED"
                old["closed_by"] = merge["cmd_id"]
        return merged, [merge["cmd_id"]]

    for event in sorted(norm["events"], key=lambda e: (e["time"], e["event_id"])):
        event_id, event_time = event["event_id"], event["time"]
        kind, oid = event["object_type"], event["object_id"]
        before_order = list(current_full_order)
        before_waves = wave_ids()
        cmd_ids: list[str] = []

        if event["action"] == "告警":
            if not _alert_triggered(event, runtime):
                regulation_log.append({
                    "event_id": event_id, "event_time": event_time, "decision": "NOT_TRIGGERED",
                    "trigger_reason": "未达到告警阈值，不产生指令", "command_ids": [],
                    "before": {"task_order": before_order, "wave_ids": before_waves},
                    "after": {"task_order": before_order, "wave_ids": before_waves},
                })
                continue

            affected = _affected_tasks(event, records, orders, devices)
            newly = [tid for tid in affected if not records[tid]["held"] and not records[tid]["missed"]]
            if newly:
                for tid in newly:
                    records[tid]["held"] = True
                    records[tid]["hold_event_ids"].add(event_id)
                active_holds[event_id] = {"object_type": kind, "object_id": oid}
                hold = emit(
                    "HOLD", event_id=event_id, target_type=target_type(kind), target_id=oid,
                    affected_tasks=list(newly), reason=_alert_reason(event, runtime), effective_at=event_time,
                )
                cmd_ids.append(hold["cmd_id"])

            after = recompute_full_order()
            if after != current_full_order:
                rerank = emit(
                    "RERANK", event_id=event_id, before_order=list(current_full_order), after_order=list(after),
                    reason="被截流任务不参与释放，非拥堵资源任务前移", effective_at=event_time,
                )
                cmd_ids.append(rerank["cmd_id"])
                current_full_order = after

            if kind == "分拣/接驳工位":
                limit = _release_limit(oid, float(event["occupancy"]), runtime, devices)
                new_waves = []
                for wave in waves:
                    if wave["workstation"] != oid or wave["is_split_batch"] or wave["unit_count"] <= limit:
                        new_waves.append(wave)
                        continue
                    chunks = _chunks(wave["orders"], units, limit)
                    if len(chunks) <= 1:
                        new_waves.append(wave)
                        continue
                    child_ids = []
                    for index, chunk in enumerate(chunks, 1):
                        child_id = f"{wave['wave_id']}-{index}"
                        child_ids.append(child_id)
                        child = _wave_from_orders(
                            wave, chunk, wave_tasks, units, locations, devices, child_id, is_split=True
                        )
                        child["source_wave_ids"] = None
                        for order_id in chunk:
                            for task in wave_tasks.get(order_id, []):
                                if task["task_id"] in task_wave:
                                    task_wave[task["task_id"]] = child_id
                        new_waves.append(child)
                    split = emit(
                        "SPLIT", event_id=event_id, source_wave_id=wave["wave_id"], result_wave_ids=child_ids,
                        reason=f"{oid}实时可释放上限{limit}{CARRIER_BY_LIBRARY[wave['library_type']]}次，{wave['wave_id']}为{wave['unit_count']}{CARRIER_BY_LIBRARY[wave['library_type']]}次超限",
                        effective_at=event_time,
                    )
                    cmd_ids.append(split["cmd_id"])
                waves = new_waves

            reroute_count = 0
            for tid in sorted(newly, key=order_key):
                if reroute_count >= int(runtime["max_reroutes_per_event"]):
                    break
                record = records[tid]
                task = next(t for t in norm["tasks"] if t["task_id"] == tid)
                order = orders[record["order_id"]]
                recommendation = _can_reroute(norm, order, task, event)
                if recommendation is None:
                    continue
                cmd = emit(
                    "REROUTE_WORKSTATION", event_id=event_id, task_id=tid, **recommendation,
                    effective_at=event_time, status="PENDING_CONFIRMATION",
                )
                cmd["closed_by_event"] = None
                pending_reroute.append({"cmd": cmd, "object_type": kind, "object_id": oid})
                cmd_ids.append(cmd["cmd_id"])
                reroute_count += 1

            regulation_log.append({
                "event_id": event_id, "event_time": event_time, "decision": "TRIGGERED",
                "trigger_reason": _alert_reason(event, runtime), "command_ids": cmd_ids,
                "before": {"task_order": before_order, "wave_ids": before_waves},
                "after": {"task_order": list(current_full_order), "wave_ids": wave_ids()},
            })
            continue

        if not _recovery_ok(event, runtime):
            regulation_log.append({
                "event_id": event_id, "event_time": event_time, "decision": "IGNORED_RECOVERY",
                "trigger_reason": "恢复指标未全部达标，不释放、不合并", "command_ids": [],
                "before": {"task_order": before_order, "wave_ids": before_waves},
                "after": {"task_order": before_order, "wave_ids": before_waves},
            })
            continue

        if kind == "分拣/接驳工位":
            limit = _release_limit(oid, float(event["occupancy"]), runtime, devices)
            merge_limit = min(limit, int(runtime["wave_max_details"]))
            merge_seq = 0
            new_waves = []
            index = 0
            while index < len(waves):
                wave = waves[index]
                if wave["workstation"] != oid:
                    new_waves.append(wave)
                    index += 1
                    continue
                key = (wave["library_type"], wave["scenario"], wave["window_start"], wave["window_end"],
                       wave["time_slot"], wave["type"], wave["process"])
                run = [wave]
                cursor = index + 1
                while cursor < len(waves):
                    other = waves[cursor]
                    other_key = (other["library_type"], other["scenario"], other["window_start"], other["window_end"],
                                 other["time_slot"], other["type"], other["process"])
                    if other["workstation"] != oid or other_key != key:
                        break
                    run.append(other)
                    cursor += 1
                index = cursor
                buffer, buffered_orders, buffered_units = [], 0, 0
                for candidate in run:
                    if buffer and (
                        buffered_orders + candidate["order_count"] > int(runtime["wave_max_orders"])
                        or buffered_units + candidate["unit_count"] > merge_limit
                    ):
                        merge_seq += 1
                        merged, merge_ids = merge_buffer(buffer, merge_seq, event_id, event_time, oid, merge_limit)
                        if merged:
                            new_waves.append(merged)
                            cmd_ids.extend(merge_ids)
                        else:
                            new_waves.extend(buffer)
                        buffer, buffered_orders, buffered_units = [], 0, 0
                    buffer.append(candidate)
                    buffered_orders += candidate["order_count"]
                    buffered_units += candidate["unit_count"]
                if buffer:
                    merge_seq += 1
                    merged, merge_ids = merge_buffer(buffer, merge_seq, event_id, event_time, oid, merge_limit)
                    if merged:
                        new_waves.append(merged)
                        cmd_ids.extend(merge_ids)
                    else:
                        new_waves.extend(buffer)
            waves = new_waves

        released, missed = [], []
        for hold_id in list(active_holds):
            hold = active_holds[hold_id]
            if hold["object_type"] != kind or hold["object_id"] != oid:
                continue
            for tid, record in records.items():
                if hold_id not in record["hold_event_ids"]:
                    continue
                record["hold_event_ids"].discard(hold_id)
                if record["hold_event_ids"] or not record["held"]:
                    continue
                record["held"] = False
                if _dt(event_time) > _dt(record["window_end"]):
                    record["missed"] = True
                    missed.append(tid)
                else:
                    released.append(tid)
            del active_holds[hold_id]
        if released:
            release = emit(
                "RELEASE", event_id=event_id, target_type=target_type(kind), target_id=oid,
                affected_tasks=sorted(released), reason=_recovery_reason(event, runtime), effective_at=event_time,
            )
            cmd_ids.append(release["cmd_id"])
            for command in commands:
                if command["type"] == "HOLD" and command["target_id"] == oid and command["status"] == "EFFECTIVE":
                    command["status"] = "RELEASED"
                    command["closed_by"] = release["cmd_id"]

        after = recompute_full_order()
        if after != current_full_order:
            rerank = emit(
                "RERANK", event_id=event_id, before_order=list(current_full_order), after_order=list(after),
                reason="解除截流后任务恢复可释放，按统一分数规则重排；超窗任务不再释放", effective_at=event_time,
            )
            cmd_ids.append(rerank["cmd_id"])
            current_full_order = after

        for item in pending_reroute[:]:
            if item["object_type"] == kind and item["object_id"] == oid:
                item["cmd"]["status"] = "EXPIRED"
                item["cmd"]["closed_by_event"] = event_id
                pending_reroute.remove(item)

        regulation_log.append({
            "event_id": event_id, "event_time": event_time, "decision": "RECOVERED",
            "trigger_reason": _recovery_reason(event, runtime), "command_ids": cmd_ids,
            "before": {"task_order": before_order, "wave_ids": before_waves},
            "after": {"task_order": list(current_full_order), "wave_ids": wave_ids()},
        })

    released = [tid for tid in current_full_order if not records[tid]["held"] and not records[tid]["missed"]]
    for rank, tid in enumerate(current_full_order, 1):
        records[tid]["final_rank"] = rank
    for rank, tid in enumerate(released, 1):
        records[tid]["execution_rank"] = rank

    return {
        "records": records, "current_full_order": current_full_order, "task_wave": task_wave, "waves": waves,
        "commands": commands, "regulation_log": regulation_log,
        "active_holds": sum(1 for record in records.values() if record["held"]),
        "window_missed_count": sum(1 for record in records.values() if record["missed"]),
        "execution_sequence": released,
    }


# ---------------------------------------------------------------------------
# 统一入口与指标
# ---------------------------------------------------------------------------


def run_full(norm: dict, report: list[dict]) -> dict:
    events = norm["events"]
    tasks = norm["tasks"]
    event_times = [_dt(e["time"]) for e in events]
    plan_times = [_dt(t["plan_start"]) for t in tasks if t["plan_start"]]
    if not event_times and not plan_times:
        raise ValueError("输入中没有事件时间或任务计划时间，无法确定调度参考时间。")
    reference = min(event_times + plan_times)
    generated_at = (max(event_times) + timedelta(minutes=5)) if event_times else max(plan_times)
    generated_at_iso = _iso(generated_at)

    t0 = time.perf_counter()
    states = evaluate_gates(norm, reference)
    final_window_reference = generated_at
    for state in states.values():
        if state["window_start"] and state["window_end"]:
            state["window_state"] = _window_state(
                {"window_start": state["window_start"], "window_end": state["window_end"]},
                final_window_reference,
            )
    pre_split = wave_pre_split(norm, states)
    ranking = rank_tasks(norm, states, pre_split)
    t1 = time.perf_counter()
    congestion = regulate(norm, pre_split, ranking)
    t2 = time.perf_counter()

    # 最终调度状态：门禁失败保持 WAIT/BLOCK；门禁通过则落在 RELEASABLE/HELD/WINDOW_MISSED。
    for state in states.values():
        if state["gate_result"] != GATE_PASS:
            state["schedule_status"] = state["gate_result"]
            continue
        record = congestion["records"][state["task_id"]]
        state["schedule_status"] = WINDOW_MISSED if record["missed"] else (HELD if record["held"] else RELEASABLE)

    waves = congestion["waves"]
    orders = {o["order_id"]: o for o in norm["orders"]}
    eligible_order_ids = pre_split["eligible_order_ids"]
    passed_tasks = [s for s in states.values() if s["gate_result"] == GATE_PASS]
    metrics = {
        "input_orders": len(norm["orders"]), "eligible_orders": len(eligible_order_ids),
        "material_details": sum(int(orders[oid]["details"]) for oid in eligible_order_ids if oid in orders),
        "eligible_tasks": len(passed_tasks), "gate_pass_tasks": len(passed_tasks),
        "gate_wait_tasks": sum(1 for s in states.values() if s["gate_result"] == WAIT_GATE),
        "gate_blocked_tasks": sum(1 for s in states.values() if s["gate_result"] == BLOCKED),
        "initial_wave_count": len(pre_split["waves"]), "final_wave_count": len(waves),
        "active_holds": congestion["active_holds"], "window_missed_count": congestion["window_missed_count"],
        "command_count": len(congestion["commands"]),
        "wave_strategy_gen_ms": int((t1 - t0) * 1000), "wave_calc_ms": int((t2 - t0) * 1000),
        "control_response_ms": int((t2 - t1) * 1000), "cycle_reduction_pct": None,
        "cross_library_mixed_waves": pre_split["cross_library_mixed_waves"],
    }
    policy_snapshot = {
        "strategy_code": norm["strategy"]["code"],
        "strategy_name": norm["strategy"]["name"],
        "strategy_version": norm["strategy"]["version"],
        "weights": dict(norm["strategy"]["weights"]),
        "scenario_preference": {k: float(v) for k, v in norm["strategy"]["runtime"]["scenario_preference"].items()},
        **{k: (int(v) if isinstance(v, int) else (float(v) if isinstance(v, float) else v))
           for k, v in norm["strategy"]["runtime"].items() if k != "scenario_preference"},
    }
    batch_id = "WD-" + generated_at_iso[:10].replace("-", "") + "-001"
    return {
        "norm": norm, "strategy": norm["strategy"], "states": states, "pre_split": pre_split,
        "ranking": ranking, "congestion": congestion, "metrics": metrics,
        "run_info": {
            "batch_id": batch_id, "generated_at": generated_at_iso, "reference_at": _iso(reference),
            "mode": "SIMULATION", "validation": "OK" if not any(r["级别"] == "ERROR" for r in report) else "ERROR",
        },
        "policy_snapshot": policy_snapshot, "report": report,
    }
