# -*- coding: utf-8 -*-
"""04版输出：一个 Excel 包含全部结果表；一张工作表只放一张表，首行是表头。"""

from __future__ import annotations

import io
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from config import GATE_PASS, WINDOW_MISSED

RESULT_FILE_NAME = "智能波次决策_结果.xlsx"
RESULT_SHEETS = [
    "wave_pre_split_plan", "task_priority_rank", "congestion_regulation_commands",
    "regulation_log", "metrics", "gate_results", "window_status", "waiting_or_blocked",
    "run_info", "policy_snapshot", "validation_report",
]

HEADER_FILL = PatternFill("solid", fgColor="173B57")
ALT_FILL = PatternFill("solid", fgColor="F3F7FA")
HEADER_FONT = Font(name="Microsoft YaHei", bold=True, color="FFFFFF", size=10)
BODY_FONT = Font(name="Microsoft YaHei", size=10)
WRAP = Alignment(wrap_text=True, vertical="top")


def _value(value):
    if value is None:
        return ""
    if isinstance(value, bool):
        return "是" if value else "否"
    if isinstance(value, (list, tuple, set)):
        return ";".join(str(x) for x in value)
    return value


def _workbook(sheets: list[tuple[str, list[str], list[dict]]]) -> Workbook:
    """每个工作表只写一张表，表头在 A1，冻结首行。"""
    wb = Workbook()
    wb.remove(wb.active)
    for name, headers, rows in sheets:
        ws = wb.create_sheet(title=name[:31])
        ws.append(headers)
        for cell in ws[1]:
            cell.fill, cell.font = HEADER_FILL, HEADER_FONT
            cell.alignment = Alignment(wrap_text=True, vertical="center")
        for index, data in enumerate(rows, start=2):
            ws.append([_value(data.get(header, "")) for header in headers])
            for cell in ws[index]:
                cell.font, cell.alignment = BODY_FONT, WRAP
                if index % 2 == 1:
                    cell.fill = ALT_FILL
        ws.freeze_panes = "A2"
        for col, header in enumerate(headers, 1):
            longest = max([len(str(header))] + [len(str(_value(row.get(header, "")))) for row in rows])
            ws.column_dimensions[get_column_letter(col)].width = min(max(12, longest * 1.9), 60)
    return wb


def _window_type(scenario: str) -> str:
    return {"PLT-S6": "T+3", "TOTE-S5A": "PRODUCTION_ORDER", "TOTE-S5B": "PRODUCTION_ORDER"}.get(scenario, "PRODUCTION_PLAN")


def _flatten(prefix: str, value, out: list[dict]) -> None:
    if isinstance(value, dict):
        for key, child in value.items():
            _flatten(f"{prefix}.{key}" if prefix else str(key), child, out)
    else:
        out.append({"key": prefix, "value": value})


def _wave_table(result: dict) -> tuple[list[str], list[dict]]:
    headers = [
        "wave_id", "library_type", "scenario", "scenario_name", "business_window_start", "business_window_end",
        "time_slot", "type", "orders", "containers", "order_count", "carrier_type", "unit_count",
        "workstation", "areas", "aisles", "estimated_min", "oversize", "release_status", "source_wave_ids",
    ]
    rows = [{
        "wave_id": wave["wave_id"], "library_type": wave["library_type"], "scenario": wave["scenario"],
        "scenario_name": wave["scenario_name"], "business_window_start": wave["window_start"],
        "business_window_end": wave["window_end"], "time_slot": wave["time_slot"], "type": wave["type"],
        "orders": wave["orders"], "containers": wave["containers"], "order_count": wave["order_count"],
        "carrier_type": wave["carrier_type"], "unit_count": wave["unit_count"], "workstation": wave["workstation"],
        "areas": wave["areas"], "aisles": wave["aisles"], "estimated_min": wave["estimated_min"],
        "oversize": wave["oversize"], "release_status": wave["release_status"], "source_wave_ids": wave["source_wave_ids"],
    } for wave in result["pre_split"]["waves"]]
    return headers, rows


