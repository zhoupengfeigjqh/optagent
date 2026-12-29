# -*- coding: utf-8 -*-
"""04版方案的枚举、默认参数与策略解析。

本文件只放常量与纯配置逻辑；输入读取在 data.py，业务流程在 engine.py。
"""

from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP

LIB_STACKER = "堆垛机立库"
LIB_TOTE = "料箱立库"
LIBRARY_ORDER = [LIB_STACKER, LIB_TOTE]
CARRIER_BY_LIBRARY = {LIB_STACKER: "托盘", LIB_TOTE: "料箱"}
PROCESS_BY_LIBRARY = {LIB_STACKER: "托盘", LIB_TOTE: "ESD"}

SCENARIOS = {
    "PLT-S3": {
        "name": "原料下架至分拣工位",
        "library": LIB_STACKER,
        "gates": [
            ("PLT_S3_ELIGIBLE", "原料在库可分配"),
            ("PLT_S3_PLAN", "分拣齐套计划已下达"),
            ("PLT_S3_LOCK", "原料库存已锁定"),
            ("PLT_S3_STATION", "分拣工位空闲且接驳就绪"),
        ],
    },
    "PLT-S5": {
        "name": "齐套再入库暂存",
        "library": LIB_STACKER,
        "gates": [
            ("PLT_S5_REBIND", "新托盘已在WMS换绑"),
            ("PLT_S5_DOUBLE_CHECK", "数量/包装双识别无异常且切片存档"),
            ("PLT_S5_NEW_PALLET", "新川字托盘及齐套标记就绪"),
            ("PLT_S5_RESERVE", "对应产线订单预留就绪"),
        ],
    },
    "PLT-S6": {
        "name": "T+3订单出库与配送",
        "library": LIB_STACKER,
        "gates": [
            ("PLT_S6_LOCKED", "齐套在库锁定"),
            ("PLT_S6_ORDER_DRIVE", "产线订单正式驱动"),
            ("PLT_S6_T3_WINDOW", "到达T+3第三天高效出库窗口"),
            ("PLT_S6_TRANSPORT", "AGV/人工叉车就绪"),
        ],
    },
    "TOTE-S3": {
        "name": "计划下架至配盘工位",
        "library": LIB_TOTE,
        "gates": [
            ("TOTE_S3_ELIGIBLE", "在库可分配"),
            ("TOTE_S3_PLAN", "生产计划已下达"),
            ("TOTE_S3_LOCK", "批次/料号锁定且FIFO可分配"),
            ("TOTE_S3_STATION", "防静电分拣工位空闲且接驳就绪"),
            ("TOTE_S3_SCAN", "料箱与配盘任务扫码一致"),
        ],
    },
    "TOTE-S5A": {
        "name": "配盘再入库暂存",
        "library": LIB_TOTE,
        "gates": [
            ("TOTE_S5A_KITTING", "Kitting齐套校验通过"),
            ("TOTE_S5A_A_CONDITION", "提前配盘且线边无缓存"),
        ],
    },
    "TOTE-S5B": {
        "name": "不入库直发通道",
        "library": LIB_TOTE,
        "gates": [
            ("TOTE_S5B_KITTING", "Kitting齐套校验通过"),
            ("TOTE_S5B_IMMEDIATE", "订单即刻需料"),
            ("TOTE_S5B_TRANSPORT", "搬运运力就绪"),
        ],
    },
}
SCENARIO_ORDER = list(SCENARIOS)


def required_gates(scenario: str) -> list[tuple[str, str]]:
    return list(SCENARIOS[scenario]["gates"])


ORDER_TYPES = {"容器出库": "CONTAINER_OUT", "拣货出库": "PICK_OUT", "盘点出库": "COUNT_OUT"}
SLOTS = {"上午": "AM", "下午": "PM", "夜班": "NIGHT"}
SLOT_ORDER = ["上午", "下午", "夜班"]
URGENCY_SCORE = {"高": 1.0, "中": 0.5, "低": 0.0}

ORDER_STATUS = {"已审批", "待审批", "已关闭"}
TASK_STATUS = {"待执行", "执行中", "完成", "取消"}
TASK_TYPES = {"托盘下架", "托盘回库", "料箱下架", "料箱回库", "Kitting直发", "异常搬运"}
LOCATION_TYPES = {"托盘货位", "ESD料箱箱位", "分拣/接驳位", "缓存位"}
AVAILABILITY = {"可用", "占用", "维护"}
DEVICE_TYPES = {"堆垛机", "箱式设备", "分拣/接驳工位", "输送线", "AGV", "人工叉车", "人工推车"}
EVENT_ACTIONS = {"告警", "恢复"}
EVENT_OBJECT_TYPES = {"分拣/接驳工位", "输送线", "堆垛机/巷道", "箱式设备"}
EVENT_SOURCES = {"检测", "预判"}
SEVERITY_LEVELS = {"高", "中", "低"}
SEVERITY_CODE = {"高": "HIGH", "中": "MEDIUM", "低": "LOW"}
GATE_RESULTS = {"通过": "PASS", "等待": "WAIT_GATE", "阻断": "BLOCKED"}

GATE_PASS = "GATE_PASS"
WAIT_GATE = "WAIT_GATE"
BLOCKED = "BLOCKED"
WINDOW_MISSED = "WINDOW_MISSED"
RELEASABLE = "RELEASABLE"
HELD = "HELD"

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
    "scenario_preference": {scenario: 1.0 for scenario in SCENARIO_ORDER},
}


def round2(value) -> float:
    return float(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def round4(value) -> float:
    return float(Decimal(str(value)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP))


def as_str(value) -> str:
    return "" if value is None else str(value).strip()


def split_list(value) -> list[str]:
    if value is None:
        return []
    text = as_str(value).replace("，", ",").replace("；", ";").replace(";", ",")
    return [x.strip() for x in text.split(",") if x.strip()]


def resolve_strategy(block: dict) -> dict:
    """把策略配置 sheet 覆盖到默认值，返回唯一生效策略。"""
    code = as_str(block.get("code"))
    preset = STRATEGY_PRESETS.get(code)
    if preset is None:
        raise ValueError(f"未识别的策略编码：{code}")

    params = block.get("params") or {}
    weights = dict(preset["weights"])
    for key in weights:
        if f"weights.{key}" in params:
            weights[key] = float(params[f"weights.{key}"])
    if abs(sum(weights.values()) - 1.0) > 1e-9:
        raise ValueError(f"策略 {code} 的权重之和应为 1，实际为 {sum(weights.values())}")

    special = {}
    if "target_order_ids" in params:
        special["target_order_ids"] = split_list(params["target_order_ids"])
    elif code == "TARGET_ORDER_FIRST":
        special["target_order_ids"] = []
    if "target_aisle" in params:
        special["target_aisle"] = as_str(params["target_aisle"])
    elif code == "TARGET_AISLE_FIRST":
        special["target_aisle"] = ""

    runtime = {key: (dict(value) if isinstance(value, dict) else value) for key, value in DEFAULT_RUNTIME.items()}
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
    for scenario in runtime["scenario_preference"]:
        key = f"scenario_preference.{scenario}"
        if key in params:
            runtime["scenario_preference"][scenario] = float(params[key])

    return {
        "code": code,
        "name": as_str(block.get("name")) or preset["name"],
        "version": as_str(block.get("version")) or "V1.0",
        "weights": weights,
        "special": special,
        "runtime": runtime,
    }
