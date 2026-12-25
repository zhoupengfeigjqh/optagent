# -*- coding: utf-8 -*-
"""方案《智能波次预切分设计方案_02》中的默认值、枚举与策略配置。

本文件是唯一的事实源，负责把方案 3.2—3.4 中的默认阈值、权重和枚举固化下来。
策略配置.xlsx 可以覆盖这些值；未提供的参数一律回退到这里的默认值。
"""

from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP


TIMEZONE_OFFSET = "+08:00"


# ---- 枚举 -------------------------------------------------------------
ORDER_TYPES = {"容器出库": "CONTAINER_OUT", "拣货出库": "PICK_OUT", "盘点出库": "COUNT_OUT"}
TYPE_CODE_TO_NAME = {v: k for k, v in ORDER_TYPES.items()}

SLOTS = {
    # 时段: (结束小时, 结束分钟, 是否跨到次日)
    "上午": (12, 0, False),
    "下午": (18, 0, False),
    "夜班": (8, 0, True),
}
SLOT_ORDER = ["上午", "下午", "夜班"]
SLOT_CODE = {"上午": "AM", "下午": "PM", "夜班": "NIGHT"}

URGENCY_SCORE = {"高": 1.0, "中": 0.5, "低": 0.0}

VALID_ORDER_STATUS = {"已审批"}
VALID_TASK_STATUS = {"待执行"}

TASK_TYPES = {"容器搬运", "拣货", "盘点", "异常搬运"}
LOCATION_TYPES = {"存储位", "拣选位", "盘点位", "缓存位", "工位交接位"}
AVAILABILITY = {"可用", "占用", "维护"}
DEVICE_TYPES = {"工位", "Stocker", "AGV", "输送线"}
EVENT_ACTIONS = {"告警", "恢复"}
EVENT_OBJECT_TYPES = {"工位", "输送线", "巷道"}
EVENT_SOURCES = {"检测", "预判"}
SEVERITY_LEVELS = {"高", "中", "低"}
SEVERITY_CODE = {"高": "HIGH", "中": "MEDIUM", "低": "LOW"}


# ---- 五种可配置策略（方案 3.3.2） -------------------------------------
STRATEGY_PRESETS = {
    "GLOBAL_EFFICIENCY": {
        "name": "全局效率最大化",
        "weights": {"U": 0.25, "P": 0.20, "B": 0.20, "D": 0.25, "Y": 0.10},
        "special": {},
    },
    "EQUIPMENT_UTILIZATION": {
        "name": "设备利用率最高",
        "weights": {"U": 0.20, "P": 0.15, "B": 0.10, "D": 0.45, "Y": 0.10},
        "special": {},
    },
    "AISLE_BALANCE": {
        "name": "巷道均衡",
        "weights": {"U": 0.20, "P": 0.15, "B": 0.45, "D": 0.10, "Y": 0.10},
        "special": {},
    },
    "TARGET_ORDER_FIRST": {
        "name": "指定订单优先",
        "weights": {"U": 0.25, "P": 0.20, "B": 0.20, "D": 0.25, "Y": 0.10},
        "special": {"target_order_ids": []},
    },
    "TARGET_AISLE_FIRST": {
        "name": "指定巷道优先",
        "weights": {"U": 0.25, "P": 0.20, "B": 0.20, "D": 0.25, "Y": 0.10},
        "special": {"target_aisle": ""},
    },
}


# ---- 公共运行参数与阈值（方案 3.4.1） ---------------------------------
DEFAULT_RUNTIME = {
    "wave_max_orders": 20,
    "wave_max_details": 100,
    "release_window_min": 180,
    "max_reroutes_per_event": 1,
    "trigger_station_occupancy": 0.85,
    "trigger_aisle_occupancy": 0.85,
    "trigger_backlog_tasks": 10,
    "trigger_wait_sec": 180,
    "trigger_severity": "高",
    "recovery_factor": 0.8,
    "type_preference": {
        "容器出库": 1.0,
        "拣货出库": 0.8,
        "盘点出库": 0.5,
    },
}


def round2(value) -> float:
    """两位小数四舍五入（避免 Python 内置 round 的银行家舍入）。"""
    return float(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def round4(value) -> float:
    return float(Decimal(str(value)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))


def as_str(value) -> str:
    return "" if value is None else str(value).strip()


def _split_list(value: str) -> list[str]:
    if value is None:
        return []
    v = value.replace("，", ",").replace("；", ";").replace(";", ",")
    return [x.strip() for x in v.split(",") if x.strip()]


def resolve_strategy(strategy_block: dict) -> dict:
    """解析启用策略：把策略配置 sheet 中的参数覆盖合并到方案默认值。"""
    code = as_str(strategy_block.get("code"))
    name = as_str(strategy_block.get("name"))
    version = as_str(strategy_block.get("version")) or "V1.0"
    params = strategy_block.get("params") or {}

    preset = STRATEGY_PRESETS.get(code)
    if preset is None:
        raise ValueError(f"未识别的策略编码：{code}。支持：{list(STRATEGY_PRESETS)}")

    weights = dict(preset["weights"])
    for k in weights:
        key = f"weights.{k}"
        if key in params:
            weights[k] = float(params[key])
    total = sum(weights.values())
    if abs(total - 1.0) > 1e-9:
        raise ValueError(f"策略 {code} 的权重之和应为 1，实际为 {total}。")

    # 指定订单或指定巷道优先的参数
    special = {}
    if "target_order_ids" in params:
        special["target_order_ids"] = _split_list(params["target_order_ids"])
    elif code == "TARGET_ORDER_FIRST":
        special["target_order_ids"] = []
    if "target_aisle" in params:
        special["target_aisle"] = as_str(params["target_aisle"])
    elif code == "TARGET_AISLE_FIRST":
        special["target_aisle"] = ""

    runtime = dict(DEFAULT_RUNTIME)
    for key, cast in [
        ("wave_max_orders", int),
        ("wave_max_details", int),
        ("release_window_min", int),
        ("max_reroutes_per_event", int),
        ("trigger_station_occupancy", float),
        ("trigger_aisle_occupancy", float),
        ("trigger_backlog_tasks", int),
        ("trigger_wait_sec", int),
        ("trigger_severity", as_str),
        ("recovery_factor", float),
    ]:
        if key in params:
            runtime[key] = cast(params[key])

    type_preference = dict(DEFAULT_RUNTIME["type_preference"])
    for cn_name in type_preference:
        key = f"type_preference.{cn_name}"
        if key in params:
            type_preference[cn_name] = float(params[key])
    runtime["type_preference"] = type_preference

    return {
        "code": code,
        "name": name or preset["name"],
        "version": version,
        "weights": weights,
        "special": special,
        "runtime": runtime,
    }
