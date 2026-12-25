# -*- coding: utf-8 -*-
"""基于实时反馈的拥堵调控（congestion_regulate + recommend_route_workstation）。"""

from __future__ import annotations

import math

from common import build_indexes, fmt_num, order_task_ids, orders_geometry
from config import as_str


def _affected_tasks(event, records, orders_by_id, devices):
    otype, oid = as_str(event["object_type"]), as_str(event["object_id"])
    res = []
    for tid, r in records.items():
        order = orders_by_id[r["order_id"]]
        if otype == "工位" and as_str(order["station"]) == oid:
            res.append(tid)
        elif otype == "输送线" and as_str(order["station"]) in devices.get(oid, {}).get("linked_stations", []):
            res.append(tid)
        elif otype == "巷道" and r["aisle"] == oid:
            res.append(tid)
    return res


def _alert_triggered(event, runtime):
    if as_str(event["severity"]) == as_str(runtime["trigger_severity"]):
        return True
    occ_thr = runtime["trigger_aisle_occupancy"] if as_str(event["object_type"]) == "巷道" else runtime["trigger_station_occupancy"]
    return (
        float(event["occupancy"]) > float(occ_thr)
        or int(event["backlog"]) > int(runtime["trigger_backlog_tasks"])
        or int(event["wait_sec"]) > int(runtime["trigger_wait_sec"])
    )


def _recovery_ok(event, runtime):
    occ_thr = runtime["trigger_aisle_occupancy"] if as_str(event["object_type"]) == "巷道" else runtime["trigger_station_occupancy"]
    f = float(runtime["recovery_factor"])
    return (
        float(event["occupancy"]) <= float(occ_thr) * f
        and int(event["backlog"]) <= int(runtime["trigger_backlog_tasks"]) * f
        and int(event["wait_sec"]) <= int(runtime["trigger_wait_sec"]) * f
    )


def _release_limit(station, occupancy, runtime, devices):
    capacity = float(devices[station]["capacity"])
    return max(1, int(math.floor(capacity * (1 - occupancy) * int(runtime["release_window_min"]) / 60.0)))


def _chunk_orders(order_ids, orders_by_id, limit):
    chunks, cur, total = [], [], 0
    for oid in order_ids:
        details = int(orders_by_id[oid]["details"])
        if cur and total + details > limit:
            chunks.append(cur)
            cur, total = [], 0
        cur.append(oid)
        total += details
    if cur:
        chunks.append(cur)
    return chunks


def _build_child_wave(parent, chunk, orders_by_id, tasks_by_order, locations, devices, child_id, limit):
    details = sum(int(orders_by_id[oid]["details"]) for oid in chunk)
    areas, aisles = orders_geometry(chunk, tasks_by_order, locations)
    capacity = float(devices[parent["workstation"]]["capacity"])
    return {
        "wave_id": child_id, "time_slot": parent["time_slot"], "time_slot_code": parent["time_slot_code"],
        "type": parent["type"], "type_code": parent["type_code"], "orders": list(chunk),
        "order_count": len(chunk), "detail_count": details, "workstation": parent["workstation"],
        "areas": areas, "aisles": aisles, "primary_area": parent["primary_area"], "primary_aisle": parent["primary_aisle"],
        "estimated_min": math.ceil(details / capacity * 60),
        "oversize": len(chunk) == 1 and details > limit,
        "is_split_batch": True, "root_id": parent["root_id"], "source_wave_ids": None,
    }


