# -*- coding: utf-8 -*-
"""核心算法与编排单测：合成输入走查、确定性、边界与阈值。"""
from __future__ import annotations

from datetime import date
from pathlib import Path

from openpyxl import Workbook, load_workbook

import config
from data import load_input
from health import evaluate_device, fuzzy_hi
from pipeline import run_full
from recommend import classify_level, recommend_device
from rul import compute_rul
from signal_features import bearing_frequencies

INPUT_FILE = Path(__file__).resolve().parents[1] / "data/input/预测性维护_输入_最小走查.xlsx"


def test_run_full_minimal_walkthrough():
    result = run_full(str(INPUT_FILE))
    assert result["metrics"]["设备数"] == 2
    assert result["metrics"]["振动窗口数"] == 60
    assert result["metrics"]["告警设备数"] == 1

    by_id = {d["device"]["device_id"]: d for d in result["devices"]}
    cj01, cj02 = by_id["CJ-01"], by_id["CJ-02"]

    # 退化设备：命中轴承外圈磨损，RUL 区间有效，建议窗口给出动作
    primary = cj01["diagnosis"]["primary"]
    assert primary["type"] == "轴承外圈磨损"
    assert primary["location"] == "驱动端轴承"
    assert cj01["recommendation"]["level"] in ("二级预警", "三级严重", "四级紧急")
    rul = cj01["rul"]
    assert 0 < rul["rul_low_days"] <= rul["rul_days"] <= rul["rul_high_days"] <= 365
    assert rul["confidence"] in ("高", "中", "低")
    assert "更换轴承" in cj01["recommendation"]["action"]
    assert cj01["evaluation"]["latest"]["hi"] < 60

    # 健康设备：正常、RUL 封顶、无故障
    assert cj02["recommendation"]["level"] == "正常"
    assert cj02["rul"]["capped"] is True
    assert cj02["diagnosis"]["primary"]["type"] == "无明显故障特征"
    assert cj02["evaluation"]["latest"]["hi"] >= 85


def test_run_full_is_deterministic():
    first = run_full(str(INPUT_FILE))
    second = run_full(str(INPUT_FILE))
    for a, b in zip(first["devices"], second["devices"]):
        assert a["evaluation"]["daily"] == b["evaluation"]["daily"]
        assert a["rul"] == b["rul"]
        assert a["diagnosis"] == b["diagnosis"]
        assert a["recommendation"] == b["recommendation"]
    assert first["metrics"] == second["metrics"]


def test_bearing_frequencies_in_order():
    bf = bearing_frequencies(1480, 9, 8, 40, 15)
    assert 24 < bf["shaft"] < 25
    assert 0 < bf["FTF"] < bf["shaft"]
    assert bf["BPFI"] > bf["BPFO"] > bf["BSF"] > 0


def test_fuzzy_hi_bounds_and_monotonic():
    strat = dict(config.DEFAULT_STRATEGY)
    healthy = fuzzy_hi(0.0, 0.0, 0.0, strat)
    mild = fuzzy_hi(0.4, 0.2, 0.2, strat)
    severe = fuzzy_hi(1.0, 1.0, 1.0, strat)
    worst = fuzzy_hi(1.5, 1.5, 1.5, strat)
    assert 5.0 <= worst < severe < mild < healthy <= 95.0


def test_classify_level_boundaries():
    strat = dict(config.DEFAULT_STRATEGY)
    assert classify_level(20, 25, 0, strat, "轴承外圈磨损") == "四级紧急"
    assert classify_level(60, 25, 2, strat, "轴承外圈磨损") == "四级紧急"
    assert classify_level(60, 25, 5, strat, "轴承外圈磨损") == "三级严重"
    assert classify_level(70, 25, 12, strat, "轴承外圈磨损") == "二级预警"
    assert classify_level(70, 25, 40, strat, "轴承外圈磨损") == "一级关注"
    assert classify_level(95, 25, 365, strat, "无明显故障特征") == "正常"


