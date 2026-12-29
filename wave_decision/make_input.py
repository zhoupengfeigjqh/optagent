# -*- coding: utf-8 -*-
"""生成 04版全场景走查工作簿：六个业务输入 + 门禁证据。

数据刻意覆盖堆垛机立库/料箱立库、六类场景、多种门禁结论、窗口状态和拥堵事件。
"""

from __future__ import annotations

from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from config import (
    DEFAULT_RUNTIME,
    LIB_STACKER,
    LIB_TOTE,
    PROCESS_BY_LIBRARY,
    SCENARIO_ORDER,
    STRATEGY_PRESETS,
    required_gates,
)
from data import SHEET_HEADERS

DEFAULT_PATH = Path(__file__).parent / "data/input/智能波次决策_输入_全场景走查.xlsx"


def _t(hhmm: str) -> str:
    return f"2025-01-01T{hhmm}:00+08:00"


def _day2(hhmm: str) -> str:
    return f"2025-01-02T{hhmm}:00+08:00"


ORDERS = [
    # ---- 堆垛机立库：PLT-S6 T+3 出库 ----
    {
        "id": "SO-PLT-S6-001", "priority": 1, "station": "WS-PLT-OUT-A01", "urgency": "高", "slot": "上午",
        "details": 36, "library": LIB_STACKER, "scenario": "PLT-S6", "start": _t("10:00"), "end": _t("18:00"),
        "tasks": [
            ("A", "PLT-0001", "A-01-01-01", "WS-PLT-OUT-A01-IN", 1, "托盘下架", _t("10:30")),
            ("B", "PLT-0002", "A-01-01-02", "WS-PLT-OUT-A01-IN", 2, "托盘下架", _t("10:30")),
        ],
    },
    {
        "id": "SO-PLT-S6-002", "priority": 2, "station": "WS-PLT-OUT-A01", "urgency": "中", "slot": "上午",
        "details": 28, "library": LIB_STACKER, "scenario": "PLT-S6", "start": _t("10:00"), "end": _t("18:00"),
        "tasks": [
            ("A", "PLT-0003", "A-01-02-01", "WS-PLT-OUT-A01-IN", 1, "托盘下架", _t("10:30")),
            ("B", "PLT-0004", "A-02-01-01", "WS-PLT-OUT-A01-IN", 2, "托盘下架", _t("10:35")),
        ],
    },
    {
        "id": "SO-PLT-S6-003", "priority": 3, "station": "WS-PLT-OUT-A01", "urgency": "中", "slot": "上午",
        "details": 24, "library": LIB_STACKER, "scenario": "PLT-S6", "start": _t("10:00"), "end": _t("18:00"),
        "tasks": [
            ("A", "PLT-0005", "A-01-02-02", "WS-PLT-OUT-A01-IN", 1, "托盘下架", _t("10:35")),
            ("B", "PLT-0006", "A-01-03-01", "WS-PLT-OUT-A01-IN", 2, "托盘下架", _t("10:40")),
        ],
    },
    {
        "id": "SO-PLT-S6-004", "priority": 1, "station": "WS-PLT-OUT-A01", "urgency": "高", "slot": "上午",
        "details": 12, "library": LIB_STACKER, "scenario": "PLT-S6", "start": _t("09:40"), "end": _t("10:10"),
        "snapshot": _t("09:30"),
        "tasks": [("A", "PLT-0007", "A-01-03-02", "WS-PLT-OUT-A01-IN", 1, "托盘下架", _t("10:00"))],
    },
    {
        "id": "SO-PLT-S6-005", "priority": 4, "station": "WS-PLT-OUT-B01", "urgency": "低", "slot": "上午",
        "details": 15, "library": LIB_STACKER, "scenario": "PLT-S6", "start": _t("10:00"), "end": _t("18:00"),
        "tasks": [("A", "PLT-0008", "B-01-01-01", "WS-PLT-OUT-B01-IN", 2, "托盘下架", _t("10:30"))],
    },
    {
        "id": "SO-PLT-S6-006", "priority": 1, "station": "WS-PLT-OUT-B01", "urgency": "高", "slot": "上午",
        "details": 18, "library": LIB_STACKER, "scenario": "PLT-S6", "start": _day2("08:00"), "end": _day2("12:00"),
        "overrides": {"PLT_S6_ORDER_DRIVE": {"decision": "等待", "reason": "产线订单尚未正式驱动", "source": "MES订单快照"}},
        "tasks": [("A", "PLT-0009", "B-01-02-01", "WS-PLT-OUT-B01-IN", 1, "托盘下架", _day2("08:30"))],
    },
    {
        "id": "SO-PLT-S6-007", "priority": 2, "station": "WS-PLT-OUT-A01", "urgency": "中", "slot": "上午",
        "details": 20, "library": LIB_STACKER, "scenario": "PLT-S6", "start": _t("10:00"), "end": _t("18:00"),
        "overrides": {"PLT_S6_LOCKED": {"decision": "阻断", "reason": "盘点差异冻结库存，禁止下发", "source": "WMS盘点差异告警"}},
        "tasks": [("A", "PLT-0010", "A-01-04-01", "WS-PLT-OUT-A01-IN", 1, "托盘下架", _t("10:30"))],
    },
    # ---- 堆垛机立库：PLT-S3 下架至分拣 ----
    {
        "id": "SO-PLT-S3-001", "priority": 1, "station": "WS-PLT-SORT-A01", "urgency": "高", "slot": "上午",
        "details": 20, "library": LIB_STACKER, "scenario": "PLT-S3", "start": _t("09:30"), "end": _t("12:00"),
        "tasks": [("A", "PLT-0011", "A-02-02-01", "WS-PLT-SORT-A01-IN", 1, "托盘下架", _t("10:30"))],
    },
    {
        "id": "SO-PLT-S3-002", "priority": 2, "station": "WS-PLT-SORT-A01", "urgency": "中", "slot": "上午",
        "details": 18, "library": LIB_STACKER, "scenario": "PLT-S3", "start": _t("09:30"), "end": _t("12:00"),
        "tasks": [("A", "PLT-0012", "A-02-02-02", "WS-PLT-SORT-A01-IN", 2, "托盘下架", _t("10:30"))],
    },
    # ---- 堆垛机立库：PLT-S5 齐套再入库 ----
    {
        "id": "SO-PLT-S5-001", "priority": 2, "station": "WS-PLT-IN-A01", "urgency": "中", "slot": "上午",
        "details": 22, "library": LIB_STACKER, "scenario": "PLT-S5", "start": _t("09:30"), "end": _t("17:00"),
        "tasks": [("A", "PLT-0013", "A-01-04-02", "WS-PLT-IN-A01-IN", 1, "托盘回库", _t("10:30"))],
    },
    {
        "id": "SO-PLT-S5-002", "priority": 3, "station": "WS-PLT-IN-A01", "urgency": "低", "slot": "上午",
        "details": 16, "library": LIB_STACKER, "scenario": "PLT-S5", "start": _t("09:30"), "end": _t("17:00"),
        "overrides": {"PLT_S5_REBIND": {"decision": "通过", "reason": "原换绑已核验但证据过期", "snapshot_time": _t("08:00"), "valid_until": _t("09:00")}},
        "tasks": [("A", "PLT-0014", "A-01-04-03", "WS-PLT-IN-A01-IN", 2, "托盘回库", _t("10:30"))],
    },
    # ---- 料箱立库：TOTE-S3 下架至配盘 ----
    {
        "id": "SO-TOTE-S3-001", "priority": 1, "station": "WS-TOTE-KIT-A01", "urgency": "高", "slot": "上午",
        "details": 20, "library": LIB_TOTE, "scenario": "TOTE-S3", "start": _t("10:00"), "end": _t("14:00"),
        "tasks": [("A", "TOTE-0001", "T-01-01-01", "WS-TOTE-KIT-A01-IN", 1, "料箱下架", _t("10:30"))],
    },
    {
        "id": "SO-TOTE-S3-002", "priority": 2, "station": "WS-TOTE-KIT-A01", "urgency": "中", "slot": "上午",
        "details": 18, "library": LIB_TOTE, "scenario": "TOTE-S3", "start": _t("10:00"), "end": _t("14:00"),
        "tasks": [("A", "TOTE-0002", "T-01-01-02", "WS-TOTE-KIT-A01-IN", 1, "料箱下架", _t("10:30"))],
    },
    {
        "id": "SO-TOTE-S3-003", "priority": 3, "station": "WS-TOTE-KIT-A01", "urgency": "中", "slot": "上午",
        "details": 16, "library": LIB_TOTE, "scenario": "TOTE-S3", "start": _t("10:00"), "end": _t("14:00"),
        "tasks": [("A", "TOTE-0003", "T-01-01-03", "WS-TOTE-KIT-A01-IN", 2, "料箱下架", _t("10:35"))],
    },
    {
        "id": "SO-TOTE-S3-004", "priority": 4, "station": "WS-TOTE-KIT-A01", "urgency": "低", "slot": "上午",
        "details": 14, "library": LIB_TOTE, "scenario": "TOTE-S3", "start": _t("10:00"), "end": _t("14:00"),
        "tasks": [("A", "TOTE-0004", "T-02-01-01", "WS-TOTE-KIT-A01-IN", 2, "料箱下架", _t("10:40"))],
    },
    {
        "id": "SO-TOTE-S3-005", "priority": 1, "station": "WS-TOTE-KIT-B01", "urgency": "高", "slot": "上午",
        "details": 21, "library": LIB_TOTE, "scenario": "TOTE-S3", "start": _t("10:00"), "end": _t("14:00"),
        "tasks": [("A", "TOTE-0005", "T-03-01-01", "WS-TOTE-KIT-B01-IN", 1, "料箱下架", _t("10:30"))],
    },
    {
        "id": "SO-TOTE-S3-006", "priority": 1, "station": "WS-TOTE-KIT-B01", "urgency": "高", "slot": "上午",
        "details": 17, "library": LIB_TOTE, "scenario": "TOTE-S3", "start": _t("10:00"), "end": _t("14:00"),
        "missing_gates": ["TOTE_S3_PLAN"],
        "tasks": [("A", "TOTE-0006", "T-03-02-01", "WS-TOTE-KIT-B01-IN", 1, "料箱下架", _t("10:30"))],
    },
    # ---- 料箱立库：TOTE-S5A 配盘再入库 ----
    {
        "id": "SO-TOTE-S5A-001", "priority": 2, "station": "WS-TOTE-STORE-A01", "urgency": "中", "slot": "上午",
        "details": 22, "library": LIB_TOTE, "scenario": "TOTE-S5A", "start": _t("10:00"), "end": _t("16:00"),
        "tasks": [("A", "TOTE-0007", "T-02-02-01", "WS-TOTE-STORE-A01-IN", 1, "料箱回库", _t("10:30"))],
    },
    {
        "id": "SO-TOTE-S5A-002", "priority": 1, "station": "WS-TOTE-STORE-A01", "urgency": "高", "slot": "上午",
        "details": 19, "library": LIB_TOTE, "scenario": "TOTE-S5A", "start": _t("10:00"), "end": _t("16:00"),
        "overrides": {"TOTE_S5A_KITTING": {"decision": "阻断", "reason": "Kitting数量/包装双检异常，切片存档", "source": "Kitting双检告警"}},
        "tasks": [("A", "TOTE-0008", "T-02-02-02", "WS-TOTE-STORE-A01-IN", 1, "料箱回库", _t("10:30"))],
    },
    # ---- 料箱立库：TOTE-S5B 不入库直发 ----
    {
        "id": "SO-TOTE-S5B-001", "priority": 1, "station": "WS-TOTE-SHIP-A01", "urgency": "高", "slot": "上午",
        "details": 25, "library": LIB_TOTE, "scenario": "TOTE-S5B", "start": _t("10:00"), "end": _t("15:00"),
        "tasks": [("A", "TOTE-0009", "T-03-03-01", "WS-TOTE-SHIP-A01-IN", 1, "Kitting直发", _t("10:30"))],
    },
    {
        "id": "SO-TOTE-S5B-002", "priority": 1, "station": "WS-TOTE-SHIP-A01", "urgency": "高", "slot": "上午",
        "details": 23, "library": LIB_TOTE, "scenario": "TOTE-S5B", "start": _t("10:00"), "end": _t("15:00"),
        "overrides": {"TOTE_S5B_TRANSPORT": {"decision": "等待", "reason": "AGV/推车搬运运力未就绪", "source": "现场运力状态"}},
        "tasks": [("A", "TOTE-0010", "T-03-03-02", "WS-TOTE-SHIP-A01-IN", 1, "Kitting直发", _t("10:30"))],
    },
]

