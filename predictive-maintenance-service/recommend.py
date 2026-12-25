# -*- coding: utf-8 -*-
"""预警分级、维护时间窗口与可执行维护建议。

分级依据 RUL 区间下限：
  <= 紧急阈值 -> 四级紧急（立即停机）
  <= 三级阈值 -> 三级严重
  <= 二级阈值 -> 二级预警
  > 二级阈值且 HI 高 / 无故障 -> 正常，否则一级关注
时间窗口 = [RUL下限 - 维护安全余量 - 窗口天数 + 1, RUL下限 - 安全余量]，
若输入提供生产排班，则避开高峰日；窗口内全为高峰时向前搜索低峰日。
"""
from __future__ import annotations

import math
from datetime import date, timedelta

from config import (
    FAULT_ACTIONS,
    LEVEL_L1,
    LEVEL_L2,
    LEVEL_L3,
    LEVEL_L4,
    LEVEL_NORMAL,
)

NO_FAULT = "无明显故障特征"


def classify_level(hi: float, hi_fail: float, rul_low: float, strategy: dict, fault_type: str) -> str:
    if hi <= hi_fail or rul_low <= 0:
        return LEVEL_L4
    if rul_low <= strategy["紧急阈值_天"]:
        return LEVEL_L4
    if rul_low <= strategy["三级严重阈值_天"]:
        return LEVEL_L3
    if rul_low <= strategy["二级预警阈值_天"]:
        return LEVEL_L2
    if hi >= 85.0 and fault_type == NO_FAULT:
        return LEVEL_NORMAL
    return LEVEL_L1


def _is_peak(schedule: dict, d: date) -> bool:
    if not schedule:
        return False
    return bool(schedule.get(d, False))


def recommend_device(device: dict, device_eval: dict, rul: dict, diagnosis: dict,
                     strategy: dict, schedule: dict) -> dict:
    hi = device_eval["latest"]["hi"]
    hi_fail = device["hi_fail"]
    rul_low = rul["rul_low_days"]
    rul_high = rul["rul_high_days"]
    primary = diagnosis["primary"]
    fault_type = primary["type"]
    level = classify_level(hi, hi_fail, rul_low, strategy, fault_type)
    target = primary["location"]
    action = FAULT_ACTIONS.get(fault_type, "按计划点检")
    end_date: date = device_eval["days"][-1]

    basis = (
        f"HI={hi:.1f}，RUL={rul_low:.1f}~{rul_high:.1f}天（置信度{rul['confidence']}），"
        f"主故障={fault_type}，等级={level}"
    )

    if level == LEVEL_L4:
        return {
            "level": level,
            "action": "立即停机检修，中断设备运行" if hi <= hi_fail or rul_low <= 0 else action,
            "target": target,
            "window_text": "立即（第0天）",
            "start_date": end_date.isoformat(),
            "end_date": end_date.isoformat(),
            "avoided_peak": False,
            "offsets": [0, 0],
            "advice": f"立即停机检修，中断设备运行，检查并处理：{action}",
            "basis": basis,
        }

    if level == LEVEL_NORMAL:
        return {
            "level": level,
            "action": FAULT_ACTIONS[NO_FAULT],
            "target": target,
            "window_text": "按计划点检（本周期内无需专项维护）",
            "start_date": "—",
            "end_date": "—",
            "avoided_peak": False,
            "offsets": None,
            "advice": "设备健康状态正常，持续监测并按计划点检",
            "basis": basis,
        }

    safety = max(0.0, strategy["维护安全余量天数"])
    span = max(1, int(round(strategy["维护窗口天数"])))
    end_offset = max(1, int(math.floor(rul_low - safety)))
    start_offset = max(1, end_offset - span + 1)
    if start_offset > end_offset:
        start_offset = end_offset

    adjusted = False
    orig = (start_offset, end_offset)
    if schedule:
        lows = [o for o in range(start_offset, end_offset + 1)
                if not _is_peak(schedule, end_date + timedelta(days=o))]
        if lows:
            start_offset, end_offset = lows[0], lows[-1]
        else:
            found = None
            for o in range(start_offset - 1, max(0, start_offset - 1 - span * 2), -1):
                if o >= 1 and not _is_peak(schedule, end_date + timedelta(days=o)):
                    found = o
                    break
            if found is not None:
                end_offset = found
                start_offset = max(1, found - span + 1)
        adjusted = (start_offset, end_offset) != orig

    d_start = end_date + timedelta(days=start_offset)
    d_end = end_date + timedelta(days=end_offset)
    window_text = f"第{start_offset}至{end_offset}天（{d_start.isoformat()} 至 {d_end.isoformat()}）"
    advice = f"建议在第{start_offset}至{end_offset}天之间的生产低峰期{action}"
    return {
        "level": level,
        "action": action,
        "target": target,
        "window_text": window_text,
        "start_date": d_start.isoformat(),
        "end_date": d_end.isoformat(),
        "avoided_peak": bool(adjusted),
        "offsets": [start_offset, end_offset],
        "advice": advice,
        "basis": basis,
    }
