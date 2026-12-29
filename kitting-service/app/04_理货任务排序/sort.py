"""拓扑排序、日期继承以及整托移位的离线回放。"""
from graphlib import CycleError, TopologicalSorter
from heapq import heappush, heappop
from datetime import timedelta


def _timed_schedule(tasks, graph, order, calendar):
    """倒推腾位截止时间。共享设备串行占用，独立设备按各自日历试排。"""
    latest = {k: calendar[k]["最晚"] for k in tasks}
    for key in reversed(order):
        for prev in graph[key]:
            latest[prev] = min(latest[prev], latest[key] - timedelta(seconds=tasks[prev]["搬运秒"]))
    busy, finish, results = {}, {}, []
    sorter = TopologicalSorter(graph)
    sorter.prepare()
    pending = set()
    while sorter.is_active():
        pending.update(sorter.get_ready())
        choices = []
        for key in pending:
            c = calendar[key]
            start = max([c["就绪"]] + [busy[r] for r in c["资源"] if r in busy]
                        + [finish[prev] for prev in graph[key]])
            slack = int((latest[key] - start).total_seconds())
            choices.append((slack, -tasks[key]["净节省秒"], key, start))
        slack, _, key, start = min(choices)
        if slack < 0:
            raise WindowConflict(f"{key} 无法在齐套截止前完成，需取消本次候选移位")
        t = tasks[key]
        finish[key] = start + timedelta(seconds=t["搬运秒"])
        for resource in calendar[key]["资源"]:
            busy[resource] = finish[key]
        prev = t["前置任务"]
        reason = (f"需 {prev} 先腾位" if prev else "无前置") + (
            f"，最早可执行 {start:%Y-%m-%d %H:%M:%S}，最晚开工 {latest[key]:%Y-%m-%d %H:%M:%S}"
            f"，松弛 {slack} 秒，同值按净节省降序、任务号升序")
        row = dict(执行顺序=len(results)+1, 优先级=f"P{len(results)+1}", 任务号=key, 物料=t["物料"],
                   源库位=t["源库位"], 目标库位=t["目标库位"], 前置任务=prev, 排序依据=reason)
        results.append({**row, **t})
        pending.remove(key)
        sorter.done(key)
    return {"执行清单": results}


class WindowConflict(ValueError):
    """候选任务使资源日历不可行，可改选其他候选。"""


def schedule(data):
    tasks = {t["任务号"]: t for t in data["理货任务"]}
    if len(tasks) != len(data["理货任务"]):
        raise ValueError("重复任务")
    graph = {}
    for key, t in tasks.items():
        prev = t["前置任务"]
        if prev and prev not in tasks:
            raise ValueError(f"{key} 缺少前置任务 {prev}")
        graph[key] = [prev] if prev else []

    # 逆拓扑传播，把下游更早的日期传给需要提前腾空库位的任务。
    due = {key: t["最早开工日"] for key, t in tasks.items()}
    inherited_from = {}
    try:
        order = list(TopologicalSorter(graph).static_order())
    except CycleError as exc:
        raise ValueError("循环依赖，无法执行") from exc
    calendar = getattr(data["理货任务"], "calendar", None)
    if calendar:
        return _timed_schedule(tasks, graph, order, calendar)
    for key in reversed(order):
        for prev in graph[key]:
            if due[key] < due[prev]:
                due[prev] = due[key]
                inherited_from[prev] = key
    levels = {day: f"P{i}" for i, day in enumerate(sorted(set(due.values())), 1)}

    # 只有前置任务已经完成的动作才能进入优先队列。
    sorter = TopologicalSorter(graph)
    sorter.prepare()
    queue, results = [], []
    while sorter.is_active():
        for key in sorter.get_ready():
            heappush(queue, (due[key], -tasks[key]["净节省秒"], key))
        day, _, key = heappop(queue)
        t = tasks[key]
        prev = t["前置任务"]
        reason = (f"需 {prev} 先腾位" if prev else "无前置") + "，"
        if key in inherited_from:
            reason += f"为 {inherited_from[key]} 腾位，优先日期 {day}"
        else:
            reason += f"最早开工日 {day}"
        if any(other_day == day for other_day, _, _ in queue):
            reason += f"，同日按净节省降序、任务号升序（本项 {t['净节省秒']} 秒）"
        row = dict(执行顺序=len(results)+1, 优先级=levels[day], 任务号=key, 物料=t["物料"],
                   源库位=t["源库位"], 目标库位=t["目标库位"], 前置任务=prev, 排序依据=reason)
        results.append({**row, **t})
        sorter.done(key)
    return {"执行清单": results}


def replay(data, rows):
    """从原始快照开始回放，独立检查排序后的每一步是否可行。"""
    stock = {s["库位"]: s for s in data["库存"]}
    slots = {s["库位"]: s for s in data["模拟库位"]}
    expected = {t["任务号"]: t for t in data["理货任务"]}
    if len(rows) != len(expected):
        raise ValueError("任务数量不一致")
    done, log = set(), []
    for i, t in enumerate(rows, 1):
        key, src, dest = t["任务号"], t["源库位"], t["目标库位"]
        prev = t["前置任务"]
        if (key not in expected or key in done or i != t["执行顺序"] or
                (prev and prev not in done) or any(t[k] != v for k, v in expected[key].items())):
            raise ValueError(f"{key} 任务内容或依赖错误")
        item, slot = stock.get(src), slots.get(dest)
        if (not item or not slot or dest in stock or slot["状态"] != "可用" or
                slot["容量件"] < t["数量"] or slot["库存地点"] != t["库存地点"] or
                item["物料号"] != t["物料"] or item["库存数量"] != t["数量"] or
                any(item[k] != t[k] for k in ("库存地点", "托盘号", "批次", "箱号", "WBS号"))):
            raise ValueError(f"{key} 托盘或库位校验失败")
        stock[dest] = stock.pop(src)
        done.add(key)
        log.append(dict(顺序=i, 任务号=key, 托盘号=t["托盘号"], 本次腾空=src,
                        本次占用=dest, 回放结果="符合模拟约束"))
    return log