TARGET_LOCATIONS = {
    "WS-PLT-OUT-A01-IN": ("A区", "A-01", "WS-PLT-OUT-A01"),
    "WS-PLT-OUT-B01-IN": ("B区", "B-01", "WS-PLT-OUT-B01"),
    "WS-PLT-SORT-A01-IN": ("A区", "A-02", "WS-PLT-SORT-A01"),
    "WS-PLT-IN-A01-IN": ("A区", "A-01", "WS-PLT-IN-A01"),
    "WS-TOTE-KIT-A01-IN": ("T区", "T-01", "WS-TOTE-KIT-A01"),
    "WS-TOTE-KIT-B01-IN": ("T区", "T-03", "WS-TOTE-KIT-B01"),
    "WS-TOTE-STORE-A01-IN": ("T区", "T-02", "WS-TOTE-STORE-A01"),
    "WS-TOTE-SHIP-A01-IN": ("T区", "T-03", "WS-TOTE-SHIP-A01"),
}

DEVICES = [
    ["WS-PLT-OUT-A01", "分拣/接驳工位", 0.80, "可用", 12, 6, _t("10:00"), "WS-PLT-OUT-A01", "WS-PLT-OUT-B01", LIB_STACKER, "托盘", "是"],
    ["WS-PLT-OUT-B01", "分拣/接驳工位", 0.30, "可用", 12, 2, _t("10:00"), "WS-PLT-OUT-B01", "WS-PLT-OUT-A01", LIB_STACKER, "托盘", "是"],
    ["WS-PLT-SORT-A01", "分拣/接驳工位", 0.45, "可用", 10, 2, _t("10:00"), "WS-PLT-SORT-A01", "", LIB_STACKER, "托盘", "是"],
    ["WS-PLT-IN-A01", "分拣/接驳工位", 0.40, "可用", 10, 2, _t("10:00"), "WS-PLT-IN-A01", "", LIB_STACKER, "托盘", "是"],
    ["STK-A01", "堆垛机", 0.55, "可用", None, 8, _t("10:00"), "WS-PLT-OUT-A01;WS-PLT-SORT-A01;WS-PLT-IN-A01", "", LIB_STACKER, "托盘", "是"],
    ["AGV-PLT-01", "AGV", 0.20, "可用", None, 3, _t("10:00"), "WS-PLT-OUT-A01;WS-PLT-SORT-A01", "", LIB_STACKER, "托盘", "是"],
    ["FLK-PLT-01", "人工叉车", 0.25, "可用", None, 2, _t("10:00"), "WS-PLT-IN-A01", "", LIB_STACKER, "托盘", "是"],
    ["CV-PLT-01", "输送线", 0.35, "可用", None, 5, _t("10:00"), "WS-PLT-OUT-A01", "", LIB_STACKER, "托盘", "是"],
    ["WS-TOTE-KIT-A01", "分拣/接驳工位", 0.75, "可用", 12, 4, _t("10:00"), "WS-TOTE-KIT-A01", "WS-TOTE-KIT-B01", LIB_TOTE, "ESD", "是"],
    ["WS-TOTE-KIT-B01", "分拣/接驳工位", 0.25, "可用", 12, 1, _t("10:00"), "WS-TOTE-KIT-B01", "WS-TOTE-KIT-A01", LIB_TOTE, "ESD", "是"],
    ["WS-TOTE-STORE-A01", "分拣/接驳工位", 0.35, "可用", 24, 2, _t("10:00"), "WS-TOTE-STORE-A01", "", LIB_TOTE, "ESD", "是"],
    ["WS-TOTE-SHIP-A01", "分拣/接驳工位", 0.40, "可用", 24, 2, _t("10:00"), "WS-TOTE-SHIP-A01", "", LIB_TOTE, "ESD", "是"],
    ["BOX-EQP-01", "箱式设备", 0.50, "可用", None, 3, _t("10:00"), "WS-TOTE-KIT-A01", "", LIB_TOTE, "ESD", "是"],
    ["AGV-TOTE-01", "AGV", 0.20, "可用", None, 3, _t("10:00"), "WS-TOTE-KIT-A01;WS-TOTE-STORE-A01", "", LIB_TOTE, "ESD", "是"],
    ["TROLLEY-TOTE-01", "人工推车", 0.30, "可用", None, 2, _t("10:00"), "WS-TOTE-SHIP-A01", "", LIB_TOTE, "ESD", "是"],
    ["CV-TOTE-01", "输送线", 0.30, "可用", None, 4, _t("10:00"), "WS-TOTE-SHIP-A01", "", LIB_TOTE, "ESD", "是"],
]

