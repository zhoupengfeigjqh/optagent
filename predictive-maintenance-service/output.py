# -*- coding: utf-8 -*-
"""输出 Excel / JSON，并组织人读视图（与 wave_decision 同风格）。"""
from __future__ import annotations

import io
import json

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

HEADER_FILL = PatternFill("solid", fgColor="173B57")
HEADER_FONT = Font(name="Microsoft YaHei", bold=True, color="FFFFFF", size=10)
BODY_FONT = Font(name="Microsoft YaHei", size=10)
WRAP = Alignment(wrap_text=True, vertical="top")


def _flatten(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "是" if v else "否"
    if isinstance(v, (list, tuple)):
        return ";".join(str(x) for x in v)
    if isinstance(v, dict):
        return json.dumps(v, ensure_ascii=False)
    return str(v)


def _make_workbook(sheets: list[tuple[str, list[str], list[dict]]]) -> Workbook:
    wb = Workbook()
    wb.remove(wb.active)
    for sheet_name, headers, rows in sheets:
        ws = wb.create_sheet(title=sheet_name[:31])
        ws.append(list(headers))
        for c in ws[1]:
            c.fill = HEADER_FILL
            c.font = HEADER_FONT
            c.alignment = Alignment(wrap_text=True, vertical="center")
        for row in rows:
            ws.append([_flatten(row.get(h, "")) for h in headers])
        for row in ws.iter_rows(min_row=2):
            for c in row:
                c.font = BODY_FONT
                c.alignment = WRAP
        ws.freeze_panes = "A2"
        for idx, h in enumerate(headers, 1):
            max_len = max([len(str(h))] + [len(_flatten(row.get(h, ""))) for row in rows])
            ws.column_dimensions[get_column_letter(idx)].width = min(max(12, max_len * 1.9), 60)
    return wb


def write_excel_bytes(sheets: list[tuple[str, list[str], list[dict]]]) -> bytes:
    """内存直出工作簿字节（供 MCP 回写，不落本地盘）。"""
    buf = io.BytesIO()
    _make_workbook(sheets).save(buf)
    return buf.getvalue()


def write_excel(path: str, sheets: list[tuple[str, list[str], list[dict]]]) -> None:
    _make_workbook(sheets).save(path)


def write_json(path: str, obj: dict) -> None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")


def _fmt_model(v) -> str:
    return "—" if v is None else f"{v:.1f}"


def _overview_sheet(devices_out: list[dict]):
    headers = [
        "设备编号", "设备名称", "当前健康指数HI", "预警等级",
        "剩余寿命_下限天", "剩余寿命_综合天", "剩余寿命_上限天", "剩余寿命区间",
        "剩余运行小时区间", "剩余运行周期区间", "置信度",
        "主故障类型", "故障位置", "维护时间窗口", "建议开始日期", "建议结束日期", "维护建议",
    ]
    rows = []
    for d in devices_out:
        ev, rul, diag, rec = d["evaluation"], d["rul"], d["diagnosis"], d["recommendation"]
        tag = "（上限）" if rul["capped"] else ""
        rows.append({
            "设备编号": d["device"]["device_id"],
            "设备名称": d["device"]["name"],
            "当前健康指数HI": ev["latest"]["hi"],
            "预警等级": rec["level"],
            "剩余寿命_下限天": rul["rul_low_days"],
            "剩余寿命_综合天": rul["rul_days"],
            "剩余寿命_上限天": rul["rul_high_days"],
            "剩余寿命区间": f"{rul['rul_low_days']:g}~{rul['rul_high_days']:g}天{tag}",
            "剩余运行小时区间": f"{rul['remaining_hours_low']:g}~{rul['remaining_hours_high']:g}小时",
            "剩余运行周期区间": f"{rul['remaining_cycles_low']}~{rul['remaining_cycles_high']}周期",
            "置信度": rul["confidence"],
            "主故障类型": diag["primary"]["type"],
            "故障位置": diag["primary"]["location"],
            "维护时间窗口": rec["window_text"],
            "建议开始日期": rec["start_date"],
            "建议结束日期": rec["end_date"],
            "维护建议": rec["advice"],
        })
    return "设备健康总览", headers, rows


def _rul_sheet(devices_out: list[dict]):
    headers = [
        "设备编号", "线性外推_天", "指数退化_天", "磨损模型_天", "综合RUL_天",
        "置信区间下限_天", "置信区间上限_天", "置信度", "日均运行小时", "日均运行周期",
        "剩余运行小时_下限", "剩余运行小时_上限", "剩余运行周期_下限", "剩余运行周期_上限", "说明",
    ]
    rows = []
    for d in devices_out:
        rul = d["rul"]
        m = rul["models"]
        rows.append({
            "设备编号": d["device"]["device_id"],
            "线性外推_天": _fmt_model(m["线性外推"]),
            "指数退化_天": _fmt_model(m["指数退化"]),
            "磨损模型_天": _fmt_model(m["磨损模型"]),
            "综合RUL_天": rul["rul_days"],
            "置信区间下限_天": rul["rul_low_days"],
            "置信区间上限_天": rul["rul_high_days"],
            "置信度": rul["confidence"],
            "日均运行小时": rul["avg_daily_hours"],
            "日均运行周期": rul["avg_daily_cycles"],
            "剩余运行小时_下限": rul["remaining_hours_low"],
            "剩余运行小时_上限": rul["remaining_hours_high"],
            "剩余运行周期_下限": rul["remaining_cycles_low"],
            "剩余运行周期_上限": rul["remaining_cycles_high"],
            "说明": rul["note"],
        })
    return "RUL预测", headers, rows


def _recommend_sheet(devices_out: list[dict]):
    headers = [
        "设备编号", "预警等级", "维护动作", "目标部件", "维护时间窗口",
        "建议开始日期", "建议结束日期", "是否避开高峰", "建议说明", "依据",
    ]
    rows = []
    for d in devices_out:
        rec = d["recommendation"]
        rows.append({
            "设备编号": d["device"]["device_id"],
            "预警等级": rec["level"],
            "维护动作": rec["action"],
            "目标部件": rec["target"],
            "维护时间窗口": rec["window_text"],
            "建议开始日期": rec["start_date"],
            "建议结束日期": rec["end_date"],
            "是否避开高峰": "是" if rec["avoided_peak"] else "否",
            "建议说明": rec["advice"],
            "依据": rec["basis"],
        })
    return "维护建议", headers, rows


def _diagnosis_sheet(devices_out: list[dict]):
    headers = [
        "设备编号", "排序", "故障类型", "故障位置", "置信度", "证据",
        "传感器编号", "测点位置", "外圈BPFO幅值比", "内圈BPFI幅值比", "滚动体BSF幅值比", "保持架FTF幅值比",
    ]
    rows = []
    for d in devices_out:
        diag = d["diagnosis"]
        br = diag["bearing_ratios"]
        for idx, c in enumerate(diag["candidates"], 1):
            rows.append({
                "设备编号": d["device"]["device_id"],
                "排序": idx,
                "故障类型": c["type"],
                "故障位置": c["location"],
                "置信度": c["confidence"],
                "证据": c["evidence"],
                "传感器编号": c.get("sensor_id") or "—",
                "测点位置": c["location"],
                "外圈BPFO幅值比": br.get("BPFO"),
                "内圈BPFI幅值比": br.get("BPFI"),
                "滚动体BSF幅值比": br.get("BSF"),
                "保持架FTF幅值比": br.get("FTF"),
            })
    return "故障诊断", headers, rows


def _condition_sheet(devices_out: list[dict]):
    headers = [
        "设备编号", "工况", "评估天数", "窗口数",
        "振动偏差均值", "温度偏差均值", "电流偏差均值", "最新健康指数",
    ]
    rows = []
    for d in devices_out:
        for cs in d["evaluation"]["condition_stats"]:
            rows.append({"设备编号": d["device"]["device_id"], **cs})
    return "工况偏差统计", headers, rows


def _feature_sheet(devices_out: list[dict]):
    headers = [
        "设备编号", "日期", "窗口数", "振动RMS均值", "峭度均值",
        "振动偏差", "温度偏差", "电流偏差", "健康指数HI",
    ]
    rows = []
    for d in devices_out:
        for day in d["evaluation"]["daily"]:
            rows.append({
                "设备编号": d["device"]["device_id"],
                "日期": day["date"],
                "窗口数": day["window_count"],
                "振动RMS均值": day["rms"],
                "峭度均值": day["kurt"],
                "振动偏差": day["vib_dev"],
                "温度偏差": day["temp_dev"],
                "电流偏差": day["current_dev"],
                "健康指数HI": day["hi"],
            })
    return "特征明细", headers, rows


def _validation_sheet(report: list[dict]):
    headers = ["类型", "内容"]
    rows = report or [{"类型": "校验", "内容": "无异常"}]
    return "validation_report", headers, rows


def _metrics_sheet(metrics: dict):
    return "metrics", ["指标", "数值"], [{"指标": k, "数值": v} for k, v in metrics.items()]


def build_output_sheets(result: dict) -> list[tuple[str, list[str], list[dict]]]:
    devices_out = result["devices"]
    return [
        _overview_sheet(devices_out),
        _rul_sheet(devices_out),
        _recommend_sheet(devices_out),
        _diagnosis_sheet(devices_out),
        _condition_sheet(devices_out),
        _feature_sheet(devices_out),
        _validation_sheet(result["report"]),
        _metrics_sheet(result["metrics"]),
    ]