def _can_reroute(from_target, from_station, event, devices, locations, runtime):
    target_loc = locations.get(from_target)
    if target_loc is None or as_str(target_loc["type"]) != "工位交接位" or as_str(target_loc["station"]) != from_station:
        return False, "", ""
    d = devices.get(from_station)
    backup = as_str(d.get("backup")) if d else ""
    if not backup:
        return False, "", ""
    bd = devices.get(backup)
    if bd is None or as_str(bd["type"]) != "工位" or as_str(bd["status"]) != "可用":
        return False, "", ""
    if float(bd["occupancy"]) >= float(runtime["trigger_station_occupancy"]):
        return False, "", ""
    if as_str(event["object_type"]) == "工位" and backup == as_str(event["object_id"]):
        return False, "", ""
    handoffs = [
        lid for lid, loc in locations.items()
        if as_str(loc["type"]) == "工位交接位" and as_str(loc["station"]) == backup and as_str(loc["available"]) == "可用"
    ]
    if len(handoffs) != 1:
        return False, "", ""
    return True, backup, handoffs[0]


def recommend_route_workstation(norm, strategy, task_id, event):
    orders_by_id, _, _ = build_indexes(norm)
    runtime = strategy["runtime"]
    task = next((t for t in norm["tasks"] if as_str(t["task_id"]) == task_id), None)
    if task is None:
        return None
    order = orders_by_id.get(as_str(task["order_id"]))
    if order is None:
        return None
    from_station = as_str(order["station"])
    from_target = as_str(task["target_location"])
    ok, backup, to_target = _can_reroute(from_target, from_station, event, norm["devices"], norm["locations"], runtime)
    if not ok:
        return None
    backup_occ = float(norm["devices"][backup]["occupancy"])
    return {
        "from_workstation": from_station, "to_workstation": backup,
        "from_target_location": from_target, "to_target_location": to_target,
        "reason": (
            f"{from_station}拥堵；备选工位{backup}可用且占用率"
            f"{fmt_num(backup_occ)}<{fmt_num(runtime['trigger_station_occupancy'])}，建议待确认"
        ),
    }


def _alert_reason(event, runtime):
    occ_thr = runtime["trigger_aisle_occupancy"] if as_str(event["object_type"]) == "巷道" else runtime["trigger_station_occupancy"]
    return (
        f"占用率{fmt_num(event['occupancy'])}>{fmt_num(occ_thr)}"
        f"；积压{int(event['backlog'])}>{int(runtime['trigger_backlog_tasks'])}"
        f"；等待{int(event['wait_sec'])}s>{int(runtime['trigger_wait_sec'])}s"
        f"；严重等级{event['severity']}"
    )


def _recovery_reason(event, runtime):
    occ_thr = runtime["trigger_aisle_occupancy"] if as_str(event["object_type"]) == "巷道" else runtime["trigger_station_occupancy"]
    f = float(runtime["recovery_factor"])
    return (
        f"占用率{fmt_num(event['occupancy'])}≤{fmt_num(float(occ_thr) * f)}"
        f"；积压{int(event['backlog'])}≤{fmt_num(int(runtime['trigger_backlog_tasks']) * f)}"
        f"；等待{int(event['wait_sec'])}s≤{fmt_num(int(runtime['trigger_wait_sec']) * f)}s"
        f"；满足恢复条件"
    )


