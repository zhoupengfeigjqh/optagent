"""重建固定样例。最后四单依次覆盖 WBS、批次、数量和日期窗口边界。"""
from common import CHILD, FLAG


def sample():
    orders, stock = [], []

    def add(number, day, parts, project="P1", batch="B01"):
        for sku in parts + "K":
            common = sku == "K"
            issued = int(number == 1 and sku == "A")
            orders.append({
                "订单号": f"O{number:03}", "计划开始日期": f"2027-01-{day:02}",
                "母件物料": "M-" + parts, CHILD: sku, "单位": "件",
                "需求数": 1 if common else 4 if (number, sku) == (21, "A") else 2,
                "本次发料数": issued, "库存地点": "WH01", "批次": batch if sku == "D" else "B01",
                "WBS号": "公共" if common else project,
                "发料备注": "已发 1 件" if issued else "通用紧固件" if common else "按项目领料",
            })

    for i in range(1, 7):
        add(i, 3 if i < 4 else 5, "ABC" if i == 6 else "AB")
    for i in range(7, 12):
        add(i, 2 if i < 10 else 6, "CD")
    for i in range(12, 16):
        add(i, 4 if i < 14 else 6, "EF")
    for i in range(16, 19):
        add(i, 1, "GH", "P2")
    add(19, 7, "GH")
    add(20, 7, "CD", batch="B02")
    add(21, 7, "AC")
    add(22, 8, "AB")

    for sku, pos, qty in [("A", 4, 13), ("B", 12, 18), ("C", 11, 21),
                          ("D", 22, 16), ("E", 21, 12), ("F", 34, 14),
                          ("G", 7, 12), ("H", 18, 10), ("K", 1, 30)]:
        stock.append({
            "物料号": sku, "批次": "B01", "库存数量": qty,
            "WBS号": "P2" if sku in "GH" else "公共" if sku == "K" else "P1",
            "库存地点": "WH01", "库位": f"L{pos:02}", "箱号": "BX-" + sku,
            "托盘号": "PL-" + sku, FLAG: "公用件" if sku == "K" else "专用件",
        })
    return {"生产订单备料": orders, "库存": stock}
