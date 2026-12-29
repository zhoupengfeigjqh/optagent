# -*- coding: utf-8 -*-
"""读取一个走查工作簿：六个业务输入 sheet + 一个门禁证据 sheet，并做结构与引用校验。"""

from __future__ import annotations

from datetime import datetime

from openpyxl import load_workbook

from config import (
    AVAILABILITY,
    DEVICE_TYPES,
    EVENT_ACTIONS,
    EVENT_OBJECT_TYPES,
    EVENT_SOURCES,
    GATE_RESULTS,
    LIBRARY_ORDER,
    ORDER_STATUS,
    ORDER_TYPES,
    PROCESS_BY_LIBRARY,
    SCENARIOS,
    SEVERITY_LEVELS,
    SLOTS,
    TASK_STATUS,
    TASK_TYPES,
    as_str,
    required_gates,
    resolve_strategy,
)

SHEET_HEADERS = {
    "出库订单": [
        "订单号", "物料凭证号", "出库单类型", "出库单状态", "制单人", "移动类型",
        "优先级", "MRP控制者", "下发工位", "订单紧急度*", "计划时段*", "物料明细数*",
        "立库类型*", "作业场景*", "业务可释放窗口开始*", "业务可释放窗口结束*",
    ],
    "硬件任务": [
        "任务编号", "容器号", "任务状态", "起始库位", "目标库位", "任务信息",
        "优先级", "硬件任务类型", "关联订单号*", "计划开始时间*",
    ],
    "库位库区": ["库位", "库区", "巷道", "工位", "库位类型", "可用状态", "立库类型", "工艺/ESD*"],
    "设备工位状态": [
        "设备/工位ID", "类型", "占用率", "可用状态", "产能", "当前任务数",
        "更新时间", "关联工位*", "备选工位*", "立库类型", "工艺/ESD*", "运力就绪*",
    ],
    "策略配置": ["策略编码", "策略名", "是否启用", "参数名", "参数值", "版本号"],
    "拥堵事件": [
        "事件ID", "事件时间", "事件动作", "对象类型", "对象ID", "占用率",
        "积压任务数", "等待时长", "来源", "严重等级",
    ],
    "门禁证据": [
        "证据ID", "任务编号", "门禁编码", "门禁名称", "判定", "原因", "来源", "快照时间", "有效至",
    ],
}
REQUIRED_SHEETS = list(SHEET_HEADERS)


def _rows(ws):
    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        raise ValueError(f"输入 sheet 为空：{ws.title}")
    headers = [as_str(v) for v in rows[0]]
    required = SHEET_HEADERS[ws.title]
    missing = [h for h in required if h not in headers]
    if missing:
        raise ValueError(f"sheet {ws.title} 缺少列：{missing}")
    out = []
    for raw in rows[1:]:
        if all(v is None or str(v).strip() == "" for v in raw):
            continue
        out.append({headers[i]: raw[i] for i in range(len(headers))})
    return out


def _text(row, key) -> str:
    return as_str(row.get(key))


def _int(row, key):
    value = row.get(key)
    if value is None or str(value).strip() == "":
        return None
    return int(value)


def _float(row, key):
    value = row.get(key)
    if value is None or str(value).strip() == "":
        return None
    return float(value)


def _dt(value) -> str:
    text = as_str(value)
    if not text:
        return ""
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError as exc:
        raise ValueError(f"时间格式非法：{text}") from exc
    if parsed.tzinfo is None:
        raise ValueError(f"时间必须带时区：{text}")
    return text


