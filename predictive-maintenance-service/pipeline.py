# -*- coding: utf-8 -*-
"""预测性维护主流程（纯函数串联，main.py 与 MCP 服务共用）。

输入工作簿 → 校验 → 逐台设备：工况对齐/多源偏差/HI → RUL → 故障诊断 → 维护建议 → 汇总。
"""
from __future__ import annotations

from config import LEVEL_ORDER
from data import load_input
from diagnose import diagnose_device
from health import evaluate_device
from recommend import recommend_device
from rul import compute_rul


def _level_rank(level: str) -> int:
    try:
        return LEVEL_ORDER.index(level)
    except ValueError:
        return 0


def run_full(workbook_path: str) -> dict:
    data = load_input(workbook_path)
    strategy = data["strategy"]
    report = data["report"]
    devices_out = []

    for did in sorted(data["devices"]):
        device = data["devices"][did]
        labels = data["labels"][did]
        ev = evaluate_device(
            device,
            data["sensors"],
            data["windows"],
            data["telemetry"][did],
            labels,
            strategy,
            report,
        )
        rul = compute_rul(ev["daily"], labels, strategy, device["hi_fail"])
        diagnosis = diagnose_device(device, ev, strategy)
        recommendation = recommend_device(device, ev, rul, diagnosis, strategy, data["schedule"])
        devices_out.append({
            "device": device,
            "evaluation": ev,
            "rul": rul,
            "diagnosis": diagnosis,
            "recommendation": recommendation,
        })

    alert_count = sum(
        1 for d in devices_out if d["recommendation"]["level"] in ("二级预警", "三级严重", "四级紧急")
    )
    highest = max(
        (d["recommendation"]["level"] for d in devices_out),
        key=_level_rank,
        default="正常",
    )
    shortest = min(devices_out, key=lambda d: d["rul"]["rul_low_days"])
    shortest_range = f"{shortest['rul']['rul_low_days']:g}~{shortest['rul']['rul_high_days']:g}"
    total_days = sum(len(d["evaluation"]["days"]) for d in devices_out)

    metrics = {
        "设备数": len(devices_out),
        "振动窗口数": len(data["windows"]),
        "评估总天数": total_days,
        "告警设备数": alert_count,
        "最高预警等级": highest,
        "最短RUL区间": shortest_range,
    }
    return {
        "devices": devices_out,
        "strategy": strategy,
        "report": report,
        "metrics": metrics,
    }
