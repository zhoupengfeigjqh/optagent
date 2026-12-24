# -*- coding: utf-8 -*-
"""预测性维护默认参数、枚举与策略解析（唯一事实源）。

策略配置 sheet 可以覆盖 DEFAULT_STRATEGY 中的键；缺失项一律回退默认值。
"""
from __future__ import annotations

# ---- 枚举 -------------------------------------------------------------
ACTIONS = ["水平运行", "升降", "货叉伸缩", "待机"]
ACTION_ALIASES = {
    "水平": "水平运行",
    "水平行走": "水平运行",
    "升降运行": "升降",
    "货叉": "货叉伸缩",
    "待命": "待机",
    "空闲": "待机",
}
UNKNOWN_CONDITION = "未知工况"

METRICS = ["轴承温度", "绕组温度", "电流"]

FAULT_ACTIONS = {
    "轴承外圈磨损": "更换轴承并补充润滑脂",
    "轴承内圈磨损": "更换轴承并补充润滑脂",
    "滚动体磨损": "更换轴承并补充润滑脂",
    "保持架磨损": "更换轴承并补充润滑脂",
    "润滑失效": "补充或更换润滑脂并检查密封",
    "电机过载": "检查负载与供电、清理散热并复核额定工况",
    "不对中": "复核对中并紧固地脚螺栓",
    "无明显故障特征": "持续监测，按计划点检",
}

BEARING_FAULTS = {
    "BPFO": "轴承外圈磨损",
    "BPFI": "轴承内圈磨损",
    "BSF": "滚动体磨损",
    "FTF": "保持架磨损",
}

LEVEL_NORMAL = "正常"
LEVEL_L1 = "一级关注"
LEVEL_L2 = "二级预警"
LEVEL_L3 = "三级严重"
LEVEL_L4 = "四级紧急"
LEVEL_ORDER = [LEVEL_NORMAL, LEVEL_L1, LEVEL_L2, LEVEL_L3, LEVEL_L4]

# ---- 默认策略 ---------------------------------------------------------
DEFAULT_STRATEGY = {
    # 三源健康度权重（归一化前，内部按总权重缩放）
    "振动权重": 0.50,
    "温度权重": 0.25,
    "电流权重": 0.25,
    # 振动偏差分量：比值达到报警倍数记偏差 1.0
    "振动RMS报警倍数": 2.0,
    "振动峭度报警倍数": 2.0,
    "故障特征幅值报警倍数": 8.0,
    # 诊断：特征频率幅值相对基线达到该倍数即命中
    "故障诊断报警倍数": 2.0,
    # 基线取评估区间最早的 N 天（按天）
    "基线天数": 3,
    # 健康指数失效阈值
    "失效阈值HI": 25.0,
    # RUL 预警分级（天，用区间下限判定）
    "二级预警阈值_天": 30.0,
    "三级严重阈值_天": 10.0,
    "紧急阈值_天": 3.0,
    # 维护窗口
    "维护安全余量天数": 1.0,
    "维护窗口天数": 3.0,
    # RUL 外推上限（天）
    "RUL上限天数": 365,
    # 运行小时/周期折算采用的最近统计天数
    "日均统计天数": 7,
    # 设备默认限值（设备台账可逐台覆盖）
    "额定转速_rpm": 1500.0,
    "轴承滚珠数": 9.0,
    "轴承节径_mm": 40.0,
    "滚珠直径_mm": 8.0,
    "接触角_deg": 15.0,
    "额定电流_A": 10.0,
    "轴承温度上限_C": 80.0,
    "绕组温度上限_C": 120.0,
    "振动报警阈值_mm_s": 7.1,
}

# 策略配置 sheet 参数名 -> 内部键（兼容中英文写法）
STRATEGY_ALIASES = {
    "振动偏差权重": "振动权重",
    "温度偏差权重": "温度权重",
    "电流偏差权重": "电流权重",
    "预警阈值_二级": "二级预警阈值_天",
    "预警阈值_三级": "三级严重阈值_天",
    "紧急阈值": "紧急阈值_天",
    "维护提前天数": "维护安全余量天数",
    "失效阈值": "失效阈值HI",
    "RUL上限": "RUL上限天数",
    "RUL外推上限天数": "RUL上限天数",
    "基线天数": "基线天数",
    "轴承温度上限": "轴承温度上限_C",
    "绕组温度上限": "绕组温度上限_C",
    "额定电流": "额定电流_A",
    "振动报警阈值": "振动报警阈值_mm_s",
}

# 需要按数值解析的键（其余按字符串保留）
NUMERIC_KEYS = {
    "振动权重", "温度权重", "电流权重",
    "振动RMS报警倍数", "振动峭度报警倍数", "故障特征幅值报警倍数", "故障诊断报警倍数",
    "基线天数", "失效阈值HI", "二级预警阈值_天", "三级严重阈值_天", "紧急阈值_天",
    "维护安全余量天数", "维护窗口天数", "RUL上限天数", "日均统计天数",
    "额定转速_rpm", "轴承滚珠数", "轴承节径_mm", "滚珠直径_mm", "接触角_deg",
    "额定电流_A", "轴承温度上限_C", "绕组温度上限_C", "振动报警阈值_mm_s",
}

def as_str(v) -> str:
    if v is None:
        return ""
    return str(v).strip()


def as_float(v, default=None):
    if v is None:
        return default
    if isinstance(v, bool):
        return default
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip()
    if not s:
        return default
    try:
        return float(s)
    except ValueError:
        return default


def normalize_action(v: str) -> str:
    s = as_str(v)
    if not s:
        return UNKNOWN_CONDITION
    return ACTION_ALIASES.get(s, s)


def parse_strategy(rows: list[dict]) -> tuple[dict, list[dict]]:
    """解析策略配置 sheet（参数名/参数值两列），返回 (strategy, report)。"""
    strategy = dict(DEFAULT_STRATEGY)
    report = []
    for r in rows:
        name = as_str(r.get("参数名") or r.get("参数") or r.get("名称"))
        if not name:
            continue
        key = STRATEGY_ALIASES.get(name, name)
        if key not in NUMERIC_KEYS:
            report.append({"类型": "策略配置", "内容": f"未识别参数 {name}，已忽略"})
            continue
        raw = r.get("参数值") if "参数值" in r else r.get("值")
        val = as_float(raw)
        if val is None:
            report.append({"类型": "策略配置", "内容": f"参数 {name} 的值 {raw!r} 非数值，已回退默认"})
            continue
        if key in ("振动RMS报警倍数", "振动峭度报警倍数", "故障特征幅值报警倍数", "故障诊断报警倍数") and val <= 1.0:
            report.append({"类型": "策略配置", "内容": f"参数 {name}={val} 必须大于 1，已回退默认"})
            continue
        if key in ("振动权重", "温度权重", "电流权重") and val < 0:
            report.append({"类型": "策略配置", "内容": f"参数 {name}={val} 不得为负，已回退默认"})
            continue
        strategy[key] = val
    # 权重总和为 0 时回退默认权重
    if strategy["振动权重"] + strategy["温度权重"] + strategy["电流权重"] <= 0:
        for k in ("振动权重", "温度权重", "电流权重"):
            strategy[k] = DEFAULT_STRATEGY[k]
        report.append({"类型": "策略配置", "内容": "三源权重之和为 0，已回退默认权重"})
    return strategy, report
