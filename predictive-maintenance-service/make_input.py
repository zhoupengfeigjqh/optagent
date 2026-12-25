# -*- coding: utf-8 -*-
"""生成“最小走查”输入工作簿（一个文件，多 sheet，含合成传感器数据）。

两台立库堆垛机驱动电机（30 天）：
- CJ-01：第 4 天起轴承外圈磨损逐步加重，伴随温升与电流上升 -> 应命中轴承外圈磨损与预警；
- CJ-02：健康对照 -> 应判正常。
文件生成后即固定随机种子，重复生成结果一致。
"""
from __future__ import annotations

from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

FS = 2048
N_SAMPLES = 1024
DAYS = 30
START_DATE = datetime(2025, 6, 1)
RPM = 1480.0
Z_BALLS = 9.0
PITCH_D = 40.0
BALL_D = 8.0
CONTACT_DEG = 15.0


def _bearing_freqs() -> dict:
    import math

    fr = RPM / 60.0
    ratio = (BALL_D / PITCH_D) * math.cos(math.radians(CONTACT_DEG))
    return {
        "fr": fr,
        "BPFO": Z_BALLS / 2.0 * fr * (1.0 - ratio),
        "BPFI": Z_BALLS / 2.0 * fr * (1.0 + ratio),
        "BSF": PITCH_D / (2.0 * BALL_D) * fr * (1.0 - ratio * ratio),
        "FTF": fr / 2.0 * (1.0 - ratio),
    }