EVENTS = [
    ["CE-001", _t("10:05"), "告警", "分拣/接驳工位", "WS-PLT-OUT-A01", 0.88, 15, 240, "检测", "高"],
    ["CE-003", _t("10:08"), "告警", "分拣/接驳工位", "WS-TOTE-KIT-A01", 0.90, 12, 200, "预判", "中"],
    ["CE-006", _t("10:09"), "告警", "分拣/接驳工位", "WS-PLT-OUT-B01", 0.40, 2, 20, "检测", "低"],
    ["CE-004", _t("10:12"), "恢复", "分拣/接驳工位", "WS-TOTE-KIT-A01", 0.80, 7, 120, "检测", "中"],
    ["CE-007", _t("10:16"), "告警", "分拣/接驳工位", "WS-TOTE-SHIP-A01", 0.92, 11, 190, "检测", "高"],
    ["CE-005", _t("10:18"), "恢复", "分拣/接驳工位", "WS-TOTE-KIT-A01", 0.60, 5, 80, "检测", "低"],
    ["CE-002", _t("10:20"), "恢复", "分拣/接驳工位", "WS-PLT-OUT-A01", 0.60, 4, 60, "检测", "低"],
]


def _area_aisle(location_id: str) -> tuple[str, str]:
    if location_id.startswith("T-"):
        return "T区", location_id[:4]
    return ("A区" if location_id.startswith("A-") else "B区"), location_id[:4]


