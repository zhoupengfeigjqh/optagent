# -*- coding: utf-8 -*-
"""生成“最小走查”的输入工作簿（一个文件，六个 sheet）。

对应方案附录 B 的 5 订单 / 5 任务 / 2 工位 / 2 拥堵事件算例。
"""

from __future__ import annotations

from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from config import STRATEGY_PRESETS, DEFAULT_RUNTIME


def _write_sheet(wb, name, headers, rows):
    ws = wb.create_sheet(title=name)
    ws.append(headers)
    for c in ws[1]:
        c.fill = PatternFill("solid", fgColor="173B57")
        c.font = Font(name="Microsoft YaHei", bold=True, color="FFFFFF")
        c.alignment = Alignment(wrap_text=True, vertical="center")
    for r in rows:
        ws.append(r)
    ws.freeze_panes = "A2"
    for idx in range(1, len(headers) + 1):
        ws.column_dimensions[get_column_letter(idx)].width = 18


def build(path: str) -> None:
    wb = Workbook()
    wb.remove(wb.active)

    # 1) 出库订单
    _write_sheet(
        wb, "出库订单",
        ["订单号", "物料凭证号", "出库单类型", "出库单状态", "制单人", "移动类型", "优先级", "MRP控制者", "下发工位", "订单紧急度*", "计划时段*", "物料明细数*"],
        [
            ["SO-20250101-001", "5000012345", "容器出库", "已审批", "张三", "311", 1, "001", "WS-A01", "高", "上午", 8],
            ["SO-20250101-002", "5000012346", "容器出库", "已审批", "张三", "311", 2, "001", "WS-A01", "中", "上午", 6],
            ["SO-20250101-003", "5000012347", "容器出库", "已审批", "张三", "311", 3, "001", "WS-A01", "中", "上午", 10],
            ["SO-20250101-004", "5000012348", "容器出库", "已审批", "张三", "311", 3, "001", "WS-B01", "低", "上午", 12],
            ["SO-20250101-005", "5000012349", "容器出库", "已审批", "张三", "311", 4, "001", "WS-B01", "低", "上午", 10],
        ],
    )

    # 2) 硬件任务
    _write_sheet(
        wb, "硬件任务",
        ["任务编号", "容器号", "任务状态", "起始库位", "目标库位", "任务信息", "优先级", "硬件任务类型", "关联订单号*", "计划开始时间*"],
        [
            ["T-20250101-0001", "FOUP-000123", "待执行", "A-01-02-03", "WS-A01-IN", "容器出库;FOUP;SO-20250101-001", 1, "容器搬运", "SO-20250101-001", "2025-01-01T10:30:00+08:00"],
            ["T-20250101-0002", "FOUP-000124", "待执行", "A-01-03-04", "WS-A01-IN", "容器出库;FOUP;SO-20250101-002", 2, "容器搬运", "SO-20250101-002", "2025-01-01T10:30:00+08:00"],
            ["T-20250101-0003", "FOUP-000125", "待执行", "A-01-04-02", "WS-A01-IN", "容器出库;FOUP;SO-20250101-003", 2, "容器搬运", "SO-20250101-003", "2025-01-01T10:35:00+08:00"],
            ["T-20250101-0004", "FOUP-000126", "待执行", "B-01-01-05", "WS-B01-IN", "容器出库;FOUP;SO-20250101-004", 2, "容器搬运", "SO-20250101-004", "2025-01-01T10:30:00+08:00"],
            ["T-20250101-0005", "FOUP-000127", "待执行", "B-01-02-01", "WS-B01-IN", "容器出库;FOUP;SO-20250101-005", 4, "容器搬运", "SO-20250101-005", "2025-01-01T10:40:00+08:00"],
        ],
    )

    # 3) 库位库区
    _write_sheet(
        wb, "库位库区",
        ["库位", "库区", "巷道", "工位", "库位类型", "可用状态"],
        [
            ["A-01-02-03", "A区", "A-01", "", "存储位", "可用"],
            ["A-01-03-04", "A区", "A-01", "", "存储位", "可用"],
            ["A-01-04-02", "A区", "A-01", "", "存储位", "可用"],
            ["B-01-01-05", "B区", "B-01", "", "存储位", "可用"],
            ["B-01-02-01", "B区", "B-01", "", "存储位", "可用"],
            ["WS-A01-IN", "A区", "A-01", "WS-A01", "工位交接位", "可用"],
            ["WS-B01-IN", "B区", "B-01", "WS-B01", "工位交接位", "可用"],
        ],
    )

    # 4) 设备工位状态
    _write_sheet(
        wb, "设备工位状态",
        ["设备/工位ID", "类型", "占用率", "可用状态", "产能", "当前任务数", "更新时间", "关联工位*", "备选工位*"],
        [
            ["WS-A01", "工位", 0.78, "可用", 50, 8, "2025-01-01T10:00:00+08:00", "WS-A01", "WS-B01"],
            ["WS-B01", "工位", 0.35, "可用", 40, 3, "2025-01-01T10:00:00+08:00", "WS-B01", "WS-A01"],
        ],
    )

    # 5) 策略配置：启用“全局效率最大化”，并把方案默认的权重/阈值全部落表
    strategy_rows = []
    code = "GLOBAL_EFFICIENCY"
    name = STRATEGY_PRESETS[code]["name"]
    weights = STRATEGY_PRESETS[code]["weights"]
    rt = DEFAULT_RUNTIME

    for k in ["U", "P", "B", "D", "Y"]:
        strategy_rows.append([code, name, "是", f"weights.{k}", weights[k], "V1.0"])
    for cn in ["容器出库", "拣货出库", "盘点出库"]:
        strategy_rows.append([code, name, "是", f"type_preference.{cn}", rt["type_preference"][cn], "V1.0"])
    strategy_rows.append([code, name, "是", "wave_max_orders", rt["wave_max_orders"], "V1.0"])
    strategy_rows.append([code, name, "是", "wave_max_details", rt["wave_max_details"], "V1.0"])
    strategy_rows.append([code, name, "是", "release_window_min", rt["release_window_min"], "V1.0"])
    strategy_rows.append([code, name, "是", "max_reroutes_per_event", rt["max_reroutes_per_event"], "V1.0"])
    strategy_rows.append([code, name, "是", "trigger_station_occupancy", rt["trigger_station_occupancy"], "V1.0"])
    strategy_rows.append([code, name, "是", "trigger_aisle_occupancy", rt["trigger_aisle_occupancy"], "V1.0"])
    strategy_rows.append([code, name, "是", "trigger_backlog_tasks", rt["trigger_backlog_tasks"], "V1.0"])
    strategy_rows.append([code, name, "是", "trigger_wait_sec", rt["trigger_wait_sec"], "V1.0"])
    strategy_rows.append([code, name, "是", "trigger_severity", rt["trigger_severity"], "V1.0"])
    strategy_rows.append([code, name, "是", "recovery_factor", rt["recovery_factor"], "V1.0"])

    _write_sheet(
        wb, "策略配置",
        ["策略编码", "策略名", "是否启用", "参数名", "参数值", "版本号"],
        strategy_rows,
    )

    # 6) 拥堵事件
    _write_sheet(
        wb, "拥堵事件",
        ["事件ID", "事件时间", "事件动作", "对象类型", "对象ID", "占用率", "积压任务数", "等待时长", "来源", "严重等级"],
        [
            ["CE-001", "2025-01-01T10:05:00+08:00", "告警", "工位", "WS-A01", 0.88, 15, 240, "检测", "高"],
            ["CE-002", "2025-01-01T10:20:00+08:00", "恢复", "工位", "WS-A01", 0.60, 4, 60, "检测", "低"],
        ],
    )

    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    wb.save(out)
    print("已生成输入文件：", out)


if __name__ == "__main__":
    import sys
    target = sys.argv[1] if len(sys.argv) > 1 else "data/input/智能波次决策_输入_最小走查.xlsx"
    build(target)
