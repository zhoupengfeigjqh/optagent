# -*- coding: utf-8 -*-
"""工况对齐 + 多源偏差 + 模糊推理健康指数（HI）。

确定性规则模型：同输入同输出，不使用随机数，不依赖任何训练权重。
1) 按工况建立振动/温度/电流基线（默认取最早 N 天）；
2) 计算三源偏差（0 正常 ~ 1 达报警 ~ >1 超限）；
3) 模糊推理：三路偏差经权重缩放后模糊化 → 规则表 → 输出 HI ∈ [5, 95]。
"""
from __future__ import annotations

from datetime import date

from config import (
    BEARING_FAULTS,
    UNKNOWN_CONDITION,
)
from signal_features import bearing_frequencies, window_features

EPS = 1e-9
VIB_COMPONENT_WEIGHTS = {"rms": 0.35, "kurt": 0.25, "fault": 0.40}


def condition_at(labels: list[dict], ts) -> str:
    for lab in labels:
        if lab["start"] <= ts < lab["end"]:
            return lab["action"]
    return UNKNOWN_CONDITION


def _clip(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def _left_shoulder(x: float, a: float, b: float) -> float:
    if x <= a:
        return 1.0
    if x >= b:
        return 0.0
    return (b - x) / (b - a)


def _right_shoulder(x: float, a: float, b: float) -> float:
    if x <= a:
        return 0.0
    if x >= b:
        return 1.0
    return (x - a) / (b - a)


def _tri(x: float, a: float, b: float, c: float) -> float:
    if x <= a or x >= c:
        return 0.0
    if x <= b:
        return (x - a) / (b - a)
    return (c - x) / (c - b)


FUZZY_LEVELS = ("low", "mid", "high", "critical")
# 各模糊集合的退化严重度中心（0 健康 ~ 1 严重）
FUZZY_CENTERS = {"low": 0.0, "mid": 0.35, "high": 0.72, "critical": 0.95}
HI_MAX = 95.0
HI_MIN = 5.0
HI_SPAN = HI_MAX - HI_MIN


def _memberships(x: float) -> tuple[float, float, float, float]:
    """返回 (低, 中, 高, 极高) 四个模糊集合的隶属度。"""
    low = _left_shoulder(x, 0.20, 0.55)
    mid = _tri(x, 0.25, 0.50, 0.80)
    high = _right_shoulder(x, 0.65, 0.95)
    critical = _right_shoulder(x, 1.10, 1.35)
    return low, mid, high, critical


def fuzzy_hi(vib_dev: float, temp_dev: float, cur_dev: float, strategy: dict) -> float:
    """三输入模糊推理（4×4×4 规则，Takagi-Sugeno 型加权输出），输出健康指数。

    规则强度用乘积 t-norm；规则输出为三源加权退化严重度对应的 HI，
    经重心法（加权平均）去模糊化，随输入偏差连续变化而非离散跳变。
    """
    weights = [strategy["振动权重"], strategy["温度权重"], strategy["电流权重"]]
    total = sum(weights)
    if total <= 0:
        weights = [1.0, 1.0, 1.0]
        total = 3.0
    w = [x / total for x in weights]
    mem = [_memberships(max(0.0, v)) for v in (vib_dev, temp_dev, cur_dev)]
    num = 0.0
    den = 0.0
    for i, lv in enumerate(FUZZY_LEVELS):
        mv = mem[0][i]
        if mv <= 1e-9:
            continue
        for j, lt in enumerate(FUZZY_LEVELS):
            mt = mem[1][j]
            if mt <= 1e-9:
                continue
            for k, lc in enumerate(FUZZY_LEVELS):
                mc = mem[2][k]
                if mc <= 1e-9:
                    continue
                strength = mv * mt * mc
                if strength <= 1e-9:
                    continue
                severity = (
                    w[0] * FUZZY_CENTERS[lv]
                    + w[1] * FUZZY_CENTERS[lt]
                    + w[2] * FUZZY_CENTERS[lc]
                )
                num += strength * (HI_MAX - HI_SPAN * severity)
                den += strength
    if den <= 0:
        return HI_MAX
    return round(_clip(num / den, HI_MIN, HI_MAX), 1)


def _baseline_stats(feats: list[dict]) -> dict:
    def mean(key):
        return sum(f[key] for f in feats) / len(feats)

    return {
        "rms": max(mean("rms"), EPS),
        "kurt": max(mean("kurt"), EPS),
        "fault_amps": {
            name: max(sum(f["fault_amps"][name] for f in feats) / len(feats), EPS)
            for name in BEARING_FAULTS
        },
        "shaft1": max(mean("shaft1"), EPS),
        "shaft2": max(mean("shaft2"), EPS),
    }


def _ratio(num: float, den: float) -> float:
    return _clip(num / max(den, EPS), 0.0, 99.0)


def evaluate_device(device: dict, sensors: dict, windows: list[dict], telemetry_rows: list[dict],
                    labels: list[dict], strategy: dict, report: list[dict]) -> dict:
    did = device["device_id"]
    bearing = bearing_frequencies(
        device["rpm"], device["z"], device["ball_d"], device["pitch_d"], device["contact_deg"]
    )

    dev_windows = [w for w in windows if w["device_id"] == did]
    if not dev_windows:
        raise ValueError(f"设备 {did} 没有振动分析窗口")

    feat_windows = []
    for w in dev_windows:
        feat = window_features(w["channels"], w["fs"], bearing)
        if feat is None:
            report.append({"类型": "振动波形", "内容": f"{did}/{w['window_id']} 信号无效（全零或过短），已跳过"})
            continue
        feat_windows.append({
            "ts": w["ts"],
            "date": w["ts"].date(),
            "condition": condition_at(labels, w["ts"]),
            "sensor_id": w["sensor_id"],
            "fs": w["fs"],
            "feat": feat,
        })
    if not feat_windows:
        raise ValueError(f"设备 {did} 没有有效的振动特征窗口")

    days: list[date] = sorted({fw["date"] for fw in feat_windows})
    base_days = max(1, int(round(strategy["基线天数"])))
    baseline_dates = set(days[:base_days])

    unlabeled = sum(1 for fw in feat_windows if fw["condition"] == UNKNOWN_CONDITION)
    if unlabeled:
        report.append({"类型": "工况标签", "内容": f"{did} 有 {unlabeled} 个窗口未匹配工况标签，记为 {UNKNOWN_CONDITION}"})

    # ---- 振动基线（按工况，缺失回退全局基线）----
    baseline_win = [fw for fw in feat_windows if fw["date"] in baseline_dates]
    global_vib_base = _baseline_stats([fw["feat"] for fw in baseline_win])
    cond_vib_base = {}
    for cond in sorted({fw["condition"] for fw in feat_windows}):
        group = [fw["feat"] for fw in baseline_win if fw["condition"] == cond]
        if group:
            cond_vib_base[cond] = _baseline_stats(group)
        else:
            cond_vib_base[cond] = global_vib_base
            report.append({"类型": "基线", "内容": f"{did} 工况 {cond} 基线期无样本，已回退全局基线"})

    alarm_rms = max(strategy["振动RMS报警倍数"], 1.01)
    alarm_kurt = max(strategy["振动峭度报警倍数"], 1.01)
    alarm_fault = max(strategy["故障特征幅值报警倍数"], 1.01)

    win_records = []
    latest_sensor_ratios: dict[str, dict] = {}
    for fw in feat_windows:
        feat = fw["feat"]
        base = cond_vib_base[fw["condition"]]
        rms_ratio = _ratio(feat["rms"], base["rms"])
        kurt_ratio = _ratio(feat["kurt"], base["kurt"])
        fault_ratios = {name: _ratio(feat["fault_amps"][name], base["fault_amps"][name]) for name in BEARING_FAULTS}
        fault_ratio = max(fault_ratios.values())
        rms_dev = _clip((rms_ratio - 1.0) / (alarm_rms - 1.0), 0.0, 1.5)
        kurt_dev = _clip((kurt_ratio - 1.0) / (alarm_kurt - 1.0), 0.0, 1.5)
        fault_dev = _clip((fault_ratio - 1.0) / (alarm_fault - 1.0), 0.0, 1.5)
        vib_dev = min(1.5, VIB_COMPONENT_WEIGHTS["rms"] * rms_dev
                      + VIB_COMPONENT_WEIGHTS["kurt"] * kurt_dev
                      + VIB_COMPONENT_WEIGHTS["fault"] * fault_dev)
        if device["vib_alarm"] and feat["rms"] > device["vib_alarm"]:
            vib_dev = max(vib_dev, 1.0)

        rec = {
            "date": fw["date"],
            "condition": fw["condition"],
            "sensor_id": fw["sensor_id"],
            "vib_dev": vib_dev,
            "rms": feat["rms"],
            "kurt": feat["kurt"],
            "fault_ratios": fault_ratios,
        }
        win_records.append(rec)

        prev = latest_sensor_ratios.get(fw["sensor_id"])
        if prev is None or fw["ts"] >= prev["ts"]:
            latest_sensor_ratios[fw["sensor_id"]] = {
                "ts": fw["ts"],
                "fault_ratios": dict(fault_ratios),
                "shaft1_ratio": _ratio(feat["shaft1"], base["shaft1"]),
                "shaft2_ratio": _ratio(feat["shaft2"], base["shaft2"]),
            }

    # ---- 温度/电流基线（按工况）与逐日偏差 ----
    metric_limits = {
        "电流": device["rated_current"],
        "轴承温度": device["bearing_temp_limit"],
        "绕组温度": device["winding_temp_limit"],
    }
    rows_by_metric: dict[str, list[dict]] = {m: [] for m in metric_limits}
    for row in telemetry_rows:
        metric = row["metric"]
        if metric not in rows_by_metric:
            continue
        cond = condition_at(labels, row["time"])
        rows_by_metric[metric].append({**row, "condition": cond})

    tele_dev_by_date: dict[str, dict[date, float]] = {m: {} for m in metric_limits}
    tele_dev_by_cond: dict[tuple[str, str], list[float]] = {}
    for metric, rows in rows_by_metric.items():
        if not rows:
            report.append({"类型": "温度电流", "内容": f"{did} 缺少 {metric} 数据，该源偏差按 0 处理"})
            continue
        base_rows = [r for r in rows if r["time"].date() in baseline_dates]
        if not base_rows:
            base_rows = rows[: max(1, len(rows) // 4)]
        base_by_cond: dict[str, float] = {}
        for cond in {r["condition"] for r in base_rows}:
            group = [r["value"] for r in base_rows if r["condition"] == cond]
            base_by_cond[cond] = sum(group) / len(group)
        global_base = sum(r["value"] for r in base_rows) / len(base_rows)
        limit = metric_limits[metric]
        date_bucket: dict[date, list[float]] = {}
        for r in rows:
            base = base_by_cond.get(r["condition"], global_base)
            denom = limit - base
            if denom <= 0:
                denom = max(0.05 * abs(limit), 1.0)
            dev = _clip((r["value"] - base) / denom, 0.0, 1.5)
            d = r["time"].date()
            date_bucket.setdefault(d, []).append(dev)
            tele_dev_by_cond.setdefault((r["condition"], metric), []).append(dev)
        for d, vals in date_bucket.items():
            tele_dev_by_date[metric][d] = sum(vals) / len(vals)

    def _dev_on(metric: str, d: date) -> float:
        bucket = tele_dev_by_date.get(metric, {})
        if not bucket:
            return 0.0
        if d in bucket:
            return bucket[d]
        prior = [k for k in bucket if k <= d]
        if prior:
            return bucket[max(prior)]
        following = [k for k in bucket if k >= d]
        return bucket[min(following)] if following else 0.0

    # ---- 逐日聚合与 HI ----
    daily = []
    for d in days:
        recs = [r for r in win_records if r["date"] == d]
        vib_dev = sum(r["vib_dev"] for r in recs) / len(recs)
        temp_dev = _dev_on("轴承温度", d)
        winding_dev = _dev_on("绕组温度", d)
        temp_dev_eff = max(temp_dev, winding_dev)
        cur_dev = _dev_on("电流", d)
        hi = fuzzy_hi(vib_dev, temp_dev_eff, cur_dev, strategy)
        daily.append({
            "date": d.isoformat(),
            "date_obj": d,
            "window_count": len(recs),
            "rms": round(sum(r["rms"] for r in recs) / len(recs), 4),
            "kurt": round(sum(r["kurt"] for r in recs) / len(recs), 3),
            "vib_dev": round(vib_dev, 3),
            "temp_dev": round(temp_dev_eff, 3),
            "current_dev": round(cur_dev, 3),
            "hi": hi,
        })

    # ---- 工况偏差统计 ----
    condition_stats = []
    for cond in sorted({r["condition"] for r in win_records} | {c for (c, _m) in tele_dev_by_cond}):
        recs = [r for r in win_records if r["condition"] == cond]
        if not recs and not any(c == cond for (c, _m) in tele_dev_by_cond):
            continue
        tvals = tele_dev_by_cond.get((cond, "轴承温度"), []) + tele_dev_by_cond.get((cond, "绕组温度"), [])
        cvals = tele_dev_by_cond.get((cond, "电流"), [])
        condition_stats.append({
            "condition": cond,
            "days": len({r["date"] for r in recs}) if recs else 0,
            "windows": len(recs),
            "vib_dev": round(sum(r["vib_dev"] for r in recs) / len(recs), 3) if recs else 0.0,
            "temp_dev": round(sum(tvals) / len(tvals), 3) if tvals else 0.0,
            "current_dev": round(sum(cvals) / len(cvals), 3) if cvals else 0.0,
            "latest_hi": daily[-1]["hi"],
        })

    return {
        "device_id": did,
        "name": device["name"],
        "days": days,
        "daily": daily,
        "latest": daily[-1],
        "condition_stats": condition_stats,
        "sensor_ratios": latest_sensor_ratios,
        "baseline_days": [d.isoformat() for d in sorted(baseline_dates)],
        "sensor_locations": {
            sid: sensors[sid]["location"] for sid in latest_sensor_ratios if sid in sensors
        },
    }
