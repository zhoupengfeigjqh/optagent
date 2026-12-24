# -*- coding: utf-8 -*-
"""读取输入工作簿（多 sheet）并做结构与引用校验。

必需 sheet：设备台账 / 传感器清单 / 振动波形 / 温度电流 / 工况标签
可选 sheet：生产排班 / 策略配置
"""
from __future__ import annotations

from datetime import date, datetime

import numpy as np
from openpyxl import load_workbook

from config import (
    DEFAULT_STRATEGY,
    METRICS,
    UNKNOWN_CONDITION,
    as_float,
    as_str,
    normalize_action,
    parse_strategy,
)

SHEET_DEVICES = "设备台账"
SHEET_SENSORS = "传感器清单"
SHEET_VIB = "振动波形"
SHEET_TELEMETRY = "温度电流"
SHEET_LABELS = "工况标签"
SHEET_SCHEDULE = "生产排班"
SHEET_STRATEGY = "策略配置"
REQUIRED_SHEETS = [SHEET_DEVICES, SHEET_SENSORS, SHEET_VIB, SHEET_TELEMETRY, SHEET_LABELS]

# 分析窗口最少采样点数（保证 FFT 分辨率）
MIN_WINDOW_SAMPLES = 256

COLUMN_ALIASES = {
    "设备编号": ["设备编号", "设备ID", "device_id", "设备"],
    "设备名称": ["设备名称", "device_name", "名称"],
    "额定转速_rpm": ["额定转速_rpm", "额定转速", "rpm"],
    "轴承滚珠数": ["轴承滚珠数", "滚珠数", "Z"],
    "轴承节径_mm": ["轴承节径_mm", "节径", "D"],
    "滚珠直径_mm": ["滚珠直径_mm", "滚珠直径", "d"],
    "接触角_deg": ["接触角_deg", "接触角"],
    "额定电流_A": ["额定电流_A", "额定电流"],
    "轴承温度上限_C": ["轴承温度上限_C", "轴承温度上限"],
    "绕组温度上限_C": ["绕组温度上限_C", "绕组温度上限"],
    "振动报警阈值_mm_s": ["振动报警阈值_mm_s", "振动报警阈值"],
    "失效阈值HI": ["失效阈值HI", "失效阈值"],
    "传感器编号": ["传感器编号", "传感器ID", "sensor_id"],
    "类型": ["类型", "传感器类型", "type"],
    "测点位置": ["测点位置", "位置", "location"],
    "采样率Hz": ["采样率Hz", "采样率", "fs"],
    "窗口编号": ["窗口编号", "窗口ID", "window_id"],
    "起始时间": ["起始时间", "开始时间", "start_time"],
    "采样序号": ["采样序号", "序号", "sample_index"],
    "时间": ["时间", "timestamp", "采集时间"],
    "指标": ["指标", "指标类型", "metric"],
    "数值": ["数值", "值", "value"],
    "开始时间": ["开始时间", "起始时间", "start"],
    "结束时间": ["结束时间", "end"],
    "动作": ["动作", "工况", "action"],
    "负载档位": ["负载档位", "负载"],
    "日期": ["日期", "date"],
    "是否高峰": ["是否高峰", "高峰"],
    "参数名": ["参数名", "参数", "名称"],
    "参数值": ["参数值", "值"],
}


def _pick(row: dict, key: str):
    for name in COLUMN_ALIASES.get(key, [key]):
        if name in row:
            return row[name]
    return None


def _rows(ws) -> list[dict]:
    it = ws.iter_rows(values_only=True)
    try:
        header_row = next(it)
    except StopIteration:
        return []
    headers = [as_str(h) for h in header_row]
    out = []
    for r in it:
        if all(v is None or str(v).strip() == "" for v in r):
            continue
        out.append({headers[i]: r[i] if i < len(r) else None for i in range(len(headers))})
    return out


def parse_dt(v) -> datetime | None:
    if v is None:
        return None
    if isinstance(v, datetime):
        return v.replace(tzinfo=None)
    if isinstance(v, date):
        return datetime(v.year, v.month, v.day)
    s = as_str(v)
    if not s:
        return None
    s = s.replace("/", "-")
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            pass
    try:
        return datetime.fromisoformat(s).replace(tzinfo=None)
    except ValueError:
        return None


def _issue(report: list, kind: str, content: str) -> None:
    report.append({"类型": kind, "内容": content})


def _norm_sensor_type(v: str) -> str:
    s = as_str(v).lower()
    if "振动" in s or s in ("vib", "vibration", "acc"):
        return "振动"
    if "电流" in s or s in ("current", "cur"):
        return "电流"
    if "温度" in s or s in ("temp", "temperature"):
        return "温度"
    return ""


def _norm_metric(raw: str, sensor: dict) -> str:
    s = as_str(raw)
    if "绕组" in s:
        return "绕组温度"
    if "电流" in s:
        return "电流"
    if "温度" in s:
        return "轴承温度"
    if s in METRICS:
        return s
    st = sensor.get("type", "")
    if st == "电流":
        return "电流"
    if st == "温度":
        loc = sensor.get("location", "")
        return "绕组温度" if "绕组" in loc else "轴承温度"
    return s