def _fake_device_eval(hi=70.0):
    daily = [{
        "date": "2025-06-30", "date_obj": date(2025, 6, 30), "window_count": 1,
        "rms": 0.1, "kurt": 3.0, "vib_dev": 0.5, "temp_dev": 0.4, "current_dev": 0.3, "hi": hi,
    }]
    return {"latest": daily[-1], "daily": daily, "days": [date(2025, 6, 30)]}


def test_recommend_avoids_peak_days():
    strat = dict(config.DEFAULT_STRATEGY)
    device = {"hi_fail": 25.0}
    ev = _fake_device_eval()
    rul = {
        "rul_low_days": 12.0, "rul_high_days": 14.0, "rul_days": 13.0, "confidence": "高",
    }
    diag = {"primary": {"type": "轴承外圈磨损", "location": "驱动端轴承"}}
    # 默认窗口为第 9~11 天；将 9/10/11 标为高峰，第 8 天低峰 -> 前移并标记避开高峰
    end = date(2025, 6, 30)
    from datetime import timedelta
    schedule = {end + timedelta(days=o): True for o in (9, 10, 11)}
    schedule[end + timedelta(days=8)] = False
    rec = recommend_device(device, ev, rul, diag, strat, schedule)
    assert rec["level"] == "二级预警"
    assert rec["avoided_peak"] is True
    assert rec["offsets"][1] == 8
    assert rec["start_date"] == (end + timedelta(days=rec["offsets"][0])).isoformat()
    assert "更换轴承" in rec["advice"]


def test_recommend_immediate_for_critical():
    strat = dict(config.DEFAULT_STRATEGY)
    device = {"hi_fail": 25.0}
    ev = _fake_device_eval(hi=20.0)
    rul = {"rul_low_days": 0.0, "rul_high_days": 0.0, "rul_days": 0.0, "confidence": "高"}
    diag = {"primary": {"type": "轴承外圈磨损", "location": "驱动端轴承"}}
    rec = recommend_device(device, ev, rul, diag, strat, {})
    assert rec["level"] == "四级紧急"
    assert rec["window_text"] == "立即（第0天）"
    assert "立即停机" in rec["advice"]


def test_rul_caps_when_no_degradation():
    days = []
    for i in range(10):
        days.append({
            "date": f"2025-06-{i + 1:02d}", "date_obj": date(2025, 6, i + 1), "window_count": 1,
            "rms": 0.1, "kurt": 3.0, "vib_dev": 0.01, "temp_dev": 0.0, "current_dev": 0.0, "hi": 95.0,
        })
    rul = compute_rul(days, [], dict(config.DEFAULT_STRATEGY), 25.0)
    assert rul["capped"] is True
    assert rul["rul_low_days"] == rul["rul_high_days"] == 365.0
    assert all(v is None for v in rul["models"].values()) or rul["models"]


def test_load_input_missing_sheet_raises(tmp_path: Path):
    wb = load_workbook(INPUT_FILE, read_only=True)
    names = list(wb.sheetnames)
    wb.close()
    wb2 = Workbook()
    wb2.remove(wb2.active)
    for name in names:
        wb2.create_sheet(name)
    wb2.remove(wb2["设备台账"])
    bad = tmp_path / "missing.xlsx"
    wb2.save(str(bad))
    try:
        load_input(str(bad))
        assert False, "缺少必需 sheet 应抛 ValueError"
    except ValueError as exc:
        assert "缺少 sheet" in str(exc)


def test_telemetry_condition_alignment_and_stats():
    data = load_input(str(INPUT_FILE))
    strat = data["strategy"]
    report = []
    ev = evaluate_device(
        data["devices"]["CJ-01"], data["sensors"], data["windows"],
        data["telemetry"]["CJ-01"], data["labels"]["CJ-01"], strat, report,
    )
    conds = {c["condition"] for c in ev["condition_stats"]}
    assert "水平运行" in conds and "货叉伸缩" in conds
    # 退化设备末期温度/电流偏差应上升
    latest = ev["latest"]
    assert latest["temp_dev"] > 0.3 and latest["current_dev"] > 0.3
    assert len(ev["daily"]) == 30
