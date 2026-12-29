"""校验原版及双表扩展模板。每次调用在内存中生成独立的业务数据。"""
import re
from datetime import date, datetime
from importlib import import_module
from io import BytesIO
from zipfile import ZipFile

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from common import settings, STAGES
from file_space import download
from services import calculate
from excel_io import read_book, HEADERS, ROUTE_EXTRA

_rules = import_module(STAGES[0] + ".allocate")
net_demand, eligible = _rules.net_demand, _rules.eligible

ORDER, STOCK = "生产订单备料", "库存"
MAX_FILE = 2 * 1024 * 1024
MAX_ROWS = 3000


class Row(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True,
                              str_max_length=256, hide_input_in_errors=True)


class Order(Row):
    订单号: str = Field(min_length=1)
    计划开始日期: str
    母件物料: str
    子件: str = Field(alias="子件物料【list】", min_length=1, description="每行一个子件物料号")
    单位: str
    需求数: int = Field(ge=0)
    本次发料数: int = Field(ge=0)
    库存地点: str = Field(min_length=1)
    批次: str = ""
    WBS号: str = Field(min_length=1)
    发料备注: str = ""

    @field_validator("计划开始日期")
    @classmethod
    def iso_date(cls, value):
        if date.fromisoformat(value).isoformat() != value:
            raise ValueError("日期要求 YYYY-MM-DD")
        return value


class Stock(Row):
    物料号: str = Field(min_length=1)
    批次: str = ""
    库存数量: int = Field(ge=0)
    WBS号: str = Field(min_length=1)
    库存地点: str = Field(min_length=1)
    库位: str = Field(min_length=1)
    箱号: str
    托盘号: str = Field(min_length=1)
    类型: str = Field(alias="专用/公用件标识", description="专用件或公用件")


class Output(BaseModel):
    齐套缺口清单: list[dict]
    同订单专用件共现关系表: list[dict]
    WMS库存理货任务: list[dict]
    带优先级的理货任务清单: list[dict]
    filePath: str | None = None
    filePathName: str | None = None
    delivery_note: str | None = None


def read_xlsx(binary: bytes, sheets: list[str]):
    """校验内存中的 xlsx（压缩包展开量、工作表大小），返回业务行。"""
    try:
        file = BytesIO(binary)
        with ZipFile(file) as archive:
            if len(binary) > MAX_FILE or len(archive.infolist()) > 300 or sum(
                    f.file_size for f in archive.infolist()) > 16 * 1024 * 1024:
                raise ValueError("Excel 文件或解压后内容过大")
            if "xl/workbook.xml" not in archive.namelist():
                raise ValueError("文件缺少 Excel 工作簿")
        file.seek(0)
        return read_book(file, sheets, max_rows=MAX_ROWS)
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("无法读取 Excel，请提交未加密的 .xlsx 文件") from exc


def validate_rows(rows, model, sheet):
    result = []
    for i, row in enumerate(rows, 2):
        try:
            result.append(model.model_validate(row))
        except ValidationError as exc:
            err = exc.errors(include_input=False)[0]
            raise ValueError(f"{sheet} 第{i}行 {err['loc']}：{err['msg']}") from None
    return result


def compute(orders, inventory, start_date, days, *, batch=None, locations=None) -> dict[str, list[dict]]:
    """四步计算的唯一入口；返回四张明细表。"""
    params, slots = settings()
    params.pop("作业快照", None)  # 不使用旧版外部批次配置
    if batch is not None:
        params["作业快照"] = batch
        slots = locations
    if start_date is not None:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", start_date):
            raise ValueError("start_date 格式应为 YYYY-MM-DD")
        params["起始日"] = date.fromisoformat(start_date).isoformat()
    if days is not None:
        if days < 1:
            raise ValueError("days 必须大于零")
        params["天数"] = days
    if max(len(orders), len(inventory)) > MAX_ROWS:
        raise ValueError(f"单表上限 {MAX_ROWS} 条记录")
    if len({o.子件 for o in orders}) > 150:
        raise ValueError("POC 单次最多支持 150 种子件")
    raw = {ORDER: [o.model_dump(by_alias=True) for o in orders],
           STOCK: [s.model_dump(by_alias=True) for s in inventory]}
    return calculate(raw, params, slots)