def _rank_table(result: dict) -> tuple[list[str], list[dict]]:
    states, congestion, ranking, strategy = result["states"], result["congestion"], result["ranking"], result["strategy"]
    rows = []
    for task_id in congestion["current_full_order"]:
        record, state = ranking["records"][task_id], states[task_id]
        rows.append({
            "task_id": task_id, "order_id": record["order_id"], "wave_id": congestion["task_wave"].get(task_id, ""),
            "library_type": record["library_type"], "scenario": record["scenario"],
            "rank_initial": record["initial_rank"], "rank_final": record["final_rank"],
            "execution_rank": record.get("execution_rank", ""), "score": record["score"],
            **{f"factor_{k}": v for k, v in record["score_factors"].items()},
            **{f"weight_{k}": v for k, v in record["weights"].items()},
            **{f"contrib_{k}": v for k, v in record["score_breakdown"].items()},
            "strategy_code": strategy["code"], "strategy_version": strategy["version"],
            "plan_start": record["plan_start"], "time_window_end": record["time_window_end"],
            "priority_tier": record["tier"], "schedule_status": state["schedule_status"],
            "held_by_events": sorted(record["hold_event_ids"]),
        })
    headers = [
        "task_id", "order_id", "wave_id", "library_type", "scenario", "rank_initial", "rank_final",
        "execution_rank", "score", "factor_U", "factor_P", "factor_B", "factor_D", "factor_Y",
        "weight_U", "weight_P", "weight_B", "weight_D", "weight_Y", "contrib_U", "contrib_P", "contrib_B",
        "contrib_D", "contrib_Y", "strategy_code", "strategy_version", "plan_start", "time_window_end",
        "priority_tier", "schedule_status", "held_by_events",
    ]
    return headers, rows


def _gate_table(result: dict) -> tuple[list[str], list[dict]]:
    rows = []
    for state in result["states"].values():
        gates = state["gate_rows"] or [{
            "gate_code": "BUSINESS_STATUS", "gate_name": "订单/任务有效性", "gate_result": state["gate_result"],
            "reason": state["gate_reason"], "source": "", "snapshot_time": "", "valid_until": "",
        }]
        for gate in gates:
            rows.append({
                "task_id": state["task_id"], "order_id": state["order_id"],
                "library_type": state["library_type"], "scenario": state["scenario"],
                "gate_code": gate["gate_code"], "gate_name": gate["gate_name"], "result": gate["gate_result"],
                "overall_result": state["gate_result"], "reason": gate["reason"] or state["gate_reason"],
                "overall_reason": state["gate_reason"], "source": gate["source"],
                "snapshot_time": gate["snapshot_time"], "valid_until": gate["valid_until"],
                "schedule_status": state["schedule_status"], "plan_start": state["task"]["plan_start"],
            })
    return [
        "task_id", "order_id", "library_type", "scenario", "gate_code", "gate_name", "result",
        "overall_result", "reason", "overall_reason", "source", "snapshot_time", "valid_until",
        "schedule_status", "plan_start",
    ], rows


def _window_table(result: dict) -> tuple[list[str], list[dict]]:
    rows = [{
        "task_id": state["task_id"], "order_id": state["order_id"], "library_type": state["library_type"],
        "scenario": state["scenario"], "window_type": _window_type(state["scenario"]),
        "window_start": state["window_start"], "window_end": state["window_end"],
        "window_state": state["window_state"], "schedule_status": state["schedule_status"],
        "plan_start": state["task"]["plan_start"],
    } for state in result["states"].values()]
    return [
        "task_id", "order_id", "library_type", "scenario", "window_type", "window_start", "window_end",
        "window_state", "schedule_status", "plan_start",
    ], rows