def _write_sheet(wb: Workbook, name: str, rows: list[list]) -> None:
    ws = wb.create_sheet(title=name)
    headers = SHEET_HEADERS[name]
    ws.append(headers)
    for cell in ws[1]:
        cell.fill = PatternFill("solid", fgColor="173B57")
        cell.font = Font(name="Microsoft YaHei", bold=True, color="FFFFFF")
        cell.alignment = Alignment(wrap_text=True, vertical="center")
    for row in rows:
        ws.append(row)
    ws.freeze_panes = "A2"
    for idx in range(1, len(headers) + 1):
        ws.column_dimensions[get_column_letter(idx)].width = 20


def build(path: str = str(DEFAULT_PATH)) -> None:
    wb = Workbook()
    wb.remove(wb.active)

    order_rows, task_rows, gate_rows = [], [], []
    storage: dict[str, tuple] = {}
    task_by_order: dict[str, list[dict]] = {}
    all_tasks = []

    for serial, order in enumerate(ORDERS, 1):
        order_id = order["id"]
        order_rows.append([
            order_id, f"500001{serial:04d}", "容器出库" if order["library"] == LIB_STACKER else "拣货出库",
            "已审批", "张三" if order["library"] == LIB_STACKER else "李四", "311", order["priority"], "001",
            order["station"], order["urgency"], order["slot"], order["details"], order["library"], order["scenario"],
            order["start"], order["end"],
        ])
        tasks = []
        for suffix, container, start, target, priority, task_type, plan_start in order["tasks"]:
            task = {
                "task_id": f"T-{order_id[3:]}-{suffix}", "order_id": order_id, "container": container,
                "status": "待执行", "start_location": start, "target_location": target, "info": "",
                "priority": priority, "task_type": task_type, "plan_start": plan_start,
            }
            task["info"] = f"场景={order['scenario']};载具={'托盘' if order['library'] == LIB_STACKER else '料箱'};订单={order_id}"
            tasks.append(task)
            task_rows.append([
                task["task_id"], container, "待执行", start, target, task["info"], priority,
                task_type, order_id, plan_start,
            ])
            storage[start] = (order["library"], _area_aisle(start))
        task_by_order[order_id] = tasks
        all_tasks.extend(tasks)

        for task in tasks:
            snapshot = order.get("snapshot", _t("10:00"))
            valid_until = order["end"]
            for code, name in required_gates(order["scenario"]):
                if code in order.get("missing_gates", []):
                    continue
                override = order.get("overrides", {}).get(code, {})
                gate_rows.append([
                    f"GE-{len(gate_rows) + 1:04d}", task["task_id"], code, name,
                    override.get("decision", "通过"), override.get("reason", f"已核验：{name}"),
                    override.get("source", "WMS/MES/现场快照"),
                    override.get("snapshot_time", snapshot), override.get("valid_until", valid_until),
                ])

    location_rows = []
    for location_id, (library, (area, aisle)) in storage.items():
        location_rows.append([
            location_id, area, aisle, "", "托盘货位" if library == LIB_STACKER else "ESD料箱箱位",
            "可用", library, PROCESS_BY_LIBRARY[library],
        ])
    for location_id, (area, aisle, station) in TARGET_LOCATIONS.items():
        library = LIB_STACKER if location_id.startswith("WS-PLT-") else LIB_TOTE
        location_rows.append([
            location_id, area, aisle, station, "分拣/接驳位", "可用", library, PROCESS_BY_LIBRARY[library],
        ])

    strategy_rows = []
    code = "GLOBAL_EFFICIENCY"
    preset = STRATEGY_PRESETS[code]
    weights = preset["weights"]
    scenario_preference = {
        "PLT-S3": 0.90, "PLT-S5": 0.80, "PLT-S6": 1.00,
        "TOTE-S3": 1.00, "TOTE-S5A": 0.80, "TOTE-S5B": 1.00,
    }
    for key in ["U", "P", "B", "D", "Y"]:
        strategy_rows.append([code, preset["name"], "是", f"weights.{key}", weights[key], "V1.0"])
    for scenario in SCENARIO_ORDER:
        strategy_rows.append([code, preset["name"], "是", f"scenario_preference.{scenario}", scenario_preference[scenario], "V1.0"])
    for key in ["wave_max_orders", "wave_max_details", "release_window_min", "max_reroutes_per_event",
                "trigger_station_occupancy", "trigger_aisle_occupancy", "trigger_backlog_tasks",
                "trigger_wait_sec", "trigger_severity", "recovery_factor"]:
        strategy_rows.append([code, preset["name"], "是", key, DEFAULT_RUNTIME[key], "V1.0"])

    _write_sheet(wb, "出库订单", order_rows)
    _write_sheet(wb, "硬件任务", task_rows)
    _write_sheet(wb, "库位库区", location_rows)
    _write_sheet(wb, "设备工位状态", DEVICES)
    _write_sheet(wb, "策略配置", strategy_rows)
    _write_sheet(wb, "拥堵事件", EVENTS)
    _write_sheet(wb, "门禁证据", gate_rows)

    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    wb.save(out)
    print(f"已生成输入文件：{out}（{len(order_rows)}订单/{len(task_rows)}任务/{len(gate_rows)}条门禁证据）")


if __name__ == "__main__":
    import sys
    target = sys.argv[1] if len(sys.argv) > 1 else str(DEFAULT_PATH)
    build(target)
