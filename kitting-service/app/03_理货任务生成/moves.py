"""模拟单巷道整托移位。每轮只执行净收益最高的正收益动作。"""
from collections import defaultdict


def plan(data, params):
    slots = {s["库位"]: s for s in data["模拟库位"]}
    if len(slots) != len(data["模拟库位"]):
        raise ValueError("模拟库位编号重复")
    pos = {k: s["坐标"] for k, s in slots.items()}
    layout, occupied, stock = {}, set(), defaultdict(list)
    for s in data["库存"]:
        loc, t = s["库位"], s["托盘号"]
        if (loc not in slots or loc in occupied or t in layout or
                slots[loc]["库存地点"] != s["库存地点"] or slots[loc]["容量件"] < s["库存数量"]):
            raise ValueError(f"初始库位、托盘或容量异常：{loc}")
        layout[t] = loc
        occupied.add(loc)
        stock[s["物料号"]].append(s)

    # 一个订单只到访同一个托盘一次。按整张单计算，避免多组共现重复计入收益。
    dates = {o["订单号"]: o["计划开始日期"] for o in data["订单汇总"] if o["状态"] == "齐套"}
    routes = {o: {} for o in dates}
    for pick in data["预分配明细"]:
        if pick["订单号"] in routes:
            routes[pick["订单号"]][pick["托盘号"]] = None
    visits = defaultdict(list)
    for order, pallets in routes.items():
        for t in pallets:
            visits[t].append(order)

    def seconds(order, locations):
        pallets = routes[order]
        far = max((pos[locations[t]] for t in pallets), default=0)
        return 2 * params["每格秒"] * far + params["每站拣选秒"] * len(pallets)

    def candidates():
        for pair in data["共现关系"]:
            if pair["进入理货"] != "是":
                continue
            a, b = pair["物料甲"], pair["物料乙"]
            for sku, partner in ((a, b), (b, a)):
                for item in stock[sku]:
                    t = item["托盘号"]
                    if t in moved or not visits[t]:
                        continue
                    # 只找有实际共同拣选需求的另一托，不能跨仓库。
                    anchors = {pos[layout[m["托盘号"]]] for m in stock[partner]
                               if m["库存地点"] == item["库存地点"]
                               and any(m["托盘号"] in routes[o] for o in visits[t])}
                    src = layout[t]
                    for dest, slot in slots.items():
                        if (dest in occupied or slot["状态"] != "可用" or
                                slot["库存地点"] != item["库存地点"] or slot["容量件"] < item["库存数量"]):
                            continue
                        if not any(abs(pos[src]-x) > 1 and abs(pos[dest]-x) == 1 for x in anchors):
                            continue
                        trial = {**layout, t: dest}
                        saved = sum(seconds(o, layout) - seconds(o, trial) for o in visits[t])
                        cost = 2 * params["每格秒"] * max(pos[src], pos[dest]) + params["整托装卸秒"]
                        yield dict(物料=sku, 批次=item["批次"], WBS号=item["WBS号"],
                                   库存地点=item["库存地点"], 源库位=src, 目标库位=dest,
                                   理货动作="整托移位", 数量=item["库存数量"], 箱号=item["箱号"], 托盘号=t,
                                   专用件组合=pair["专用件组合"], 前置任务=released.get(dest, ""),
                                   最早开工日=min(dates[o] for o in visits[t]), 拣选节省秒=saved,
                                   搬运秒=cost, 净节省秒=saved-cost, 关联订单="、".join(visits[t]))

    original = layout.copy()
    moved, released, tasks, history = set(), {}, [], []
    for n in range(1, params["最多移托"] + 1):
        choices = sorted(candidates(), key=lambda c: (-c["净节省秒"], c["托盘号"]))
        for i, c in enumerate(choices):
            action = "收益不足" if c["净节省秒"] <= 0 else "选中" if i == 0 else "下一轮重算"
            history.append(dict(轮次=n, 物料=c["物料"], 源库位=c["源库位"], 目标库位=c["目标库位"],
                                净节省秒=c["净节省秒"], 处理=action))
        if not choices or choices[0]["净节省秒"] <= 0:
            break
        best = choices[0]
        task_id = f"T{n:03}"
        tasks.append({"任务号": task_id, **best})
        src, dest, t = best["源库位"], best["目标库位"], best["托盘号"]
        occupied.remove(src)
        occupied.add(dest)
        released[src] = task_id  # 后续使用此位置的任务必须等当前任务完成。
        layout[t] = dest
        moved.add(t)

    details = [dict(订单号=o, 托盘号="、".join(routes[o]), 原拣选秒=seconds(o, original),
                    调整后秒=seconds(o, layout)) for o in routes]
    before = sum(r["原拣选秒"] for r in details)
    after = sum(r["调整后秒"] for r in details)
    cost = sum(t["搬运秒"] for t in tasks)
    comparison = [dict(方案=name, 订单数=len(routes), 拣选秒=pick, 理货秒=move,
                       总秒=pick+move, 净节省秒=before-pick-move)
                  for name, pick, move in [("不理货", before, 0), ("建议方案", after, cost)]]
    return {"理货任务": tasks, "成本对比": comparison, "逐单拣选": details, "候选评估": history}