def _waiting_table(result: dict) -> tuple[list[str], list[dict]]:
    rows = []
    for state in result["states"].values():
        if state["gate_result"] == GATE_PASS and state["schedule_status"] != WINDOW_MISSED:
            continue
        first_bad = next((gate for gate in state["gate_rows"] if gate["gate_result"] != "PASS"), None)
        rows.append({
            "task_id": state["task_id"], "order_id": state["order_id"], "library_type": state["library_type"],
            "scenario": state["scenario"], "gate_result": state["gate_result"],
            "schedule_status": state["schedule_status"],
            "reason": "拥堵恢复时已错过业务窗口，转WINDOW_MISSED" if state["schedule_status"] == WINDOW_MISSED else state["gate_reason"],
            "source": first_bad["source"] if first_bad else "", "snapshot_time": first_bad["snapshot_time"] if first_bad else "",
            "window_type": _window_type(state["scenario"]), "window_start": state["window_start"],
            "window_end": state["window_end"], "window_state": state["window_state"],
            "plan_start": state["task"]["plan_start"],
        })
    return [
        "task_id", "order_id", "library_type", "scenario", "gate_result", "schedule_status", "reason", "source",
        "snapshot_time", "window_type", "window_start", "window_end", "window_state", "plan_start",
    ], rows


def _command_table(result: dict) -> tuple[list[str], list[dict]]:
    headers = [
        "cmd_id", "type", "event_id", "effective_at", "status", "target_type", "target_id", "affected_tasks",
        "before_order", "after_order", "source_wave_id", "result_wave_ids", "source_wave_ids", "result_wave_id",
        "task_id", "from_workstation", "to_workstation", "from_target_location", "to_target_location", "reason",
        "closed_by", "closed_by_event",
    ]
    return headers, [{header: command.get(header, "") for header in headers} for command in result["congestion"]["commands"]]


def _log_table(result: dict) -> tuple[list[str], list[dict]]:
    headers = [
        "event_id", "event_time", "decision", "trigger_reason", "command_ids",
        "before_task_order", "after_task_order", "before_wave_ids", "after_wave_ids",
    ]
    rows = [{
        "event_id": event["event_id"], "event_time": event["event_time"], "decision": event["decision"],
        "trigger_reason": event["trigger_reason"], "command_ids": event["command_ids"],
        "before_task_order": event["before"]["task_order"], "after_task_order": event["after"]["task_order"],
        "before_wave_ids": event["before"]["wave_ids"], "after_wave_ids": event["after"]["wave_ids"],
    } for event in result["congestion"]["regulation_log"]]
    return headers, rows


def _metric_table(result: dict) -> tuple[list[str], list[dict]]:
    return ["metric", "value"], [{"metric": key, "value": value} for key, value in result["metrics"].items()]


def _run_info_table(result: dict) -> tuple[list[str], list[dict]]:
    return ["key", "value"], [{"key": key, "value": value} for key, value in result["run_info"].items()]


def _policy_table(result: dict) -> tuple[list[str], list[dict]]:
    rows: list[dict] = []
    _flatten("", result["policy_snapshot"], rows)
    return ["key", "value"], rows


def _validation_table(result: dict) -> tuple[list[str], list[dict]]:
    return ["级别", "校验项", "说明"], [{
        "级别": row["级别"], "校验项": row["对象"], "说明": row["说明"],
    } for row in result["report"]]


def build_workbook(result: dict) -> Workbook:
    tables = {
        "wave_pre_split_plan": _wave_table(result),
        "task_priority_rank": _rank_table(result),
        "congestion_regulation_commands": _command_table(result),
        "regulation_log": _log_table(result),
        "metrics": _metric_table(result),
        "gate_results": _gate_table(result),
        "window_status": _window_table(result),
        "waiting_or_blocked": _waiting_table(result),
        "run_info": _run_info_table(result),
        "policy_snapshot": _policy_table(result),
        "validation_report": _validation_table(result),
    }
    return _workbook([(name, *tables[name]) for name in RESULT_SHEETS])


def workbook_bytes(workbook: Workbook) -> bytes:
    buf = io.BytesIO()
    workbook.save(buf)
    return buf.getvalue()


def build_workbook_bytes(result: dict) -> tuple[str, bytes]:
    return RESULT_FILE_NAME, workbook_bytes(build_workbook(result))


def write_result(result: dict, out_dir: str) -> str:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    path = out / RESULT_FILE_NAME
    build_workbook(result).save(path)
    return str(path)