def load_input(workbook_path: str) -> dict:
    wb = load_workbook(workbook_path, data_only=True, read_only=True)
    try:
        return _load_from_workbook(wb)
    finally:
        # read_only 模式持有文件句柄；不关闭会导致临时文件无法删除（Windows 下直接报错）
        wb.close()


def _load_from_workbook(wb) -> dict:
    missing = [s for s in REQUIRED_SHEETS if s not in wb.sheetnames]
    if missing:
        raise ValueError(f"输入工作簿缺少 sheet：{missing}")

    report: list[dict] = []

    # 1) 策略配置（先解析，设备默认值可能依赖策略覆盖）
    strategy_rows = _rows(wb[SHEET_STRATEGY]) if SHEET_STRATEGY in wb.sheetnames else []
    strategy, strategy_report = parse_strategy(strategy_rows)
    report.extend(strategy_report)

    # 2) 设备台账
    devices: dict[str, dict] = {}
    for r in _rows(wb[SHEET_DEVICES]):
        did = as_str(_pick(r, "设备编号"))
        if not did:
            _issue(report, "设备台账", "存在设备编号为空的行，已跳过")
            continue
        dev = {
            "device_id": did,
            "name": as_str(_pick(r, "设备名称")) or did,
            "rpm": as_float(_pick(r, "额定转速_rpm"), strategy["额定转速_rpm"]),
            "z": as_float(_pick(r, "轴承滚珠数"), strategy["轴承滚珠数"]),
            "pitch_d": as_float(_pick(r, "轴承节径_mm"), strategy["轴承节径_mm"]),
            "ball_d": as_float(_pick(r, "滚珠直径_mm"), strategy["滚珠直径_mm"]),
            "contact_deg": as_float(_pick(r, "接触角_deg"), strategy["接触角_deg"]),
            "rated_current": as_float(_pick(r, "额定电流_A"), strategy["额定电流_A"]),
            "bearing_temp_limit": as_float(_pick(r, "轴承温度上限_C"), strategy["轴承温度上限_C"]),
            "winding_temp_limit": as_float(_pick(r, "绕组温度上限_C"), strategy["绕组温度上限_C"]),
            "vib_alarm": as_float(_pick(r, "振动报警阈值_mm_s"), strategy["振动报警阈值_mm_s"]),
            "hi_fail": as_float(_pick(r, "失效阈值HI"), strategy["失效阈值HI"]),
        }
        if did in devices:
            _issue(report, "设备台账", f"设备 {did} 重复出现，后行覆盖前行")
        # 设备台账限值优先于全局策略
        devices[did] = dev
    if not devices:
        raise ValueError("设备台账为空，至少需要 1 台设备")

    # 3) 传感器清单
    sensors: dict[str, dict] = {}
    for r in _rows(wb[SHEET_SENSORS]):
        sid = as_str(_pick(r, "传感器编号"))
        did = as_str(_pick(r, "设备编号"))
        if not sid:
            _issue(report, "传感器清单", "存在传感器编号为空的行，已跳过")
            continue
        if did not in devices:
            raise ValueError(f"传感器清单中的传感器 {sid} 引用了不存在的设备 {did}")
        st = _norm_sensor_type(_pick(r, "类型"))
        if not st:
            raise ValueError(f"传感器 {sid} 的类型无法识别（应为 振动/温度/电流）")
        sensors[sid] = {
            "sensor_id": sid,
            "device_id": did,
            "type": st,
            "location": as_str(_pick(r, "测点位置")) or "未标注测点",
            "fs": as_float(_pick(r, "采样率Hz"), None),
            "unit": as_str(r.get("单位")),
        }

    # 4) 振动波形：按 (设备, 传感器, 窗口) 聚合，再按采样序号排序
    vib_rows = _rows(wb[SHEET_VIB])
    raw_windows: dict[tuple[str, str, str], dict] = {}
    for r in vib_rows:
        did = as_str(_pick(r, "设备编号"))
        sid = as_str(_pick(r, "传感器编号"))
        wid = as_str(_pick(r, "窗口编号"))
        if did not in devices:
            raise ValueError(f"振动波形引用了不存在的设备 {did}")
        if sid not in sensors:
            raise ValueError(f"振动波形引用了不存在的传感器 {sid}")
        if sensors[sid]["type"] != "振动":
            raise ValueError(f"振动波形引用了非振动传感器 {sid}")
        if not wid:
            raise ValueError("振动波形存在窗口编号为空的行")
        key = (did, sid, wid)
        entry = raw_windows.get(key)
        if entry is None:
            ts = parse_dt(_pick(r, "起始时间"))
            if ts is None:
                raise ValueError(f"振动窗口 {did}/{sid}/{wid} 起始时间无法解析")
            fs = as_float(_pick(r, "采样率Hz"), None) or sensors[sid]["fs"]
            if not fs or fs <= 0:
                raise ValueError(f"振动窗口 {did}/{sid}/{wid} 缺少有效的采样率Hz")
            entry = {"ts": ts, "fs": fs, "samples": []}
            raw_windows[key] = entry
        idx_raw = _pick(r, "采样序号")
        try:
            idx = int(float(as_str(idx_raw)))
        except (TypeError, ValueError):
            raise ValueError(f"振动窗口 {did}/{sid}/{wid} 采样序号非法：{idx_raw!r}")
        x = as_float(r.get("X"), 0.0)
        y = as_float(r.get("Y"), 0.0)
        z = as_float(r.get("Z"), 0.0)
        entry["samples"].append((idx, x or 0.0, y or 0.0, z or 0.0))

    windows: list[dict] = []
    for (did, sid, wid), entry in raw_windows.items():
        samples = sorted(entry["samples"], key=lambda t: t[0])
        if len(samples) < MIN_WINDOW_SAMPLES:
            _issue(report, "振动波形", f"{did}/{sid}/{wid} 采样点数 {len(samples)} 不足 {MIN_WINDOW_SAMPLES}，已跳过")
            continue
        # 采样序号需连续，否则仅按顺序使用
        if samples[-1][0] - samples[0][0] + 1 != len(samples):
            _issue(report, "振动波形", f"{did}/{sid}/{wid} 采样序号不连续，已按顺序拼接")
        arr = np.array([[s[1], s[2], s[3]] for s in samples], dtype=float)
        windows.append({
            "device_id": did,
            "sensor_id": sid,
            "window_id": wid,
            "ts": entry["ts"],
            "fs": entry["fs"],
            "channels": {"X": arr[:, 0], "Y": arr[:, 1], "Z": arr[:, 2]},
        })
    if not windows:
        raise ValueError("输入工作簿无有效的振动分析窗口（请检查振动波形 sheet）")

    # 5) 温度电流
    telemetry: dict[str, list[dict]] = {did: [] for did in devices}
    for r in _rows(wb[SHEET_TELEMETRY]):
        did = as_str(_pick(r, "设备编号"))
        sid = as_str(_pick(r, "传感器编号"))
        if did not in devices:
            raise ValueError(f"温度电流引用了不存在的设备 {did}")
        if sid not in sensors:
            raise ValueError(f"温度电流引用了不存在的传感器 {sid}")
        ts = parse_dt(_pick(r, "时间"))
        if ts is None:
            _issue(report, "温度电流", f"{did}/{sid} 存在时间无法解析的行，已跳过")
            continue
        metric = _norm_metric(as_str(_pick(r, "指标")), sensors[sid])
        if metric not in METRICS:
            _issue(report, "温度电流", f"{did}/{sid} 指标 {metric} 无法识别，已跳过")
            continue
        val = as_float(_pick(r, "数值"), None)
        if val is None:
            _issue(report, "温度电流", f"{did}/{sid} {metric} 数值非法，已跳过")
            continue
        telemetry[did].append({"time": ts, "sensor_id": sid, "metric": metric, "value": val})

    # 6) 工况标签
    labels: dict[str, list[dict]] = {did: [] for did in devices}
    for r in _rows(wb[SHEET_LABELS]):
        did = as_str(_pick(r, "设备编号"))
        if did not in devices:
            raise ValueError(f"工况标签引用了不存在的设备 {did}")
        start = parse_dt(_pick(r, "开始时间"))
        end = parse_dt(_pick(r, "结束时间"))
        if start is None or end is None or end <= start:
            _issue(report, "工况标签", f"{did} 存在非法时间区间，已跳过")
            continue
        action = normalize_action(_pick(r, "动作"))
        if action == UNKNOWN_CONDITION:
            _issue(report, "工况标签", f"{did} 存在空动作区间，已记为 {UNKNOWN_CONDITION}")
        labels[did].append({
            "start": start,
            "end": end,
            "action": action,
            "load": as_str(_pick(r, "负载档位")),
        })
    for did in labels:
        labels[did].sort(key=lambda x: x["start"])
        if not labels[did]:
            _issue(report, "工况标签", f"设备 {did} 无工况标签，相关窗口记为 {UNKNOWN_CONDITION}")

    # 7) 生产排班（可选）
    schedule: dict[date, bool] = {}
    if SHEET_SCHEDULE in wb.sheetnames:
        for r in _rows(wb[SHEET_SCHEDULE]):
            d = parse_dt(_pick(r, "日期"))
            if d is None:
                continue
            flag = as_str(_pick(r, "是否高峰")).lower()
            schedule[d.date()] = flag in ("是", "1", "true", "高峰", "y", "yes")

    return {
        "devices": devices,
        "sensors": sensors,
        "windows": windows,
        "telemetry": telemetry,
        "labels": labels,
        "schedule": schedule,
        "strategy": strategy,
        "report": report,
    }
