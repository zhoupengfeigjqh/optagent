"""整托移位。默认兼容原始模拟坐标，现场快照按可达路线与托次工时比较。"""
from collections import defaultdict
from datetime import datetime, timedelta
from importlib import import_module
from common import STAGES

sorting = import_module(STAGES[3] + ".sort")


class MoveList(list):
    """本次排序使用的工时，与对外交付的18列任务字典分离。"""
    def __init__(self, rows=()):
        super().__init__(rows)
        self.calendar = {}


def prepare_site(snap):
    """一条路线对应一个原托库位。不可达或没有明确设备状态的路线禁止移位。"""
    if not snap["库位路线"]:
        return {}
    now = datetime.fromisoformat(snap["快照时间"])
    resources = {r["资源编号"]: r for r in snap["作业资源"]}
    routes = {r["库位编号"]: r for r in snap["库位路线"]}
    if len(routes) != len(snap["库位路线"]) or len(resources) != len(snap["作业资源"]):
        raise ValueError("资源编号或库位路线重复")
    for loc, row in list(routes.items()):
        ids = tuple(row[k] for k in ("堆垛机编号", "接驳口编号", "可达工位编号"))
        if (row["启用状态"] is not True or any(x not in resources for x in ids)
                or any(resources[x]["运行状态"] not in ("空闲", "忙碌")
                       or resources[x]["接驳状态"] != "就绪"
                       or resources[x].get("工位容量", 1) <= 0
                       or resources[x]["更新时间"] != snap["快照时间"]
                       for x in ids)):
            del routes[loc]
            continue
        if any(type(row[k]) is not int or row[k] < 0
               for k in ("取托秒", "余料回库秒", "移位行走秒", "容量上限")):
            raise ValueError("路线工时与容量必须为非负整数")
        if any(not resources[x].get("最早可用时间") for x in ids):
            del routes[loc]
            continue
        opens = [datetime.fromisoformat(resources[x]["最早可用时间"]) for x in ids]
        if any(resources[x]["运行状态"] == "忙碌" and when <= now for x, when in zip(ids, opens)):
            del routes[loc]
            continue
        ready = max([now] + opens)
        routes[loc] = {**row, "资源": ids, "就绪": ready}
    return routes


def time_limits(snap):
    limits, durations = {}, {}
    for r in snap["订单进度"]:
        if r.get("要求齐套完成时间"):
            if r["订单号"] in limits and r["后续作业秒"] != durations[r["订单号"]]:
                raise ValueError("同一订单的后续作业秒须一致")
            durations[r["订单号"]] = r["后续作业秒"]
            deadline = datetime.fromisoformat(r["要求齐套完成时间"])
            buffer = snap["安全缓冲秒"]
            work = r["后续作业秒"]
            if any(type(v) is not int or v < 0 for v in (buffer, work)):
                raise ValueError("作业秒和安全缓冲秒必须为非负整数")
            limits[r["订单号"]] = deadline - timedelta(seconds=work + buffer)
    return limits


