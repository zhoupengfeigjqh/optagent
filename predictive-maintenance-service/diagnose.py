# -*- coding: utf-8 -*-
"""故障类型与位置诊断（辅助输出）。

依据：轴承特征频率（BPFO/BPFI/BSF/FTF）包络幅值相对基线倍数、
温度/电流偏差、轴频 2x 幅值。输出候选故障（按证据强度排序）与主故障。
"""
from __future__ import annotations

from config import BEARING_FAULTS
from signal_features import bearing_frequencies

NO_FAULT = "无明显故障特征"


def _confidence(score: float) -> str:
    if score >= 2.0:
        return "高"
    if score >= 1.0:
        return "中"
    return "低"


def diagnose_device(device: dict, device_eval: dict, strategy: dict) -> dict:
    thr = max(strategy["故障诊断报警倍数"], 1.01)
    latest = device_eval["latest"]
    sensor_ratios = device_eval["sensor_ratios"]
    locations = device_eval["sensor_locations"]
    bearing = bearing_frequencies(
        device["rpm"], device["z"], device["ball_d"], device["pitch_d"], device["contact_deg"]
    )

    bearing_best = {}
    for name in BEARING_FAULTS:
        best = None
        for sid, data in sensor_ratios.items():
            ratio = data["fault_ratios"].get(name, 0.0)
            if best is None or ratio > best["ratio"]:
                best = {"ratio": ratio, "sensor_id": sid, "location": locations.get(sid, "未标注测点")}
        bearing_best[name] = best or {"ratio": 0.0, "sensor_id": "", "location": "未标注测点"}

    candidates = []

    for name, fault_type in BEARING_FAULTS.items():
        best = bearing_best[name]
        ratio = best["ratio"]
        if ratio >= thr:
            score = ratio / thr
            candidates.append({
                "type": fault_type,
                "location": best["location"],
                "score": round(score, 2),
                "confidence": _confidence(score),
                "evidence": f"{name}（{bearing[name]:.1f}Hz）包络幅值为基线的 {ratio:.2f} 倍（报警倍数 {thr:g}）",
                "sensor_id": best["sensor_id"],
                "ratio_name": name,
                "ratio": round(ratio, 2),
            })

    # 润滑失效：温度偏差显著（轴承/绕组温度升高）
    temp_dev = latest["temp_dev"]
    if temp_dev >= 0.5:
        score = temp_dev / 0.5
        candidates.append({
            "type": "润滑失效",
            "location": "轴承座/润滑系统",
            "score": round(score, 2),
            "confidence": _confidence(score),
            "evidence": f"温度偏差 {temp_dev:.2f}（0.5 即达关注线），润滑失效或散热异常特征",
            "sensor_id": "",
            "ratio_name": "",
            "ratio": 0.0,
        })

    # 电机过载：电流偏差显著
    cur_dev = latest["current_dev"]
    if cur_dev >= 0.5:
        score = cur_dev / 0.5
        candidates.append({
            "type": "电机过载",
            "location": "电机绕组/驱动回路",
            "score": round(score, 2),
            "confidence": _confidence(score),
            "evidence": f"电流偏差 {cur_dev:.2f}（0.5 即达关注线），机械阻力增大或过载特征",
            "sensor_id": "",
            "ratio_name": "",
            "ratio": 0.0,
        })

    # 不对中：轴频 2x 幅值为基线的显著倍数
    shaft_best = None
    for sid, data in sensor_ratios.items():
        r2 = data.get("shaft2_ratio", 0.0)
        if shaft_best is None or r2 > shaft_best["ratio"]:
            shaft_best = {"ratio": r2, "sensor_id": sid, "location": locations.get(sid, "未标注测点")}
    if shaft_best and shaft_best["ratio"] >= 1.8:
        score = shaft_best["ratio"] / 1.8
        candidates.append({
            "type": "不对中",
            "location": shaft_best["location"],
            "score": round(score, 2),
            "confidence": _confidence(score),
            "evidence": f"轴频 2x（{2.0 * bearing['shaft']:.1f}Hz）幅值为基线的 {shaft_best['ratio']:.2f} 倍",
            "sensor_id": shaft_best["sensor_id"],
            "ratio_name": "2X",
            "ratio": round(shaft_best["ratio"], 2),
        })

    candidates.sort(key=lambda c: (-c["score"], c["type"]))
    if candidates:
        primary = candidates[0]
    else:
        primary = {
            "type": NO_FAULT,
            "location": "—",
            "score": 0.0,
            "confidence": "中",
            "evidence": "振动特征频率、温度、电流偏差均未超过报警阈值",
            "sensor_id": "",
            "ratio_name": "",
            "ratio": 0.0,
        }
    return {
        "primary": primary,
        "candidates": candidates[:3] if candidates else [primary],
        "bearing_ratios": {k: round(v["ratio"], 2) for k, v in bearing_best.items()},
        "bearing_best": bearing_best,
    }