def _value(row, key, default=None):
    value = row.get(key)
    if value in ("", None):
        if default is None:
            raise ValueError(f"{key}不能为空")
        return default
    return value


def _qty(row, key, default=None):
    v = _value(row, key, default)
    if type(v) is not int or v < 0:
        raise ValueError(f"{key}应为非负整数")
    return v


def _time(row, key):
    value = _value(row, key)
    try:
        dt = datetime.fromisoformat(value)
        if dt.tzinfo is not None or len(value) < 16:
            raise ValueError
        return dt.isoformat(sep=" ", timespec="seconds")
    except (ValueError, TypeError):
        raise ValueError(f"{key}请填写本地日期时间，例如2027-01-03 08:30") from None


def _base(row, model, name):
    try:
        return model.model_validate({k: row[k] for k in HEADERS[name].split()})
    except ValidationError as exc:
        err = exc.errors(include_input=False)[0]
        raise ValueError(f"{err['loc']}：{err['msg']}") from None


def _prepare_orders(rows):
    result, progress, buffers = [], [], set()
    for i, row in enumerate(rows, 2):
        try:
            base = _base(row, Order, ORDER).model_dump(by_alias=True)
            item = {**base, "订单行号": str(_value(row, "订单行号", str(i-1))),
                    "订单状态": _value(row, "订单状态", "有效"),
                    "原始需求数": base["需求数"],
                    "累计实际已发数量": _qty(row, "累计实际已发数量", base["本次发料数"]),
                    "已齐套回库数量": _qty(row, "已齐套回库数量", 0),
                    "分拣在制数量": _qty(row, "分拣在制数量", 0)}
            fields = ("要求齐套完成时间", "出库窗口开始时间", "出库窗口结束时间")
            if any(row.get(k) for k in fields):
                for k in fields:
                    item[k] = _time(row, k)
                item["后续作业秒"] = _qty(row, "后续作业秒")
            if row.get("安全缓冲秒") not in ("", None):
                buffers.add(_qty(row, "安全缓冲秒"))
            # 保留原有待发、分配、缺口守恒式；实发和已覆盖进度只扣减一次。
            item["需求数"], item["本次发料数"] = net_demand(item)
            result.append(_base(item, Order, ORDER))
            progress.append(item)
        except ValueError as exc:
            raise ValueError(f"{ORDER} 第{i}行：{exc}") from None
    if len(buffers) > 1:
        raise ValueError("一批订单的安全缓冲秒必须一致")
    return result, progress, next(iter(buffers), 0)


def _route(row, loc, warehouse, capacity, now, routes, resources):
    if not any(row.get(k) not in ("",None) for k in ROUTE_EXTRA if k not in ("容量上限","启用状态")):
        return
    if not now:
        raise ValueError("填写路线时必须提供库存快照时间")
    ids = {k: str(_value(row, k)) for k in ("堆垛机编号","接驳口编号","可达工位编号")}
    routes.append(dict(库位编号=loc, 库存地点=warehouse, 巷道号=str(_value(row, "巷道号")),
                       容量上限=capacity, 启用状态=True, **ids, 取托秒=_qty(row, "取托秒"),
                       余料回库秒=_qty(row, "余料回库秒"), 移位行走秒=_qty(row, "移位行走秒")))
    # 单表提供一条路线的联合就绪条件。共享资源按最晚时间和最严格状态汇总。
    ready = _time(row, "最早可用时间")
    status, dock = _value(row,"运行状态"), _value(row,"接驳状态")
    for rid in ids.values():
        r = resources.setdefault(rid, dict(资源编号=rid, 更新时间=now, 最早可用时间=ready,
                                             运行状态="空闲", 接驳状态="就绪", 工位容量=_qty(row,"工位容量",1)))
        r["工位容量"] = min(r["工位容量"], _qty(row,"工位容量",1))
        r["最早可用时间"] = max(r["最早可用时间"],ready)
        if status not in ("空闲","忙碌") or (status=="忙碌" and ready<=now):
            r["运行状态"] = "不可用"
        elif status=="忙碌" and r["运行状态"]=="空闲":
            r["运行状态"] = "忙碌"
        if dock != "就绪":
            r["接驳状态"] = "未就绪"


