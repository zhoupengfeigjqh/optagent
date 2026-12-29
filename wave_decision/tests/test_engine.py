# -*- coding: utf-8 -*-
"""走查数据集与三工作簿输出回归测试。"""

from __future__ import annotations

from collections import Counter
from io import BytesIO
from pathlib import Path

from openpyxl import load_workbook

from engine import run_full
from make_input import build
from output import RESULT_FILE_NAME, RESULT_SHEETS, build_workbook_bytes, write_result
from data import read_input, validate


def _result(tmp_path: Path):
    path = tmp_path / "walkthrough.xlsx"
    build(str(path))
    norm = read_input(str(path))
    report = validate(norm)
    return run_full(norm, report)


def test_walkthrough_covers_gate_window_and_schedule_states(tmp_path: Path):
    result = _result(tmp_path)
    metrics = result["metrics"]
    states = result["states"]

    assert Counter(state["gate_result"] for state in states.values()) == {
        "GATE_PASS": 18, "WAIT_GATE": 4, "BLOCKED": 2,
    }
    assert Counter(state["window_state"] for state in states.values()) == {
        "OPEN": 22, "EXPIRED": 1, "NOT_OPEN": 1,
    }
    assert Counter(state["schedule_status"] for state in states.values()) == {
        "RELEASABLE": 16, "WAIT_GATE": 4, "BLOCKED": 2, "WINDOW_MISSED": 1, "HELD": 1,
    }
    assert metrics["input_orders"] == 21
    assert metrics["eligible_orders"] == 15
    assert metrics["initial_wave_count"] == 9
    assert metrics["final_wave_count"] == 9
    assert metrics["command_count"] == 16
    assert metrics["cross_library_mixed_waves"] == 0
    assert len(result["congestion"]["execution_sequence"]) == 16
    assert {state["library_type"] for state in states.values()} == {"堆垛机立库", "料箱立库"}
    assert {state["scenario"] for state in states.values()} == {
        "PLT-S3", "PLT-S5", "PLT-S6", "TOTE-S3", "TOTE-S5A", "TOTE-S5B",
    }
    assert any("门禁证据已过期" == state["gate_reason"] for state in states.values())
    assert any("缺少" in state["gate_reason"] for state in states.values())
    assert any(state["window_state"] == "NOT_OPEN" for state in states.values())
    assert any(state["schedule_status"] == "WINDOW_MISSED" for state in states.values())
    assert any(state["schedule_status"] == "HELD" for state in states.values())


def test_regulation_commands_cover_all_types_and_boundaries(tmp_path: Path):
    result = _result(tmp_path)
    commands = result["congestion"]["commands"]
    assert {command["type"] for command in commands} == {
        "HOLD", "RERANK", "SPLIT", "REROUTE_WORKSTATION", "MERGE", "RELEASE",
    }
    assert all(command.get("effective_at") for command in commands)
    assert [event["decision"] for event in result["congestion"]["regulation_log"]] == [
        "TRIGGERED", "TRIGGERED", "NOT_TRIGGERED", "IGNORED_RECOVERY", "TRIGGERED", "RECOVERED", "RECOVERED",
    ]
    assert result["metrics"]["window_missed_count"] == 1
    assert result["metrics"]["active_holds"] == 1
    assert any(command["type"] == "HOLD" and command["status"] == "EFFECTIVE" for command in commands)
    assert any(command["type"] == "REROUTE_WORKSTATION" and command["status"] == "EXPIRED" for command in commands)
    assert any(command["type"] == "SPLIT" and command["status"] == "SUPERSEDED" for command in commands)


def test_one_workbook_with_every_table_on_its_own_sheet(tmp_path: Path):
    result = _result(tmp_path)
    out = tmp_path / "output"
    path = write_result(result, str(out))
    assert Path(path).name == RESULT_FILE_NAME
    assert [item.name for item in out.iterdir()] == [RESULT_FILE_NAME]

    name, payload = build_workbook_bytes(result)
    assert name == RESULT_FILE_NAME
    expected_headers = {
        "wave_pre_split_plan": "wave_id", "task_priority_rank": "task_id",
        "congestion_regulation_commands": "cmd_id", "regulation_log": "event_id", "metrics": "metric",
        "gate_results": "task_id", "window_status": "task_id", "waiting_or_blocked": "task_id",
        "run_info": "key", "policy_snapshot": "key", "validation_report": "级别",
    }
    workbook = load_workbook(BytesIO(payload), data_only=True)
    assert workbook.sheetnames == RESULT_SHEETS
    assert len(workbook.sheetnames) == len(expected_headers) == 11
    for sheet_name, header in expected_headers.items():
        ws = workbook[sheet_name]
        assert ws["A1"].value == header
        assert ws.freeze_panes == "A2"
    workbook.close()
