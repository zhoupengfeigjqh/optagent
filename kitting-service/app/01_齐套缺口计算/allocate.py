"""按计划开始日优先匹配库存。按托盘维护虚拟余额，不修改实物快照。"""
from collections import defaultdict
from datetime import datetime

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


def count(value, name):
    if type(value) is not int or value < 0:
        raise ValueError(f"{name}须为非负整数")
    return value


def net_demand(line):
    """实物进度只核销一次。原表需求投影为总需求减去已在制、已回库。"""
    total = count(line["原始需求数"], "原始需求数")
    back = count(line["已齐套回库数量"], "已齐套回库数量")
    picking = count(line["分拣在制数量"], "分拣在制数量")
    issued = count(line["累计实际已发数量"], "累计实际已发数量")
    if issued + back + picking > total:
        raise ValueError(f"{line['订单号']} 的实发、回库和在制数量超过需求")
    return total - back - picking, issued


def eligible(stock):
    """返回阻塞原因；补充模式不把未知状态视为可用。"""
    if stock["托盘业务类型"] != "原料托盘":
        return "非原料库存"
    if stock["库存状态"] != "可分配":
        return "库存状态：" + stock["库存状态"]
    if stock["托盘作业状态"] != "在库空闲":
        return "托盘状态：" + stock["托盘作业状态"]
    return ""


def snapshot(data, params):
    # 扩展模式下所有进度与预留都由本次请求的工作簿生成。
    if "作业快照" not in params:
        return data["生产订单备料"], data["库存"], {}
    snap = params["作业快照"]
    orders, stock = snap["订单进度"], snap["库存状态"]
    for name, rows in (("生产订单备料", orders), ("库存", stock)):
        base = data[name]
        if len(base) != len(rows) or any(
                any(row.get(k) != v for k, v in original.items())
                for original, row in zip(base, rows)):
            raise ValueError(f"作业快照与{name}不匹配，请核对批次及行序")
    lines, status, deadlines = {}, {}, {}
    for row in orders:
        oid = row["订单号"]
        key = (oid, row["订单行号"])
        if not key[1] or key in lines:
            raise ValueError(f"订单行号为空或重复：{key}")
        lines[key] = row
        if net_demand(row) != (row["需求数"], row["本次发料数"]):
            raise ValueError(f"{oid} 备料表与作业进度不一致")
        state = row["订单状态"]
        if state not in ("有效", "暂停", "取消", "完成") or status.setdefault(oid, state) != state:
            raise ValueError(f"{oid} 订单状态冲突或未知")
        times = tuple(row.get(k) for k in ("要求齐套完成时间", "出库窗口开始时间", "出库窗口结束时间"))
        if deadlines.setdefault(oid, times) != times:
            raise ValueError(f"{oid} 交期冲突")
        if any(times):
            if not all(times):
                raise ValueError(f"{oid} 时间窗口不完整")
            finish, begin, end = map(datetime.fromisoformat, times)
            if not finish <= begin < end:
                raise ValueError(f"{oid} 齐套截止时间或窗口无效")
    held, indexed = defaultdict(dict), {}
    for s in stock:
        ident = s["库存明细ID"]
        if not ident or ident in indexed or s["库存快照时间"] != snap["快照时间"]:
            raise ValueError("库存明细重复或快照时间不一致")
        indexed[ident] = s
        lock = count(s["锁定数量"], "锁定数量")
        free = count(s["可自由分配数量"], "可自由分配数量")
        if lock + free > s["库存数量"] or (free and eligible(s)):
            raise ValueError(f"{ident} 库存状态与自由量或锁定数量冲突")
    for detail in snap.get("预留明细", []):
        ident = detail["库存明细ID"]
        key = (detail["订单号"], detail["订单行号"])
        if ident not in indexed or key not in lines or key in held[ident]:
            raise ValueError("预留引用不存在或重复")
        s, row = indexed[ident], lines[key]
        if (s["物料号"] != row[CHILD] or not match_pool(row, [s])[0]
                or s["锁定订单号"] not in ("", key[0])):
            raise ValueError(f"{ident} 预留订单或物料不符")
        held[ident][key] = count(detail["占用数量"], "占用数量")
    for ident, amounts in held.items():
        if sum(amounts.values()) != indexed[ident]["锁定数量"]:
            raise ValueError(f"{ident} 预留明细与锁定数量不一致")
    return orders, stock, held


def allocate(data, params):
    orders, stock, reserved = snapshot(data, params)
    by_sku, balance, blocked = defaultdict(list), {}, {}
    # 预留单独记账。键为(订单号,行号)，单订单独占且没有行明细时按订单核销。
    held = {}
    for s in stock:
        t, qty = s["托盘号"], count(s["库存数量"], "库存数量")
        if not t or t in balance:
            raise ValueError(f"托盘号为空或重复：{t}")
        balance[t], held[t] = qty, {}
        if "作业快照" in params:
            blocked[t] = eligible(s)
            balance[t] = s["可自由分配数量"]
            if not blocked[t]:
                ident, owner = s["库存明细ID"], s["锁定订单号"]
                if ident in reserved:
                    held[t] = dict(reserved[ident])
                elif owner:
                    held[t][(owner, None)] = s["锁定数量"]
        by_sku[s["物料号"]].append(s)

    summary, lines, picks = {}, [], []
    for row in window_rows(orders, params):
        if row.get("订单状态", "有效") != "有效":
            continue
        order, sku = row["订单号"], row[CHILD]
        demand, issued = row["需求数"], row["本次发料数"]
        if (row["单位"] != "件" or type(demand) is not int or
                type(issued) is not int or not 0 <= issued <= demand):
            raise ValueError(f"{order} 需求、发料数量或单位错误")
        need = gap = demand - issued
        pool, reason = match_pool(row, by_sku[sku])
        keys = [(order, row.get("订单行号"))]
        if keys[0][1] is not None:
            keys.append((order, None))
        pallets = [s["托盘号"] for s in pool]
        available = sum(balance[t] + sum(held[t].get(k, 0) for k in keys) for t in pallets)
        if pool and not available:
            if all(blocked.get(t) for t in pallets):
                reason = "、".join(dict.fromkeys(blocked[t] for t in pallets))
            elif all(s.get("锁定数量", 0) == s["库存数量"] > 0 for s in pool):
                reason = "已锁定，无可用余额"

        # 先跨托盘用完本行预留，再使用自由量；部分满足也保留占用。
        used = defaultdict(int)
        for t in pallets:
            for key in keys:
                take = min(gap, held[t].get(key, 0))
                if take:
                    held[t][key] -= take
                    used[t] += take
                    gap -= take
        for s in pool:
            t = s["托盘号"]
            take = min(gap, balance[t])
            balance[t] -= take
            gap -= take
            amount = used[t] + take
            if amount:
                picks.append(dict(订单号=order, 物料=sku, 托盘号=t, 库位=s["库位"],
                                  批次=s["批次"], WBS号=s["WBS号"], 分配数=amount))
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