def congestion_regulate(norm, strategy, pre_split, ranking):
    runtime = strategy["runtime"]
    orders_by_id, tasks_by_order, events = build_indexes(norm)
    locations, devices = norm["locations"], norm["devices"]

    records = ranking["records"]
    waves = [dict(w) for w in pre_split["waves"]]
    task_wave = {tid: records[tid]["initial_wave_id"] for tid in records}
    current_full_order = list(ranking["base_order"])
    active_hold_events, pending_reroute, commands, regulation_log = {}, [], [], []
    cmd_counter = 0

    def order_key(tid):
        r = records[tid]
        return (-r["tier"], -r["score"], r["start_at"], r["task_id"])

    def recompute_full_order():
        released = [t for t in records if not records[t]["held"]]
        held = [t for t in records if records[t]["held"]]
        return sorted(released, key=order_key) + sorted(held, key=order_key)

    def emit(cmd_type, **fields):
        nonlocal cmd_counter
        cmd_counter += 1
        cmd = {"cmd_id": f"C{cmd_counter:03d}", "type": cmd_type, "status": "EFFECTIVE"}
        cmd.update(fields)
        commands.append(cmd)
        return cmd

    def wave_ids_now():
        return [w["wave_id"] for w in waves]

    for event in events:
        ev_id, ev_time = as_str(event["event_id"]), as_str(event["time"])
        otype, oid = as_str(event["object_type"]), as_str(event["object_id"])
        before_task_order = list(current_full_order)
        before_wave_ids = wave_ids_now()
        cmd_ids = []

        if as_str(event["action"]) == "告警":
            if not _alert_triggered(event, runtime):
                regulation_log.append({
                    "event_id": ev_id, "event_time": ev_time, "decision": "NOT_TRIGGERED",
                    "trigger_reason": "未达到告警阈值", "command_ids": [],
                    "before": {"task_order": before_task_order, "wave_ids": before_wave_ids},
                    "after": {"task_order": before_task_order, "wave_ids": before_wave_ids},
                })
                continue

            affected = _affected_tasks(event, records, orders_by_id, devices)
            newly = [t for t in affected if not records[t]["held"]]

            if newly:
                for t in newly:
                    records[t]["held"] = True
                    records[t]["hold_event_ids"].add(ev_id)
                active_hold_events[ev_id] = {"object_type": otype, "object_id": oid}
                hold = emit("HOLD", event_id=ev_id, target_type="STATION" if otype == "工位" else ("CONVEYOR" if otype == "输送线" else "AISLE"),
                            target_id=oid, affected_tasks=list(newly), reason=_alert_reason(event, runtime), effective_at=ev_time)
                cmd_ids.append(hold["cmd_id"])

            after = recompute_full_order()
            if after != current_full_order:
                rr = emit("RERANK", event_id=ev_id, before_order=list(current_full_order), after_order=list(after),
                          reason="被截流任务不参与释放，非拥堵工位任务前移", effective_at=ev_time)
                cmd_ids.append(rr["cmd_id"])
                current_full_order = after

            if otype == "工位":
                limit = _release_limit(oid, float(event["occupancy"]), runtime, devices)
                new_waves = []
                for w in waves:
                    if w["workstation"] == oid and not w["is_split_batch"] and w["detail_count"] > limit:
                        chunks = _chunk_orders(w["orders"], orders_by_id, limit)
                        if len(chunks) <= 1:
                            new_waves.append(w)
                            continue
                        child_ids, child_waves = [], []
                        for ci, chunk in enumerate(chunks, 1):
                            child_id = f"{w['wave_id']}-{ci}"
                            child = _build_child_wave(w, chunk, orders_by_id, tasks_by_order, locations, devices, child_id, limit)
                            child_waves.append(child)
                            child_ids.append(child_id)
                            for oid2 in chunk:
                                for tid in order_task_ids(oid2, tasks_by_order):
                                    if tid in task_wave:
                                        task_wave[tid] = child_id
                        new_waves.extend(child_waves)
                        sp = emit("SPLIT", event_id=ev_id, source_wave_id=w["wave_id"], result_wave_ids=child_ids,
                                  reason=f"{oid}实时可释放上限{limit}明细行，{w['wave_id']}为{w['detail_count']}明细行超限", effective_at=ev_time)
                        cmd_ids.append(sp["cmd_id"])
                    else:
                        new_waves.append(w)
                waves = new_waves

            reroute_count = 0
            for tid in sorted([t for t in newly], key=order_key):
                if reroute_count >= int(runtime["max_reroutes_per_event"]):
                    break
                order = orders_by_id[records[tid]["order_id"]]
                from_station = as_str(order["station"])
                from_target = as_str(next(t["target_location"] for t in norm["tasks"] if as_str(t["task_id"]) == tid))
                ok, backup, to_target = _can_reroute(from_target, from_station, event, devices, locations, runtime)
                if not ok:
                    continue
                rt = emit("REROUTE_WORKSTATION", event_id=ev_id, task_id=tid, from_workstation=from_station,
                          to_workstation=backup, from_target_location=from_target, to_target_location=to_target,
                          reason=recommend_route_workstation(norm, strategy, tid, event)["reason"],
                          effective_at=ev_time, status="PENDING_CONFIRMATION")
                rt["closed_by_event"] = None
                pending_reroute.append({"cmd": rt, "object_type": otype, "object_id": oid})
                cmd_ids.append(rt["cmd_id"])
                reroute_count += 1

            regulation_log.append({
                "event_id": ev_id, "event_time": ev_time, "decision": "TRIGGERED", "trigger_reason": _alert_reason(event, runtime),
                "command_ids": cmd_ids,
                "before": {"task_order": before_task_order, "wave_ids": before_wave_ids},
                "after": {"task_order": list(current_full_order), "wave_ids": wave_ids_now()},
            })

        else:
            if not _recovery_ok(event, runtime):
                regulation_log.append({
                    "event_id": ev_id, "event_time": ev_time, "decision": "IGNORED_RECOVERY",
                    "trigger_reason": "恢复指标未全部达标，不释放、不合并", "command_ids": [],
                    "before": {"task_order": before_task_order, "wave_ids": before_wave_ids},
                    "after": {"task_order": before_task_order, "wave_ids": before_wave_ids},
                })
                continue

            if otype == "工位":
                limit = _release_limit(oid, float(event["occupancy"]), runtime, devices)
                merge_limit = min(limit, int(runtime["wave_max_details"]))
                new_waves, i, merge_seq = [], 0, 0
                while i < len(waves):
                    w = waves[i]
                    if w["workstation"] != oid:
                        new_waves.append(w)
                        i += 1
                        continue
                    run = [w]
                    j = i + 1
                    while j < len(waves) and waves[j]["workstation"] == oid and waves[j]["time_slot"] == w["time_slot"] and waves[j]["type"] == w["type"]:
                        run.append(waves[j]); j += 1
                    i = j
                    buffer, buf_orders, buf_details = [], 0, 0
                    for rw in run:
                        if buffer and (buf_orders + rw["order_count"] > int(runtime["wave_max_orders"]) or buf_details + rw["detail_count"] > merge_limit):
                            _flush_merge(buffer, buf_orders, buf_details, new_waves, orders_by_id, tasks_by_order, locations, devices,
                                         emit, cmd_ids, ev_id, ev_time, oid, merge_limit, task_wave, commands, merge_seq)
                            merge_seq += 1
                            buffer, buf_orders, buf_details = [], 0, 0
                        buffer.append(rw)
                        buf_orders += rw["order_count"]
                        buf_details += rw["detail_count"]
                    if buffer:
                        _flush_merge(buffer, buf_orders, buf_details, new_waves, orders_by_id, tasks_by_order, locations, devices,
                                     emit, cmd_ids, ev_id, ev_time, oid, merge_limit, task_wave, commands, merge_seq)
                        merge_seq += 1
                waves = new_waves

            released = []
            for evid in list(active_hold_events.keys()):
                if active_hold_events[evid]["object_type"] == otype and active_hold_events[evid]["object_id"] == oid:
                    for tid in list(records.keys()):
                        if evid in records[tid]["hold_event_ids"]:
                            records[tid]["hold_event_ids"].discard(evid)
                            if not records[tid]["hold_event_ids"] and records[tid]["held"]:
                                records[tid]["held"] = False
                                released.append(tid)
                    del active_hold_events[evid]
            if released:
                rel = emit("RELEASE", event_id=ev_id, target_type="STATION" if otype == "工位" else ("CONVEYOR" if otype == "输送线" else "AISLE"),
                           target_id=oid, affected_tasks=sorted(released), reason=_recovery_reason(event, runtime), effective_at=ev_time)
                cmd_ids.append(rel["cmd_id"])
                for c in commands:
                    if c["type"] == "HOLD" and c["target_id"] == oid and c["status"] == "EFFECTIVE":
                        c["status"] = "RELEASED"
                        c["closed_by"] = rel["cmd_id"]

            after = recompute_full_order()
            if after != current_full_order:
                rr = emit("RERANK", event_id=ev_id, before_order=list(current_full_order), after_order=list(after),
                          reason="解除截流后任务恢复可释放，按统一分数规则重排", effective_at=ev_time)
                cmd_ids.append(rr["cmd_id"])
                current_full_order = after

            for item in pending_reroute[:]:
                if item["object_type"] == otype and item["object_id"] == oid:
                    item["cmd"]["status"] = "EXPIRED"
                    item["cmd"]["closed_by_event"] = ev_id
                    pending_reroute.remove(item)

            regulation_log.append({
                "event_id": ev_id, "event_time": ev_time, "decision": "RECOVERED", "trigger_reason": _recovery_reason(event, runtime),
                "command_ids": cmd_ids,
                "before": {"task_order": before_task_order, "wave_ids": before_wave_ids},
                "after": {"task_order": list(current_full_order), "wave_ids": wave_ids_now()},
            })

    for idx, tid in enumerate(current_full_order, 1):
        records[tid]["final_rank"] = idx

    return {
        "records": records, "current_full_order": current_full_order, "task_wave": task_wave,
        "waves": waves, "commands": commands, "regulation_log": regulation_log,
        "active_holds": sum(1 for t in records.values() if t["held"]),
    }


