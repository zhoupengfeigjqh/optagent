# -*- coding: utf-8 -*-
"""剩余使用寿命 RUL 估计：三路退化模型 + 区间与置信度 + 运行小时/周期折算。

三路模型（确定性最小二乘拟合，不外推超过 RUL 上限天数）：
1) 线性外推：HI 随天数线性下降；
2) 指数退化：ln(HI) 随天数线性下降；
3) 磨损模型：退化严重度 (100-HI) 按二次多项式（模拟间隙磨损）增长。
"""
from __future__ import annotations

import statistics
from datetime import datetime, time, timedelta

import numpy as np

DAY_SECONDS = 86400.0


def _project_linear(t: np.ndarray, hi: np.ndarray, hi_fail: float, cap: int) -> float | None:
    if len(t) < 2:
        return None
    b, a = np.polyfit(t, hi, 1)
    if b >= -0.02:
        return None
    t_last = t[-1]
    cur = a + b * t_last
    if cur <= hi_fail:
        return 0.0
    for d in range(1, cap + 1):
        if a + b * (t_last + d) <= hi_fail:
            return float(d)
    return None


def _project_exp(t: np.ndarray, hi: np.ndarray, hi_fail: float, cap: int) -> float | None:
    mask = hi > 0
    if int(mask.sum()) < 2:
        return None
    b, a = np.polyfit(t[mask], np.log(hi[mask]), 1)
    if b >= -0.002:
        return None
    t_last = t[-1]
    cur = float(np.exp(a + b * t_last))
    if cur <= hi_fail:
        return 0.0
    for d in range(1, cap + 1):
        if float(np.exp(a + b * (t_last + d))) <= hi_fail:
            return float(d)
    return None


def _project_wear(t: np.ndarray, hi: np.ndarray, hi_fail: float, cap: int) -> float | None:
    if len(t) < 3:
        return None
    c2, c1, c0 = np.polyfit(t, 100.0 - hi, 2)
    thr = 100.0 - hi_fail
    t_last = t[-1]
    cur = c0 + c1 * t_last + c2 * t_last * t_last
    if cur >= thr:
        return 0.0
    for d in range(1, cap + 1):
        x = t_last + d
        if c0 + c1 * x + c2 * x * x >= thr:
            return float(d)
    return None


def _daily_usage(labels: list[dict], days: list, stat_days: int) -> tuple[float, float]:
    """按工况标签统计最近 N 天的日均运行小时与非待机循环数（水平运行段数）。"""
    hours_per_day: dict = {}
    cycles_per_day: dict = {}
    for lab in labels:
        start, end = lab["start"], lab["end"]
        action = lab["action"]
        cur = start
        while cur < end:
            day_start = datetime.combine(cur.date(), time.min)
            day_end = day_start + timedelta(days=1)
            seg_end = min(end, day_end)
            overlap_h = (seg_end - cur).total_seconds() / 3600.0
            d = cur.date()
            if action != "待机":
                hours_per_day[d] = hours_per_day.get(d, 0.0) + overlap_h
            if action == "水平运行" and overlap_h > 0:
                cycles_per_day[d] = cycles_per_day.get(d, 0.0) + 1.0
            cur = seg_end
    if not days:
        return 0.0, 0.0
    recent = days[-max(1, stat_days):]
    avg_hours = sum(hours_per_day.get(d, 0.0) for d in recent) / len(recent)
    avg_cycles = sum(cycles_per_day.get(d, 0.0) for d in recent) / len(recent)
    return round(avg_hours, 2), round(avg_cycles, 2)


def compute_rul(daily: list[dict], labels: list[dict], strategy: dict, hi_fail: float) -> dict:
    cap = max(1, int(round(strategy["RUL上限天数"])))
    days = [d["date_obj"] for d in daily]
    hi = np.array([d["hi"] for d in daily], dtype=float)
    t = np.arange(len(daily), dtype=float)
    t0 = days[0]
    t = np.array([(d - t0).days for d in days], dtype=float)

    avg_hours, avg_cycles = _daily_usage(labels, days, int(round(strategy["日均统计天数"])))

    if hi[-1] <= hi_fail:
        models = {"线性外推": 0.0, "指数退化": 0.0, "磨损模型": 0.0}
        low = high = point = 0.0
        capped = False
        confidence = "高"
        note = "当前健康指数已低于失效阈值，无需外推"
    else:
        estimates = {
            "线性外推": _project_linear(t, hi, hi_fail, cap),
            "指数退化": _project_exp(t, hi, hi_fail, cap),
            "磨损模型": _project_wear(t, hi, hi_fail, cap),
        }
        models = {k: (round(v, 1) if v is not None else None) for k, v in estimates.items()}
        valid = [v for v in estimates.values() if v is not None]
        if not valid:
            low = high = point = float(cap)
            capped = True
            confidence = "中"
            note = f"各退化模型均未在 {cap} 天内触及失效阈值，按上限计"
        else:
            capped = False
            low, high = min(valid), max(valid)
            point = float(statistics.median(valid))
            spread = high - low
            if len(valid) == 3 and spread <= max(2.0, 0.25 * max(point, 1.0)) and len(daily) >= 5:
                confidence = "高"
            elif len(valid) >= 2 and spread <= 0.5 * max(point, 1.0) and len(daily) >= 4:
                confidence = "中"
            else:
                confidence = "低"
            if len(daily) < 3:
                confidence = "低"
            parts = [f"{k}={models[k]:.1f}天" for k in estimates if estimates[k] is not None]
            missing = [k for k in estimates if estimates[k] is None]
            if missing:
                parts.append("未在回推上限内触及失效阈值：" + "、".join(missing))
            note = "；".join(parts)

    low_r = round(low, 1)
    high_r = round(high, 1)
    point_r = round(point, 1)
    return {
        "models": models,
        "rul_low_days": low_r,
        "rul_high_days": high_r,
        "rul_days": point_r,
        "capped": capped,
        "confidence": confidence,
        "note": note,
        "avg_daily_hours": avg_hours,
        "avg_daily_cycles": avg_cycles,
        "remaining_hours_low": round(low * avg_hours, 1),
        "remaining_hours_high": round(high * avg_hours, 1),
        "remaining_cycles_low": int(round(low * avg_cycles)),
        "remaining_cycles_high": int(round(high * avg_cycles)),
    }