def read_input(workbook_path: str) -> dict:
    wb = load_workbook(workbook_path, data_only=True, read_only=True)
    try:
        missing = [name for name in REQUIRED_SHEETS if name not in wb.sheetnames]
        if missing:
            raise ValueError(f"输入工作簿缺少 sheet：{missing}")

        raw = {name: _rows(wb[name]) for name in REQUIRED_SHEETS}

        orders = []
        for row in raw["出库订单"]:
            workspace = _text(row, "作业场景*")
            if workspace not in SCENARIOS:
                raise ValueError(f"订单 {_text(row, '订单号')} 的作业场景非法：{workspace}")
            orders.append({
                "order_id": _text(row, "订单号"),
                "material_voucher": _text(row, "物料凭证号"),
                "type": _text(row, "出库单类型"),
                "status": _text(row, "出库单状态"),
                "creator": _text(row, "制单人"),
                "movement_type": _text(row, "移动类型"),
                "priority": _int(row, "优先级"),
                "mrp": _text(row, "MRP控制者"),
                "station": _text(row, "下发工位"),
                "urgency": _text(row, "订单紧急度*"),
                "slot": _text(row, "计划时段*"),
                "details": _int(row, "物料明细数*"),
                "library": _text(row, "立库类型*"),
                "scenario": workspace,
                "window_start": _dt(row.get("业务可释放窗口开始*")),
                "window_end": _dt(row.get("业务可释放窗口结束*")),
            })

        tasks = [{
            "task_id": _text(row, "任务编号"),
            "container": _text(row, "容器号"),
            "status": _text(row, "任务状态"),
            "start_location": _text(row, "起始库位"),
            "target_location": _text(row, "目标库位"),
            "info": _text(row, "任务信息"),
            "priority": _int(row, "优先级"),
            "task_type": _text(row, "硬件任务类型"),
            "order_id": _text(row, "关联订单号*"),
            "plan_start": _dt(row.get("计划开始时间*")),
        } for row in raw["硬件任务"]]

        locations = {
            _text(row, "库位"): {
                "area": _text(row, "库区"),
                "aisle": _text(row, "巷道"),
                "station": _text(row, "工位"),
                "type": _text(row, "库位类型"),
                "available": _text(row, "可用状态"),
                "library": _text(row, "立库类型"),
                "process": _text(row, "工艺/ESD*"),
            }
            for row in raw["库位库区"]
        }

        devices = {}
        for row in raw["设备工位状态"]:
            did = _text(row, "设备/工位ID")
            devices[did] = {
                "type": _text(row, "类型"),
                "occupancy": _float(row, "占用率"),
                "status": _text(row, "可用状态"),
                "capacity": _float(row, "产能"),
                "current_tasks": _int(row, "当前任务数"),
                "updated_at": _text(row, "更新时间"),
                "linked_stations": [x.strip() for x in _text(row, "关联工位*").split(";") if x.strip()],
                "backup": _text(row, "备选工位*"),
                "library": _text(row, "立库类型"),
                "process": _text(row, "工艺/ESD*"),
                "transport_ready": _text(row, "运力就绪*") == "是",
                "raw": row,
            }

        strategy_rows = raw["策略配置"]
        enabled = [r for r in strategy_rows if _text(r, "是否启用").lower() in ("是", "1", "true")]
        if not enabled:
            raise ValueError("策略配置中未找到是否启用=是的策略。")
        if len({_text(r, "策略编码") for r in enabled}) != 1:
            raise ValueError("策略配置中只允许启用一个策略。")
        first = enabled[0]
        strategy = resolve_strategy({
            "code": _text(first, "策略编码"),
            "name": _text(first, "策略名"),
            "version": _text(first, "版本号"),
            "params": {_text(r, "参数名"): _text(r, "参数值") for r in enabled},
        })
        for device in devices.values():
            device.pop("raw", None)

        events = [{
            "event_id": _text(row, "事件ID"),
            "time": _dt(row.get("事件时间")),
            "action": _text(row, "事件动作"),
            "object_type": _text(row, "对象类型"),
            "object_id": _text(row, "对象ID"),
            "occupancy": _float(row, "占用率"),
            "backlog": _int(row, "积压任务数"),
            "wait_sec": _int(row, "等待时长"),
            "source": _text(row, "来源"),
            "severity": _text(row, "严重等级"),
        } for row in raw["拥堵事件"]]

        evidence = [{
            "evidence_id": _text(row, "证据ID"),
            "task_id": _text(row, "任务编号"),
            "gate_code": _text(row, "门禁编码"),
            "gate_name": _text(row, "门禁名称"),
            "decision": _text(row, "判定"),
            "reason": _text(row, "原因"),
            "source": _text(row, "来源"),
            "snapshot_time": _dt(row.get("快照时间")),
            "valid_until": _dt(row.get("有效至")),
        } for row in raw["门禁证据"]]

        return {
            "orders": orders, "tasks": tasks, "locations": locations,
            "devices": devices, "events": events, "gate_evidence": evidence,
            "strategy": strategy,
        }
    finally:
        wb.close()


def _unique(rows, key, label, errors):
    seen = set()
    for row in rows:
        value = as_str(row[key])
        if value in seen:
            errors.append(f"{label}主键重复：{value}")
        seen.add(value)