def _flush_merge(buffer, buf_orders, buf_details, new_waves, orders_by_id, tasks_by_order, locations, devices,
                 emit, cmd_ids, ev_id, ev_time, oid, merge_limit, task_wave, commands, merge_seq):
    if len(buffer) == 1:
        new_waves.append(buffer[0])
        return
    merged_orders = [oid for w in buffer for oid in w["orders"]]
    details = sum(int(orders_by_id[oid]["details"]) for oid in merged_orders)
    areas, aisles = orders_geometry(merged_orders, tasks_by_order, locations)
    capacity = float(devices[oid]["capacity"])
    roots = {w["root_id"] for w in buffer}
    common_root = next(iter(roots)) if len(roots) == 1 else buffer[0]["root_id"]
    new_id = f"{common_root}-M{merge_seq + 1}"
    merged = {
        "wave_id": new_id, "time_slot": buffer[0]["time_slot"], "time_slot_code": buffer[0]["time_slot_code"],
        "type": buffer[0]["type"], "type_code": buffer[0]["type_code"], "orders": merged_orders,
        "order_count": len(merged_orders), "detail_count": details, "workstation": oid,
        "areas": areas, "aisles": aisles, "primary_area": buffer[0]["primary_area"], "primary_aisle": buffer[0]["primary_aisle"],
        "estimated_min": math.ceil(details / capacity * 60), "oversize": False,
        "is_split_batch": False, "root_id": common_root, "source_wave_ids": [w["wave_id"] for w in buffer],
    }
    new_waves.append(merged)
    for oid2 in merged_orders:
        for tid in order_task_ids(oid2, tasks_by_order):
            if tid in task_wave:
                task_wave[tid] = new_id
    source_ids = merged["source_wave_ids"]
    cmd = emit("MERGE", event_id=ev_id, source_wave_ids=source_ids, result_wave_id=new_id,
               reason=f"{oid}恢复后实时可释放上限{merge_limit}明细行；合并后{details}明细行、{len(merged_orders)}订单未超限",
               effective_at=ev_time)
    cmd_ids.append(cmd["cmd_id"])
    for c in commands:
        if c["type"] == "SPLIT" and c["result_wave_ids"] == source_ids and c["status"] == "EFFECTIVE":
            c["status"] = "SUPERSEDED"
            c["closed_by"] = cmd["cmd_id"]
