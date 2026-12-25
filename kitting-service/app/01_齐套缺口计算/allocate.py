"""按计划开始日优先匹配库存。按托盘维护虚拟余额，不修改实物快照。"""
from collections import defaultdict

from common import CHILD, window_rows


def match_pool(row, pool):
    if not pool:
        return [], "无物料库存"
    for key in ("库存地点", "WBS号", "批次"):
        if key == "批次" and not row[key]:
            continue
        if not row[key]:
            raise ValueError(f"{row['订单号']} 缺少{key}")
        pool = [s for s in pool if s[key] == row[key]]
        if not pool:
            return [], key + "不符"
    return pool, "可用量不足"


def allocate(data, params):
    by_sku = defaultdict(list)
    balance = {}
    for s in data["库存"]:
        t, qty = s["托盘号"], s["库存数量"]
        if not t or t in balance or type(qty) is not int or qty < 0:
            raise ValueError(f"每托须有唯一编号且库存为非负整数：{t}")
        balance[t] = qty
        by_sku[s["物料号"]].append(s)

    summary, lines, picks = {}, [], []
    for row in window_rows(data["生产订单备料"], params):
        order, sku = row["订单号"], row[CHILD]
        demand, issued = row["需求数"], row["本次发料数"]
        if (row["单位"] != "件" or type(demand) is not int or
                type(issued) is not int or not 0 <= issued <= demand):
            raise ValueError(f"{order} 需求、发料数量或单位错误")
        need = gap = demand - issued
        pool, reason = match_pool(row, by_sku[sku])
        available = sum(balance[s["托盘号"]] for s in pool)
        # 同一订单可能要跨托盘取料。即使订单未齐套，也保留已分配的部分。
        for s in pool:
            t = s["托盘号"]
            take = min(gap, balance[t])
            if not take:
                continue
            balance[t] -= take
            gap -= take
            picks.append(dict(订单号=order, 物料=sku, 托盘号=t, 库位=s["库位"],
                              批次=s["批次"], WBS号=s["WBS号"], 分配数=take))
        lines.append(dict(订单号=order, 物料=sku, 需求数=demand, 本次发料数=issued,
                          待发数=need, 可用库存=available, 分配数=need-gap, 缺口数=gap,
                          原因=reason if gap else "", 批次=row["批次"],
                          WBS号=row["WBS号"], 库存地点=row["库存地点"]))
        item = summary.setdefault(order, dict(订单号=order, 计划开始日期=row["计划开始日期"],
                                              状态="齐套", 待发数=0, 分配数=0, 缺口数=0, 缺件说明=""))
        item["待发数"] += need
        item["分配数"] += need - gap
        item["缺口数"] += gap
        if gap:
            item["状态"] = "缺件"
            item["缺件说明"] = (item["缺件说明"] + f"，{sku} {gap}件 {reason}").lstrip("，")
    return {"订单汇总": list(summary.values()), "齐套缺口清单": lines, "预分配明细": picks}