def validate(raw: dict) -> list[dict]:
    """校验关键外键和枚举；返回非致命提示清单，致命错误直接抛出。"""
    report = []
    errors: list[str] = []
    orders, tasks = raw["orders"], raw["tasks"]
    locations, devices, events = raw["locations"], raw["devices"], raw["events"]
    evidences = raw["gate_evidence"]

    _unique(orders, "order_id", "订单", errors)
    _unique(tasks, "task_id", "任务", errors)
    _unique(events, "event_id", "事件", errors)
    _unique(evidences, "evidence_id", "门禁证据", errors)

    order_map = {o["order_id"]: o for o in orders}
    task_map = {t["task_id"]: t for t in tasks}
    aisles = {loc["aisle"] for loc in locations.values() if loc["aisle"]}

    for order in orders:
        oid = order["order_id"]
        if order["type"] not in ORDER_TYPES:
            errors.append(f"订单 {oid} 出库单类型非法：{order['type']}")
        if order["status"] not in ORDER_STATUS:
            errors.append(f"订单 {oid} 出库单状态非法：{order['status']}")
        if order["urgency"] not in ("高", "中", "低"):
            errors.append(f"订单 {oid} 订单紧急度非法：{order['urgency']}")
        if order["slot"] not in SLOTS:
            errors.append(f"订单 {oid} 计划时段非法：{order['slot']}")
        if order["priority"] is None or not 1 <= order["priority"] <= 5:
            errors.append(f"订单 {oid} 优先级应为 1—5")
        if order["details"] is None or order["details"] <= 0:
            errors.append(f"订单 {oid} 物料明细数应为正整数")
        if order["library"] not in LIBRARY_ORDER:
            errors.append(f"订单 {oid} 立库类型非法：{order['library']}")
        if order["library"] and SCENARIOS[order["scenario"]]["library"] != order["library"]:
            errors.append(f"订单 {oid} 作业场景与立库类型不匹配")
        if not order["window_start"] or not order["window_end"] or datetime.fromisoformat(order["window_start"]) >= datetime.fromisoformat(order["window_end"]):
            errors.append(f"订单 {oid} 业务可释放窗口非法")
        station = devices.get(order["station"])
        if station is None:
            errors.append(f"订单 {oid} 下发工位不存在：{order['station']}")
        elif station["type"] != "分拣/接驳工位":
            errors.append(f"订单 {oid} 下发资源不是分拣/接驳工位：{order['station']}")
        if order["status"] != "已审批":
            report.append({"级别": "WARN", "对象": oid, "说明": "订单状态非已审批，不进入调度"})

    for task in tasks:
        tid = task["task_id"]
        if task["status"] not in TASK_STATUS:
            errors.append(f"任务 {tid} 任务状态非法：{task['status']}")
        if task["task_type"] not in TASK_TYPES:
            errors.append(f"任务 {tid} 硬件任务类型非法：{task['task_type']}")
        if task["priority"] is None or not 1 <= task["priority"] <= 5:
            errors.append(f"任务 {tid} 优先级应为 1—5")
        order = order_map.get(task["order_id"])
        if order is None:
            errors.append(f"任务 {tid} 关联订单不存在：{task['order_id']}")
            continue
        if task["status"] != "待执行":
            report.append({"级别": "WARN", "对象": tid, "说明": "任务状态非待执行，不进入调度"})
        start = locations.get(task["start_location"])
        target = locations.get(task["target_location"])
        if start is None:
            errors.append(f"任务 {tid} 起始库位不存在：{task['start_location']}")
        if target is None:
            errors.append(f"任务 {tid} 目标库位不存在：{task['target_location']}")
        if start and (start["library"] != order["library"] or not start["available"] == "可用"):
            errors.append(f"任务 {tid} 起始库位与订单/立库类型不匹配或不可用")
        if target:
            if target["type"] != "分拣/接驳位" or not target["station"]:
                errors.append(f"任务 {tid} 目标库位不是有效分拣/接驳位")
            elif target["station"] != order["station"]:
                errors.append(f"任务 {tid} 目标工位与订单下发工位不一致")
            if target["library"] != order["library"] or target["available"] != "可用":
                errors.append(f"任务 {tid} 目标库位与订单/立库类型不匹配或不可用")
        if not task["plan_start"]:
            errors.append(f"任务 {tid} 缺少计划开始时间")
        elif not (datetime.fromisoformat(order["window_start"]) <= datetime.fromisoformat(task["plan_start"]) <= datetime.fromisoformat(order["window_end"])):
            errors.append(f"任务 {tid} 计划开始时间不在业务可释放窗口内")

    for lid, loc in locations.items():
        if loc["type"] not in ("托盘货位", "ESD料箱箱位", "分拣/接驳位", "缓存位"):
            errors.append(f"库位 {lid} 类型非法：{loc['type']}")
        if loc["available"] not in AVAILABILITY:
            errors.append(f"库位 {lid} 可用状态非法：{loc['available']}")
        if loc["library"] not in LIBRARY_ORDER:
            errors.append(f"库位 {lid} 立库类型非法：{loc['library']}")
        elif loc["process"] != PROCESS_BY_LIBRARY[loc["library"]]:
            errors.append(f"库位 {lid} 工艺/ESD与立库类型不匹配")
        if loc["type"] == "分拣/接驳位" and not loc["station"]:
            errors.append(f"分拣/接驳位 {lid} 缺少对应工位")

    for did, device in devices.items():
        if device["type"] not in DEVICE_TYPES:
            errors.append(f"设备 {did} 类型非法：{device['type']}")
        if device["status"] not in AVAILABILITY:
            errors.append(f"设备 {did} 可用状态非法：{device['status']}")
        if device["occupancy"] is None or not 0 <= device["occupancy"] <= 1:
            errors.append(f"设备 {did} 占用率应为 0—1")
        if device["library"] not in LIBRARY_ORDER:
            errors.append(f"设备 {did} 立库类型非法：{device['library']}")
        elif device["process"] != PROCESS_BY_LIBRARY[device["library"]]:
            errors.append(f"设备 {did} 工艺/ESD与立库类型不匹配")
        if device["type"] == "分拣/接驳工位":
            if device["capacity"] is None or device["capacity"] <= 0:
                errors.append(f"分拣/接驳工位 {did} 产能应为正数")
            backup = device["backup"]
            if backup:
                other = devices.get(backup)
                if other is None or other["type"] != "分拣/接驳工位":
                    errors.append(f"设备 {did} 备选工位无效：{backup}")
                elif other["library"] != device["library"] or other["process"] != device["process"]:
                    errors.append(f"设备 {did} 备选工位必须同立库、同工艺/ESD")
        for station in device["linked_stations"]:
            if station not in devices:
                errors.append(f"设备 {did} 关联工位不存在：{station}")

    for evidence in evidences:
        tid = evidence["task_id"]
        if tid not in task_map:
            errors.append(f"门禁证据 {evidence['evidence_id']} 指向不存在的任务：{tid}")
        else:
            task = task_map[tid]
            order = order_map.get(task["order_id"])
            allowed = {code for code, _ in required_gates(order["scenario"])} if order else set()
            if evidence["gate_code"] not in allowed:
                report.append({"级别": "WARN", "对象": evidence["evidence_id"], "说明": "门禁编码不属于任务场景，已忽略"})
        if evidence["decision"] not in GATE_RESULTS:
            errors.append(f"门禁证据 {evidence['evidence_id']} 判定非法：{evidence['decision']}")

    seen_gate = set()
    for evidence in evidences:
        key = (evidence["task_id"], evidence["gate_code"])
        if key in seen_gate:
            errors.append(f"任务 {key[0]} 的门禁 {key[1]} 存在重复证据")
        seen_gate.add(key)

    for event in events:
        if event["action"] not in EVENT_ACTIONS:
            errors.append(f"事件 {event['event_id']} 动作非法：{event['action']}")
        if event["object_type"] not in EVENT_OBJECT_TYPES:
            errors.append(f"事件 {event['event_id']} 对象类型非法：{event['object_type']}")
        if event["source"] not in EVENT_SOURCES:
            errors.append(f"事件 {event['event_id']} 来源非法：{event['source']}")
        if event["severity"] not in SEVERITY_LEVELS:
            errors.append(f"事件 {event['event_id']} 严重等级非法：{event['severity']}")
        if event["occupancy"] is None or not 0 <= event["occupancy"] <= 1:
            errors.append(f"事件 {event['event_id']} 占用率应为 0—1")
        if event["backlog"] is None or event["backlog"] < 0 or event["wait_sec"] is None or event["wait_sec"] < 0:
            errors.append(f"事件 {event['event_id']} 积压/等待时长不能为负")
        if event["object_type"] in ("分拣/接驳工位", "输送线", "箱式设备") and event["object_id"] not in devices:
            errors.append(f"事件 {event['event_id']} 对象不存在：{event['object_id']}")
        if event["object_type"] == "堆垛机/巷道" and event["object_id"] not in aisles:
            errors.append(f"事件 {event['event_id']} 巷道不存在：{event['object_id']}")

    if errors:
        raise ValueError("输入校验失败：" + "；".join(errors))
    if not report:
        report.append({"级别": "INFO", "对象": "整体", "说明": "结构、枚举、引用和值域校验通过。"})
    return report