def plan(data, params):
    slots = {s["库位"]: s for s in data["模拟库位"]}
    if len(slots) != len(data["模拟库位"]):
        raise ValueError("模拟库位编号重复")
    pos = {k: s["坐标"] for k, s in slots.items()}
    snap = params.get("作业快照")
    site = prepare_site(snap) if snap is not None else {}
    limits = time_limits(snap) if snap is not None else {}
    state = {s["托盘号"]: s for s in snap["库存状态"]} if snap is not None else {}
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
        if snap is not None:
            # 仅对可标定的路线计增量，缺失工时的托盘原位保留，不承诺取托。
            return sum(site[locations[t]]["取托秒"] + site[locations[t]]["余料回库秒"]
                       for t in pallets if locations[t] in site)
        far = max((pos[locations[t]] for t in pallets), default=0)
        return 2 * params["每格秒"] * far + params["每站拣选秒"] * len(pallets)

    def timing(t, destination, cost):
        route = site[destination]
        if any(o not in limits for o in visits[t]):
            return None
        latest = min(limits[o] for o in visits[t]) - timedelta(seconds=cost)
        return dict(资源=route["资源"], 就绪=route["就绪"], 最晚=latest)

    def candidates():
        seen = set()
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
                    if not anchors or slots[src]["状态"] != "可用":
                        continue
                    if snap is not None:
                        rec = state[t]
                        if (src not in site or rec["锁定数量"] or rec["托盘作业状态"] != "在库空闲"
                                or rec["库存状态"] != "可分配" or rec["托盘业务类型"] != "原料托盘"
                                or rec["可自由分配数量"] != rec["库存数量"]
                                or item["库存数量"] > site[src]["容量上限"]):
                            continue
                    for dest, slot in slots.items():
                        if (dest in occupied or slot["状态"] != "可用" or
                                slot["库存地点"] != item["库存地点"] or slot["容量件"] < item["库存数量"]):
                            continue
                        if (t, dest) in seen:
                            continue
                        if snap is None:
                            if not any(abs(pos[src]-x) > 1 and abs(pos[dest]-x) == 1 for x in anchors):
                                continue
                            cost = 2 * params["每格秒"] * max(pos[src], pos[dest]) + params["整托装卸秒"]
                        else:
                            if (dest not in site or site[src]["资源"] != site[dest]["资源"]
                                    or site[src]["巷道号"] != site[dest]["巷道号"]
                                    or slot["库存地点"] != site[dest]["库存地点"]
                                    or site[src]["库存地点"] != item["库存地点"]
                                    or site[dest]["容量上限"] < item["库存数量"]):
                                continue
                            cost = (site[src]["移位行走秒"] + site[dest]["移位行走秒"]
                                    + params["整托装卸秒"])
                            window = timing(t, dest, cost)
                            if window is None or window["就绪"] > window["最晚"]:
                                continue
                        seen.add((t, dest))
                        trial = {**layout, t: dest}
                        saved = sum(seconds(o, layout) - seconds(o, trial) for o in visits[t])
                        yield dict(物料=sku, 批次=item["批次"], WBS号=item["WBS号"],
                                   库存地点=item["库存地点"], 源库位=src, 目标库位=dest,
                                   理货动作="整托移位", 数量=item["库存数量"], 箱号=item["箱号"], 托盘号=t,
                                   专用件组合=pair["专用件组合"], 前置任务=released.get(dest, ""),
                                   最早开工日=min(dates[o] for o in visits[t]), 拣选节省秒=saved,
                                   搬运秒=cost, 净节省秒=saved-cost, 关联订单="、".join(visits[t]))

    original = layout.copy()
    moved, released, tasks, history = set(), {}, MoveList(), []
    for n in range(1, params["最多移托"] + 1):
        choices = sorted(candidates(), key=lambda c: (-c["净节省秒"], c["托盘号"], c["目标库位"]))
        task_id = f"T{n:03}"
        best = None
        for candidate in choices:
            action = "下一轮重算"
            if candidate["净节省秒"] <= 0:
                action = "收益不足"
            elif best is None:
                trial = MoveList(tasks)
                trial.append({"任务号": task_id, **candidate})
                if snap is not None:
                    trial.calendar = {**tasks.calendar, task_id: timing(
                        candidate["托盘号"], candidate["目标库位"], candidate["搬运秒"])}
                try:
                    if snap is not None:
                        sorting.schedule({"理货任务": trial})
                except sorting.WindowConflict:
                    action = "资源冲突或可能错窗"
                else:
                    tasks, best, action = trial, candidate, "选中"
            history.append(dict(轮次=n, 物料=candidate["物料"], 源库位=candidate["源库位"],
                                目标库位=candidate["目标库位"], 净节省秒=candidate["净节省秒"], 处理=action))
        if best is None:
            break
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
