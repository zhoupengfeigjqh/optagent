"""按专用件构建订单集合，交集大小就是同单共现频次。"""
from collections import defaultdict
from itertools import combinations

from common import CHILD, FLAG, window_rows


def pairs(data, params):
    flags, orders, missing = {}, {}, {}
    index = defaultdict(set)
    for s in data["库存"]:
        sku, flag = s["物料号"], s[FLAG]
        if flag not in ("公用件", "专用件") or flags.setdefault(sku, flag) != flag:
            raise ValueError(f"{sku} 的专用/公用件标识不一致")
    # 保留原始同单需求（包括缺件单），不把已停用的订单计入分母。
    active = {r["订单号"] for r in params.get("作业快照", {}).get("订单进度", [])
              if r["订单状态"] == "有效"}
    for row in window_rows(data["生产订单备料"], params):
        if "作业快照" in params and row["订单号"] not in active:
            continue
        sku, order = row[CHILD], row["订单号"]
        orders[order] = None
        if sku not in flags:
            missing[sku] = dict(物料=sku, 处理="未纳入专用件统计")
        elif flags[sku] == "专用件":
            index[sku].add(order)

    rank = {order: i for i, order in enumerate(orders)}
    result = []
    for a, b in combinations(sorted(index), 2):
        x, y = index[a], index[b]
        common = x & y
        n = len(common)
        if not n:
            continue
        lift = n * len(orders) / (len(x) * len(y))
        # 缺件订单也反映原始需求。实际理货时再筛选能齐套的订单。
        result.append(dict(专用件组合=f"{a}+{b}", 物料甲=a, 物料乙=b, 共现频次=n,
                           甲订单数=len(x), 乙订单数=len(y), 总订单数=len(orders),
                           支持度=n/len(orders), 提升度=lift,
                           进入理货="是" if n >= params["最少共现"] and lift > 1 else "否",
                           订单号="、".join(sorted(common, key=rank.get))))
    result.sort(key=lambda r: (-r["共现频次"], r["专用件组合"]))
    return {"共现关系": result, "标识缺失": list(missing.values())}