def _synthesize_window(seed: int, severity: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """severity ∈ [0,1]：0 健康，1 严重退化。

    外圈故障建模为 600Hz 结构共振受 BPFO 周期冲击调幅，包络谱在 BPFO 处出现特征峰。
    """
    rng = np.random.default_rng(seed)
    freqs = _bearing_freqs()
    n = N_SAMPLES
    t = np.arange(n, dtype=float) / FS
    base = rng.normal(0.0, 0.008, size=(3, n))
    shaft = 0.004 * np.sin(2.0 * np.pi * freqs["fr"] * t + 0.4)
    amp = 0.01 + 0.05 * severity
    impact = (0.5 + 0.5 * np.cos(2.0 * np.pi * freqs["BPFO"] * t)) ** 2
    fault = amp * impact * np.sin(2.0 * np.pi * 600.0 * t)
    noise_scale = 1.0 + 0.30 * severity
    x = base[0] * noise_scale + shaft + fault
    y = base[1] * noise_scale + 0.8 * shaft + 0.6 * fault
    z = base[2] * noise_scale * 0.8 + 0.3 * shaft
    return x, y, z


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


def severity_of_day(day_idx: int, degrade: bool) -> float:
    """前 3 天健康基线；第 4 天起线性退化（从 0.25 到 1.0），便于三路模型拟合收敛。"""
    if not degrade or day_idx < 3:
        return 0.0
    return min(1.0, 0.25 + 0.75 * (day_idx - 3) / (DAYS - 4))


def build(path: str) -> None:
    wb = Workbook()
    wb.remove(wb.active)

    devices = [
        ("CJ-01", "1号堆垛机驱动电机", True),
        ("CJ-02", "2号堆垛机驱动电机", False),
    ]

    _write_sheet(
        wb, "设备台账",
        [
            "设备编号", "设备名称", "额定转速_rpm", "轴承滚珠数", "轴承节径_mm", "滚珠直径_mm",
            "接触角_deg", "额定电流_A", "轴承温度上限_C", "绕组温度上限_C", "振动报警阈值_mm_s", "失效阈值HI",
        ],
        [
            [did, name, RPM, Z_BALLS, PITCH_D, BALL_D, CONTACT_DEG, 10.0, 80.0, 120.0, 7.1, 25.0]
            for did, name, _ in devices
        ],
    )

    sensor_rows = []
    vib_rows = []
    tele_rows = []
    label_rows = []
    for did, _name, degrade in devices:
        sensor_rows.extend([
            [f"{did}-V01", did, "振动", "驱动端轴承", FS, "m/s2"],
            [f"{did}-T01", did, "温度", "驱动端轴承", "", "℃"],
            [f"{did}-T02", did, "温度", "电机绕组", "", "℃"],
            [f"{did}-I01", did, "电流", "驱动回路", "", "A"],
        ])
        for day_idx in range(DAYS):
            d = START_DATE + timedelta(days=day_idx)
            s = severity_of_day(day_idx, degrade)
            seed = 100000 + (0 if did == "CJ-01" else 5000) + day_idx * 10
            x, y, z = _synthesize_window(seed, s)
            win_id = f"{did}-D{day_idx + 1:02d}"
            ts = d + timedelta(hours=9, minutes=30)
            ts_str = ts.strftime("%Y-%m-%d %H:%M:%S")
            for i in range(N_SAMPLES):
                vib_rows.append([
                    win_id, did, f"{did}-V01", FS, ts_str, i,
                    round(float(x[i]), 5), round(float(y[i]), 5), round(float(z[i]), 5),
                ])
            # 温度/电流：每天 2 个点
            bearing_temp = 45.0 + 20.0 * s
            winding_temp = 55.0 + 22.0 * s
            current = 6.0 + 2.5 * s
            for hh, mm in ((9, 0), (15, 0)):
                t_str = (d + timedelta(hours=hh, minutes=mm)).strftime("%Y-%m-%d %H:%M:%S")
                tele_rows.append([t_str, did, f"{did}-T01", "轴承温度", round(bearing_temp, 2)])
                tele_rows.append([t_str, did, f"{did}-T02", "绕组温度", round(winding_temp, 2)])
                tele_rows.append([t_str, did, f"{did}-I01", "电流", round(current, 2)])
            # 工况标签
            segments = [
                ((8, 0), (10, 0), "水平运行", "中"),
                ((10, 0), (10, 30), "待机", "低"),
                ((10, 30), (12, 0), "升降", "中"),
                ((12, 0), (13, 0), "待机", "低"),
                ((13, 0), (15, 0), "水平运行", "中"),
                ((15, 0), (17, 0), "货叉伸缩", "高"),
            ]
            for (sh, sm), (eh, em), action, load in segments:
                start = (d + timedelta(hours=sh, minutes=sm)).strftime("%Y-%m-%d %H:%M:%S")
                end = (d + timedelta(hours=eh, minutes=em)).strftime("%Y-%m-%d %H:%M:%S")
                label_rows.append([start, end, did, action, load])

    _write_sheet(
        wb, "传感器清单",
        ["传感器编号", "设备编号", "类型", "测点位置", "采样率Hz", "单位"],
        sensor_rows,
    )
    _write_sheet(
        wb, "振动波形",
        ["窗口编号", "设备编号", "传感器编号", "采样率Hz", "起始时间", "采样序号", "X", "Y", "Z"],
        vib_rows,
    )
    _write_sheet(wb, "温度电流", ["时间", "设备编号", "传感器编号", "指标", "数值"], tele_rows)
    _write_sheet(wb, "工况标签", ["开始时间", "结束时间", "设备编号", "动作", "负载档位"], label_rows)

    schedule_rows = []
    for offset in range(0, 90):
        d = START_DATE + timedelta(days=offset)
        is_peak = d.weekday() in (1, 3)  # 周二、周四为生产高峰
        schedule_rows.append([d.strftime("%Y-%m-%d"), "是" if is_peak else "否"])
    _write_sheet(wb, "生产排班", ["日期", "是否高峰"], schedule_rows)

    strategy_rows = [
        ["振动权重", 0.50], ["温度权重", 0.25], ["电流权重", 0.25],
        ["振动RMS报警倍数", 2.0], ["振动峭度报警倍数", 2.0], ["故障特征幅值报警倍数", 8.0],
        ["故障诊断报警倍数", 2.0], ["基线天数", 3], ["失效阈值HI", 25.0],
        ["二级预警阈值_天", 30.0], ["三级严重阈值_天", 10.0], ["紧急阈值_天", 3.0],
        ["维护安全余量天数", 1.0], ["维护窗口天数", 3.0], ["RUL上限天数", 365],
        ["日均统计天数", 7],
    ]
    _write_sheet(wb, "策略配置", ["参数名", "参数值"], strategy_rows)

    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    wb.save(str(target))


if __name__ == "__main__":
    out = Path(__file__).resolve().parent / "data/input/预测性维护_输入_最小走查.xlsx"
    build(str(out))
    print(f"已生成 {out}")
