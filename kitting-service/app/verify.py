"""运行时业务校验。只对原始模拟订单使用固定手算答案。"""
from importlib import import_module
from collections import Counter

from common import STAGES, FLAG

sample = import_module(STAGES[0] + ".sample").sample
pairs = import_module(STAGES[1] + ".pairs").pairs
plan = import_module(STAGES[2] + ".moves").plan
sorting = import_module(STAGES[3] + ".sort")


def verify(raw, p, a, b, c, d, c_input, d_input):
    checks = []

    def check(label, ok):
        if not ok:
            raise ValueError("校验失败：" + label)
        checks.append(label)

    check("需求守恒且分配量不超过可用库存", all(
        r["需求数"] == r["本次发料数"] + r["分配数"] + r["缺口数"]
        and 0 <= r["分配数"] <= r["可用库存"] and r["缺口数"] >= 0
        for r in a["齐套缺口清单"]))
    by_pallet, by_order = Counter(), Counter()
    for r in a["预分配明细"]:
        by_pallet[r["托盘号"]] += r["分配数"]
        by_order[r["订单号"]] += r["分配数"]
    check("逐托没有超分，逐单分配量一致",
          all(by_pallet[s["托盘号"]] <= s["库存数量"] for s in raw["库存"])
          and all(by_order[o["订单号"]] == o["分配数"] for o in a["订单汇总"]))
    duplicated = {**raw, "生产订单备料": raw["生产订单备料"] * 2}
    dedicated = {s["物料号"] for s in raw["库存"] if s[FLAG] == "专用件"}
    check("仅统计专用件，同单重复行不增加频次",
          [r["共现频次"] for r in pairs(duplicated, p)["共现关系"]] == [r["共现频次"] for r in b["共现关系"]]
          and all({r["物料甲"], r["物料乙"]} <= dedicated for r in b["共现关系"]))
    ready = {r["订单号"] for r in a["订单汇总"] if r["状态"] == "齐套"}
    check("每次理货均有正收益，关联订单都已齐套", all(
        t["净节省秒"] > 0 and set(t["关联订单"].split("、")) <= ready for t in c["理货任务"]))
    check("逐步回放核对托盘、依赖、空位和容量",
          sorting.replay(d_input, d["执行清单"]) == d["回放记录"])
    base, after = c["成本对比"]
    check("逐单拣选与逐托搬运成本可核对",
          sum(r["原拣选秒"] for r in c["逐单拣选"]) == base["总秒"]
          and sum(r["调整后秒"] for r in c["逐单拣选"]) + sum(t["搬运秒"] for t in d["执行清单"]) == after["总秒"]
          and sum(r["净节省秒"] for r in c["理货任务"]) == base["总秒"] - after["总秒"])
    expensive = plan(c_input, {**p, "整托装卸秒": base["总秒"] + 1})
    check("装卸成本过高时不搬运，空清单正常排序", not sorting.schedule(expensive)["执行清单"])
    first = dict(任务号="X", 前置任务="Y", 最早开工日="2027-01-01")
    for tasks, error in [([first], "缺少前置任务"), ([first, dict(first, 任务号="Y", 前置任务="X")], "循环依赖")]:
        try:
            sorting.schedule({"理货任务": tasks})
        except ValueError as exc:
            if error not in str(exc):
                raise
        else:
            raise ValueError("错误依赖没有被拦截")
    checks.append("拒绝缺失前置任务和循环依赖")

    if "作业快照" not in p and raw == sample() and p["天数"] == 7 and p["起始日"] == "2027-01-01":
        check("窗口排除 O022，O001 的 A 待发 1 件", len(a["订单汇总"]) == 21 and "O022" not in by_order
              and any(r["订单号"] == "O001" and r["物料"] == "A" and r["待发数"] == 1 for r in a["齐套缺口清单"]))
        missing = [(r["订单号"], r["物料"], r["缺口数"], r["原因"]) for r in a["齐套缺口清单"] if r["缺口数"]]
        check("18 单齐套，4 条缺口及原因与手算一致", len(ready) == 18 and missing == [
            ("O019", "G", 2, "WBS号不符"), ("O019", "H", 2, "WBS号不符"),
            ("O020", "D", 2, "批次不符"), ("O021", "A", 2, "可用量不足")])
        check("六组共现频次及 A+B 提升度与手算一致",
              {r["专用件组合"]: r["共现频次"] for r in b["共现关系"]} ==
              {"A+B": 6, "C+D": 6, "E+F": 4, "G+H": 4, "A+C": 2, "B+C": 1}
              and next(r["提升度"] for r in b["共现关系"] if r["专用件组合"] == "A+B") == 3)
    return checks