def _prepare_inventory(rows):
    items, stock, holds, routes, slots, resources = [], [], [], [], [], {}
    stamps = set()
    for i,row in enumerate(rows,2):
        try:
            kind = _value(row, "记录类型", "库存")
            if kind not in ("库存","空库位"):
                raise ValueError("记录类型只能是库存或空库位")
            if kind=="空库位" and any(row.get(k) for k in
                ("物料号","托盘号","库存数量","库存明细ID","锁定数量","预留明细","箱号")):
                raise ValueError("空库位不能包含物料、托盘或占用数量")
            loc, warehouse = str(_value(row,"库位")), str(_value(row,"库存地点"))
            qty = _qty(row,"库存数量",0)
            cap = _qty(row,"容量上限",qty) if kind=="库存" else _qty(row,"容量上限")
            if cap < qty:
                raise ValueError("库存超过容量上限")
            stamp = _time(row,"库存快照时间") if "库存快照时间" in row else ""
            stamps.add(stamp)
            enabled = _value(row,"启用状态","启用")
            if enabled not in ("启用","禁用","是","否",True,False):
                raise ValueError("启用状态应为启用或禁用")
            ok = enabled in ("启用","是",True)
            slots.append(dict(库位=loc,库存地点=warehouse,坐标=i,容量件=cap,状态="可用" if ok else "禁用"))
            if ok:
                _route(row, loc, warehouse, cap, stamp, routes, resources)
            if kind=="空库位":
                continue
            base = _base(row, Stock, STOCK)
            rec = base.model_dump(by_alias=True)
            ident = str(_value(row,"库存明细ID",base.托盘号))
            if row.get("预留明细"):
                for part in str(row["预留明细"]).replace("；",";").split(";"):
                    parts = part.strip().split("/")
                    if len(parts)!=3 or not parts[2].isdecimal():
                        raise ValueError("预留明细格式为 订单号/行号/数量，多条用分号分隔")
                    holds.append(dict(库存明细ID=ident, 订单号=parts[0].strip(),
                                      订单行号=parts[1].strip(), 占用数量=int(parts[2])))
            lock = _qty(row,"锁定数量",0)
            rec.update(库存明细ID=ident,库存状态=_value(row,"库存状态"),
                       托盘业务类型=_value(row,"托盘业务类型"),托盘作业状态=_value(row,"托盘作业状态"),
                       锁定数量=lock,锁定订单号=str(_value(row,"锁定订单号","")),库存快照时间=stamp)
            if not ok:
                rec["库存状态"]="库位禁用"
            rec["可自由分配数量"] = _qty(row,"可自由分配数量",0 if eligible(rec) else qty-lock)
            stock.append(rec)
            items.append(base)
        except ValueError as exc:
            raise ValueError(f"{STOCK} 第{i}行：{exc}") from None
    if len(stamps)>1:
        raise ValueError("库存快照时间不一致，请使用同一批次的数据")
    context=dict(库存状态=stock, 预留明细=holds, 库位路线=routes, 作业资源=list(resources.values()),
                 快照时间=next(iter(stamps), ""))
    return items, slots, context


def compute_excel(workbook_url, inventory_url, start_date, days) -> dict[str, list[dict]]:
    """同一调用只读两份工作簿。扩展字段仅在本次计算内存中存在。"""
    data = {**read_xlsx(download(workbook_url), [ORDER]),
            **read_xlsx(download(inventory_url), [STOCK])}
    order_rows, stock_rows = data[ORDER], data[STOCK]
    extended = [bool(rows and set(rows[0])-set(HEADERS[k].split())) for k,rows in data.items()]
    if not any(extended):
        return compute(validate_rows(order_rows, Order, ORDER),
                       validate_rows(stock_rows, Stock, STOCK), start_date, days)
    if not all(extended) and order_rows and stock_rows:
        raise ValueError("两份文件应同时使用新版模板或同时使用原版模板")
    orders, progress, buffer = _prepare_orders(order_rows)
    items, slots, batch = _prepare_inventory(stock_rows)
    batch.update(订单进度=progress, 安全缓冲秒=buffer)
    if start_date is None:
        start_date = min((r["计划开始日期"] for r in progress if r["订单状态"]=="有效"), default=None)
    return compute(orders, items, start_date, days, batch=batch, locations=slots)
