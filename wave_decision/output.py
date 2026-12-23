# -*- coding: utf-8 -*-
"""输出 Excel / JSON，并组织人读视图。"""

from __future__ import annotations

import io
import json

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from common import slot_end
from config import as_str

HEADER_FILL = PatternFill("solid", fgColor="173B57")
HEADER_FONT = Font(name="Microsoft YaHei", bold=True, color="FFFFFF", size=10)
BODY_FONT = Font(name="Microsoft YaHei", size=10)
WRAP = Alignment(wrap_text=True, vertical="top")


def _flatten(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return str(v)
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
    wb = _make_workbook(sheets)
    wb.save(path)


def write_json(path: str, obj: dict) -> None:
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")


def build_output_sheets(result) -> list[tuple[str, list[str], list[dict]]]:
    norm, report, strategy = result["norm"], result["report"], result["strategy"]
    pre_split, congestion, package = result["pre_split"], result["congestion"], result["package"]
    return [
        _wave_sheet(pre_split),
        _rank_sheet(congestion, strategy, norm),
        _command_sheet(congestion["commands"]),
        _regulation_sheet(congestion["regulation_log"]),
        _metrics_sheet(package["metrics"]),
        _validation_sheet(report, pre_split),
    ]


def _wave_sheet(pre_split):
    headers = ["波次号", "时段", "类型", "订单清单", "订单数", "物料明细数", "下发工位", "库区", "巷道", "预计时长", "超限标识"]
    rows = [{
        "波次号": w["wave_id"], "时段": w["time_slot"], "类型": w["type"], "订单清单": w["orders"],
        "订单数": w["order_count"], "物料明细数": w["detail_count"], "下发工位": w["workstation"],
        "库区": w["areas"], "巷道": w["aisles"], "预计时长": w["estimated_min"],
        "超限标识": "是" if w["oversize"] else "",
    } for w in pre_split["waves"]]
    return "wave_pre_split_plan", headers, rows


def _rank_sheet(congestion, strategy, norm):
    headers = [
        "任务编号", "关联订单号", "波次号", "综合得分",
        "U原始分", "P原始分", "B原始分", "D原始分", "Y原始分",
        "U权重", "P权重", "B权重", "D权重", "Y权重",
        "U贡献", "P贡献", "B贡献", "D贡献", "Y贡献",
        "生效策略", "策略版本", "计划时间窗开始", "计划时间窗结束", "初始序号", "最终序号", "释放状态",
    ]
    orders_by_id = {as_str(o["order_id"]): o for o in norm["orders"]}
    records = congestion["records"]
    rows = []
    for tid in congestion["current_full_order"]:
        r = records[tid]
        order = orders_by_id[r["order_id"]]
        rows.append({
            "任务编号": r["task_id"], "关联订单号": r["order_id"], "波次号": congestion["task_wave"][tid],
            "综合得分": r["score"],
            "U原始分": r["score_factors"]["U"], "P原始分": r["score_factors"]["P"],
            "B原始分": r["score_factors"]["B"], "D原始分": r["score_factors"]["D"], "Y原始分": r["score_factors"]["Y"],
            "U权重": r["weights"]["U"], "P权重": r["weights"]["P"], "B权重": r["weights"]["B"],
            "D权重": r["weights"]["D"], "Y权重": r["weights"]["Y"],
            "U贡献": r["score_breakdown"]["U"], "P贡献": r["score_breakdown"]["P"], "B贡献": r["score_breakdown"]["B"],
            "D贡献": r["score_breakdown"]["D"], "Y贡献": r["score_breakdown"]["Y"],
            "生效策略": strategy["name"], "策略版本": strategy["version"],
            "计划时间窗开始": r["start_at"], "计划时间窗结束": slot_end(r["start_at"], as_str(order["slot"])),
            "初始序号": r.get("initial_rank", ""), "最终序号": r.get("final_rank", ""),
            "释放状态": "HELD" if r["held"] else "RELEASABLE",
        })
    return "task_priority_rank", headers, rows


def _command_sheet(commands):
    headers = ["指令号", "类型", "事件ID", "触发/恢复原因", "影响范围", "调整后内容", "生效时间", "状态"]
    rows = []
    for c in commands:
        t = c["type"]
        scope, after = "", ""
        if t in ("HOLD", "RELEASE"):
            scope = f"{c.get('target_type')}:{c.get('target_id')}；任务:{';'.join(c.get('affected_tasks', []))}"
            after = ";".join(c.get("affected_tasks", []))
        elif t == "RERANK":
            after = f"{';'.join(c.get('before_order', []))} → {';'.join(c.get('after_order', []))}"
        elif t == "SPLIT":
            after = f"{c.get('source_wave_id')} → {';'.join(c.get('result_wave_ids', []))}"
        elif t == "MERGE":
            after = f"{';'.join(c.get('source_wave_ids', []))} → {c.get('result_wave_id')}"
        elif t == "REROUTE_WORKSTATION":
            scope = f"任务:{c.get('task_id')}；{c.get('from_workstation')}→{c.get('to_workstation')}"
            after = f"{c.get('from_target_location')} → {c.get('to_target_location')}"
        rows.append({
            "指令号": c["cmd_id"], "类型": t, "事件ID": c.get("event_id", ""), "触发/恢复原因": c.get("reason", ""),
            "影响范围": scope, "调整后内容": after, "生效时间": c.get("effective_at", ""), "状态": c.get("status", ""),
        })
    return "congestion_regulation_commands", headers, rows


def _regulation_sheet(log):
    headers = ["事件ID", "事件时间", "决策", "触发原因", "指令号列表", "前任务顺序", "后任务顺序", "前波次", "后波次"]
    rows = [{
        "事件ID": e["event_id"], "事件时间": e["event_time"], "决策": e["decision"], "触发原因": e["trigger_reason"],
        "指令号列表": e.get("command_ids", []), "前任务顺序": e["before"]["task_order"], "后任务顺序": e["after"]["task_order"],
        "前波次": e["before"]["wave_ids"], "后波次": e["after"]["wave_ids"],
    } for e in log]
    return "regulation_log", headers, rows


def _metrics_sheet(metrics):
    return "metrics", ["指标", "值"], [{"指标": k, "值": v} for k, v in metrics.items()]


def _validation_sheet(report, pre_split):
    headers = ["级别", "校验项", "说明"]
    rows = [{"级别": r["级别"], "校验项": r["校验项"], "说明": r["说明"]} for r in report]
    for u in pre_split["unassigned"]:
        rows.append({"级别": "WARN", "校验项": u["order_id"], "说明": u["reason"]})
    return "validation_report", headers, rows
